import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [, , phase, state] = process.argv;
async function request(path, body, key) {
  const response = await fetch("http://127.0.0.1:3000" + path, {
    method: body ? "POST" : "GET",
    headers: body && { "Content-Type": "application/json", ...(key && { "Idempotency-Key": key }) },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, body ? 201 : 200, path);
  return response;
}
async function json(...args) {
  return (await request(...args)).json();
}

assert.equal((await json("/api/health")).status, "ok");
const { meetingTypes } = await json("/api/meeting-types");
const { bookings } = await json("/api/bookings/upcoming");
if (phase === "replay") {
  const { type, input, key, booking } = JSON.parse(state);
  assert.deepEqual(
    meetingTypes.map((t) => t.id),
    ["intro", "consultation", type.id],
  );
  assert.deepEqual(meetingTypes[2], type);
  assert.deepEqual(bookings, [booking]);
  assert.deepEqual(await json("/api/bookings", input, key), booking);
  assert.deepEqual((await json("/api/bookings/upcoming")).bookings, [booking]);
} else {
  assert.deepEqual(
    meetingTypes.map((t) => t.id),
    ["intro", "consultation"],
  );
  assert.deepEqual(bookings, []);
}

if (phase === "create") {
  for (const path of ["/", "/booking", "/owner"]) {
    assert.match(await (await request(path)).text(), /id="root"/);
  }
  assert.match(await (await request("/api/docs")).text(), /swagger-ui/i);
  const schema = JSON.parse(readFileSync("contract/generated/openapi.json", "utf8"));
  assert.deepEqual(await json("/api/openapi.json"), schema);
  const { days } = await json("/api/meeting-types/consultation/availability");
  assert.equal(days.length, 14);
  assert.ok(days.every((day) => day.availableCount === 33 && day.slots.length === 36));

  const type = { id: crypto.randomUUID(), name: "Разбор", durationMinutes: 37 };
  assert.deepEqual(await json("/api/meeting-types", type), type);
  const key = crypto.randomUUID();
  const input = {
    meetingTypeId: type.id,
    startAt: days[1].slots[0].startAt,
    guestName: "Мария",
    guestEmail: "maria@example.org",
  };
  const booking = await json("/api/bookings", input, key);
  assert.deepEqual(booking.meetingType, type);
  assert.equal(booking.guestEmail, input.guestEmail);
  assert.equal(booking.guestName, input.guestName);
  assert.equal(Date.parse(booking.startAt), Date.parse(input.startAt));
  assert.equal(Date.parse(booking.endAt) - Date.parse(input.startAt), 37 * 60_000);
  console.log(JSON.stringify({ type, input, key, booking }));
}
