import { calendarFormats } from "../src/formats";
import { connect, withDatabase } from "../src/database";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIBackend } from "openapi-backend";
import { createApplication } from "../src/application";

const dir = mkdtempSync(join(tmpdir(), "bookings-"));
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
beforeEach(() => {
  jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-31T20:59:59Z"));
  withDatabase(path, (db) => db.exec("DELETE FROM bookings"));
});

const input = {
  meetingTypeId: "consultation",
  startAt: "2027-01-01T07:00:00Z",
  guestName: "Гость",
  guestEmail: "Guest@example.com",
};
async function post(body: object = input, key: string = randomUUID()) {
  const res = await fetch((await app.getUrl()) + "/api/bookings", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}
async function book(status: number, body: object = input, key?: string) {
  const result = await post(body, key);
  expect(result.status).toBe(status);
  expect(result.headers.get("Content-Type")).toMatch(/^application\/json/);
  expect(validator.validateResponse(result.body, "createBooking", status).valid).toBe(true);
  return result.body;
}

test("creates a booking with exact end and normalized contacts", async () => {
  withDatabase(path, (db) =>
    db.exec("INSERT INTO meeting_types VALUES ('odd','Нечётная',NULL,23,1)"),
  );
  expect(
    await book(201, {
      ...input,
      meetingTypeId: " odd ",
      guestName: " Гость ",
      guestEmail: " Guest@example.com ",
    }),
  ).toEqual({
    id: expect.any(Number),
    meetingType: { id: "odd", name: "Нечётная", durationMinutes: 23 },
    startAt: "2027-01-01T07:00:00.000Z",
    endAt: "2027-01-01T07:23:00.000Z",
    guestName: "Гость",
    guestEmail: "Guest@example.com",
  });
});

test("publishes optional, non-null phone fields for create requests and booking responses", async () => {
  const response = await fetch((await app.getUrl()) + "/api/openapi.json");
  expect(response.status).toBe(200);
  const { schemas } = (await response.json()).components;
  for (const model of [schemas.CreateBookingRequest, schemas.Booking]) {
    expect(model.required).not.toContain("guestPhone");
    expect(model.properties.guestPhone).toMatchObject({ type: "string" });
    expect(model.properties.guestPhone.nullable).not.toBe(true);
  }
});

test("replays formatted and canonical phones as the same booking, including after reopening", async () => {
  const key = randomUUID();
  const original = await book(201, { ...input, guestPhone: "+1 (202) 555-0123" }, key);
  expect(original.guestPhone).toBe("+12025550123");
  await app.close();
  app = await createApplication(path);
  await app.listen(0, "127.0.0.1");

  expect(await book(201, { ...input, guestPhone: "+12025550123" }, key)).toEqual(original);
  for (const change of [{ guestPhone: "+12025550124" }, {}]) {
    expect(await book(409, { ...input, ...change }, key)).toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED",
    });
  }
  const upcoming = await fetch((await app.getUrl()) + "/api/bookings/upcoming");
  expect(upcoming.status).toBe(200);
  expect((await upcoming.json()).bookings).toEqual([original]);
});

test.each(["+1234567", "+123456789012345"])("accepts a boundary-length phone %s", async (phone) => {
  expect(await book(201, { ...input, guestPhone: phone })).toMatchObject({ guestPhone: phone });
});

test("missing and empty phones replay without a phone in the response", async () => {
  const key = randomUUID();
  const original = await book(201, { ...input, guestPhone: "" }, key);
  expect(original).not.toHaveProperty("guestPhone");
  expect(await book(201, input, key)).toEqual(original);
  expect(await book(409, { ...input, guestPhone: "+1234567" }, key)).toMatchObject({
    code: "IDEMPOTENCY_KEY_REUSED",
  });
  const upcoming = await fetch((await app.getUrl()) + "/api/bookings/upcoming");
  expect(upcoming.status).toBe(200);
  expect((await upcoming.json()).bookings).toEqual([original]);
});

test("rejects invalid phones before creating a booking or consuming its key", async () => {
  const key = randomUUID();
  for (const guestPhone of [
    null,
    1234567,
    "1234567",
    "+123456",
    "+1234567890123456",
    "+0 (123) 4567",
    "+12025550123x",
    "+1202+5550123",
    "+1202.555.0123",
    "+12025550123\n",
    "+1202\t5550123",
    " +12025550123",
    "() -",
  ]) {
    expect(await book(400, { ...input, guestPhone }, key)).toMatchObject({
      code: "VALIDATION_ERROR",
      errors: [{ field: "guestPhone", message: expect.stringContaining("+") }],
    });
  }
  expect(count()).toBe(0);
  await book(201, input, key);
});

