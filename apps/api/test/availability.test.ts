import { calendarFormats } from "../src/formats";
import { withDatabase } from "../src/database";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIBackend } from "openapi-backend";
import { createApplication } from "../src/application";

const dir = mkdtempSync(join(tmpdir(), "availability-"));
const path = join(dir, "db");
let app: Awaited<ReturnType<typeof createApplication>>;
const definition = JSON.parse(readFileSync("../../contract/generated/openapi.json", "utf8"));
const validator = new OpenAPIBackend({ definition, strict: true, customizeAjv: calendarFormats });
beforeAll(async () => {
  await validator.init();
  app = await createApplication(path);
  await app.listen(0, "127.0.0.1");
});
afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true });
});
afterEach(() => {
  jest.restoreAllMocks();
});

async function availability(id = "consultation", status = 200) {
  const res = await fetch((await app.getUrl()) + "/api/meeting-types/" + id + "/availability");
  expect(res.status).toBe(status);
  expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
  const body = await res.json();
  expect(validator.validateResponse(body, "getMeetingTypeAvailability", status).valid).toBe(true);
  return body;
}

test("unknown meeting type", async () => {
  expect(await availability("unknown", 404)).toMatchObject({ code: "MEETING_TYPE_NOT_FOUND" });
});
test.each([
  ["2026-12-31T20:59:59Z", "2027-01-01", "2027-01-14"],
  ["2026-12-31T21:00:00Z", "2027-01-02", "2027-01-15"],
  ["2028-02-28T18:00:00Z", "2028-02-29", "2028-03-13"],
])("hour-long meetings across Moscow midnight at %s", async (now, first, last) => {
  jest.spyOn(Date, "now").mockReturnValue(Date.parse(now));
  const body = await availability();
  expect(body).toMatchObject({
    meetingTypeId: "consultation",
    timeZone: "Europe/Moscow",
    durationMinutes: 60,
    slotStepMinutes: 15,
  });
  expect(body.days).toHaveLength(14);
  expect(body.days[0].date).toBe(first);
  expect(body.days[13].date).toBe(last);
  for (const day of body.days) {
    expect(day.availableCount).toBe(33);
    expect(day.busyIntervals).toEqual([]);
    expect(day.slots).toHaveLength(36);
    expect(day.slots[0]).toStrictEqual({
      startAt: day.date + "T06:00:00.000Z",
      status: "AVAILABLE",
    });
    expect(day.slots[32]).toStrictEqual({
      startAt: day.date + "T14:00:00.000Z",
      status: "AVAILABLE",
    });
    expect(day.slots[35]).toStrictEqual({
      startAt: day.date + "T14:45:00.000Z",
      status: "INSUFFICIENT_TIME",
      reason: "END_OF_DAY",
    });
  }
});
test("cross-type busy blocks preserve boundaries and take priority over closing time", async () => {
  jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-24T20:00Z"));
  withDatabase(path, (db) => {
    db.exec("INSERT INTO meeting_types VALUES ('odd','Нечётная',NULL,23,1)");
    const insert = db.prepare(
      "INSERT INTO bookings(meeting_type_id,start_at,end_at,guest_name,guest_email,idempotency_key,created_at) VALUES (?,?,?,'Гость','test@example.com',?,1)",
    );
    for (const [id, start, end] of [
      ["intro", "14:30", "15:00"],
      ["odd", "06:00", "06:23"],
      ["intro", "06:30", "07:00"],
    ]) {
      insert.run(
        id,
        Date.parse("2026-12-25T" + start + "Z"),
        Date.parse("2026-12-25T" + end + "Z"),
        randomUUID(),
      );
    }
  });
  const { days } = await availability();
  expect(days[0].busyIntervals).toStrictEqual([
    { startAt: "2026-12-25T06:00:00.000Z", endAt: "2026-12-25T06:30:00.000Z" },
    { startAt: "2026-12-25T06:30:00.000Z", endAt: "2026-12-25T07:00:00.000Z" },
    { startAt: "2026-12-25T14:30:00.000Z", endAt: "2026-12-25T15:00:00.000Z" },
  ]);
  expect(days[0].availableCount).toBe(27);
  expect(days[0].slots[1]).toStrictEqual({ startAt: "2026-12-25T06:15:00.000Z", status: "BUSY" });
  expect(days[0].slots[4].status).toBe("AVAILABLE");
  expect(days[0].slots[30].status).toBe("AVAILABLE");
  expect(days[0].slots[33]).toStrictEqual({
    startAt: "2026-12-25T14:15:00.000Z",
    status: "INSUFFICIENT_TIME",
    reason: "NEXT_BOOKING",
  });
  expect(days[1].availableCount).toBe(33);
  expect(JSON.stringify(days)).not.toMatch(/Гость|example|odd|intro|idempotency/);
});
