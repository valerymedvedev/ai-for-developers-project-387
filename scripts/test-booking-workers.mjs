// Exercise the built service on two independent event loops sharing one SQLite file.
import assert from "node:assert/strict";
import { once } from "node:events";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { BookingsService } from "../apps/api/dist/bookings.service.js";
import { initialize, withDatabase } from "../apps/api/dist/database.js";

if (isMainThread) {
  const path = process.argv[2];
  withDatabase(path, initialize);
  const workers = ["consultation", "intro"].map(
    (meetingTypeId) =>
      new Worker(new URL(import.meta.url), { workerData: { path, meetingTypeId } }),
  );
  try {
    await Promise.all(workers.map((worker) => once(worker, "message")));
    const responses = workers.map((worker) => once(worker, "message"));
    for (const worker of workers) worker.postMessage("confirm");
    const results = (await Promise.all(responses)).flat();
    assert.deepEqual(results.sort(), ["CREATED", "SLOT_TAKEN"]);
    withDatabase(path, (db) =>
      assert.equal(db.prepare("SELECT count(*) AS n FROM bookings").get().n, 1),
    );
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
} else {
  const { path, meetingTypeId } = workerData;
  const service = new BookingsService(path);
  Date.now = () => Date.parse("2026-12-31T12:00Z");
  parentPort.once("message", () => {
    try {
      service.createBooking(crypto.randomUUID(), {
        meetingTypeId,
        startAt: meetingTypeId === "intro" ? "2027-01-01T07:30:00Z" : "2027-01-01T07:00:00Z",
        guestName: "Гость",
        guestEmail: "guest@example.com",
      });
      parentPort.postMessage("CREATED");
    } catch (error) {
      if (error.getStatus?.() !== 409) throw error;
      parentPort.postMessage(error.getResponse().code);
    }
  });
  parentPort.postMessage("ready");
}