test("replays by instant after restart and midnight and checks changed data before type or date", async () => {
  const key = randomUUID();
  const original = await book(201, input, key);
  await app.close();
  app = await createApplication(path);
  await app.listen(0, "127.0.0.1");
  jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-31T21:00Z"));
  expect(
    await book(201, { ...input, guestName: " Гость ", startAt: "2027-01-01T10:00:00+03:00" }, key),
  ).toEqual(original);
  expect(count()).toBe(1);
  for (const change of [
    { meetingTypeId: "missing" },
    { guestName: "гость" },
    { guestEmail: "guest@example.com" },
    { startAt: "2027-01-01T07:15:00Z" },
  ]) {
    expect(await book(409, { ...input, ...change }, key)).toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED",
    });
  }
});
test("checks format, type, Moscow window and grid before storing a new key", async () => {
  const key = randomUUID();
  for (const invalid of [
    { endAt: input.startAt },
    { guestName: " " },
    { guestName: "A\u0000B" },
    { startAt: "2027-01-01T23:59:60Z" },
    { guestName: "я".repeat(101) },
    { guestEmail: "foo" },
    { guestEmail: "a".repeat(245) + "@example.com" },
    { guestEmail: 42 },
    { meetingTypeId: "BAD" },
    { startAt: "2027-02-30T07:00:00Z" },
    { startAt: "2027-01-01T07:00:00" },
  ]) {
    expect(await book(400, { ...input, ...invalid }, key)).toMatchObject({
      code: "VALIDATION_ERROR",
    });
  }
  for (const badKey of ["", "incorrect", "00000000-0000-1000-8000-000000000000"])
    expect(await book(400, input, badKey)).toMatchObject({ code: "VALIDATION_ERROR" });
  expect(
    await book(404, { ...input, meetingTypeId: "missing", startAt: "2026-12-31T07:00:00Z" }, key),
  ).toMatchObject({ code: "MEETING_TYPE_NOT_FOUND" });
  for (const startAt of ["2026-12-31T07:00:00Z", "2027-01-15T07:00:00Z"])
    expect(await book(400, { ...input, startAt }, key)).toMatchObject({
      code: "DATE_OUT_OF_RANGE",
    });
  for (const time of ["05:45:00", "07:01:00", "07:00:01", "07:00:00.001", "14:15:00"])
    expect(await book(400, { ...input, startAt: "2027-01-01T" + time + "Z" }, key)).toMatchObject({
      code: "INVALID_START_TIME",
    });
  expect(await book(400, { ...input, startAt: "2027-01-01T07:00:00.0009Z" }, key)).toMatchObject({
    code: "INVALID_START_TIME",
  });
  expect(
    await book(
      404,
      {
        ...input,
        meetingTypeId: "missing",
        startAt: "2027-01-01T07:00:00.0009Z",
      },
      key,
    ),
  ).toMatchObject({ code: "MEETING_TYPE_NOT_FOUND" });
  expect(await book(400, { ...input, startAt: "2027-01-15T07:00:00.0009Z" }, key)).toMatchObject({
    code: "DATE_OUT_OF_RANGE",
  });
  await book(201, { ...input, startAt: "2027-01-14T14:00:00Z" }, key);
});
test("a replay with sub-millisecond precision cannot be rounded into the saved start", async () => {
  const key = randomUUID();
  await book(201, input, key);
  expect(await book(409, { ...input, startAt: "2027-01-01T07:00:00.0009Z" }, key)).toMatchObject({
    code: "IDEMPOTENCY_KEY_REUSED",
  });
  expect(count()).toBe(1);
});
const second = { ...input, meetingTypeId: "intro", startAt: "2027-01-01T07:30:00Z" };
test("rejects overlapping bookings across different meeting types", async () => {
  await book(201, input);
  expect(await book(409, second)).toEqual({ code: "SLOT_TAKEN", message: expect.any(String) });
});

function count() {
  return withDatabase(path, (db) => db.prepare("SELECT count(*) AS n FROM bookings").get()!.n);
}

const adjacent = { ...second, startAt: "2027-01-01T08:00:00Z" };
test.each([
  ["cross-type", second],
  ["same", { ...input }],
  ["nested", { ...second, startAt: "2027-01-01T07:15:00Z" }],
  ["partial", { ...second, startAt: "2027-01-01T07:45:00Z" }],
] as const)("parallel %s requests leave one booking visible to both types", async (_, other) => {
  const results = await Promise.all([post(input), post(other)]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(results.find((r) => r.status === 409)?.body.code).toBe("SLOT_TAKEN");
  expect(count()).toBe(1);
  const { startAt, endAt } = results.find((r) => r.status === 201)!.body;
  for (const type of ["intro", "consultation"]) {
    const response = await fetch(
      (await app.getUrl()) + "/api/meeting-types/" + type + "/availability",
    );
    expect((await response.json()).days[0].busyIntervals).toEqual([{ startAt, endAt }]);
  }
});
test("adjacent requests both succeed", async () => {
  await Promise.all([book(201, input), book(201, adjacent)]);
  expect(count()).toBe(2);
});
test("parallel retries share one result", async () => {
  const key = randomUUID();
  const [a, b] = await Promise.all([book(201, input, key), book(201, input, key)]);
  expect(a).toEqual(b);
  expect(count()).toBe(1);
});
test("parallel requests with changed data cannot share a key", async () => {
  const key = randomUUID();
  const results = await Promise.all([post(input, key), post(adjacent, key)]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(results.find((r) => r.status === 409)?.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
  expect(count()).toBe(1);
});
test("a failure after insert rolls back both booking and key", async () => {
  withDatabase(path, (db) =>
    db.exec("CREATE TRIGGER fail AFTER INSERT ON bookings BEGIN SELECT RAISE(FAIL,'test'); END"),
  );
  const key = randomUUID();
  try {
    expect(await book(500, input, key)).toMatchObject({ code: "INTERNAL_ERROR" });
    expect(count()).toBe(0);
  } finally {
    withDatabase(path, (db) => db.exec("DROP TRIGGER fail"));
  }
  await book(201, second, key);
});

test("a timed-out booking can be retried once the writer releases SQLite", async () => {
  const db = connect(path);
  const key = randomUUID();
  try {
    db.exec("BEGIN IMMEDIATE");
    expect(await book(503, input, key)).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  } finally {
    db.close();
  }
  await book(201, input, key);
});
