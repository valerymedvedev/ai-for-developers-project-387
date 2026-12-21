import { calendarFormats } from "../src/formats";
import { withDatabase } from "../src/database";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIBackend } from "openapi-backend";
import { createApplication } from "../src/application";

const dir = mkdtempSync(join(tmpdir(), "upcoming-"));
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
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
async function upcoming(filters: Record<string, string> = {}) {
  const query = new URLSearchParams(filters).toString();
  const response = await fetch(
    (await app.getUrl()) + "/api/bookings/upcoming" + (query ? `?${query}` : ""),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
  const body = await response.json();
  expect(validator.validateResponse(body, "listUpcomingBookings", 200).valid).toBe(true);
  return body;
}

test("filters by exact meeting type and returns no bookings for an unknown type", async () => {
  const consultation = await post();
  const intro = await post({ ...input, meetingTypeId: "intro", startAt: "2027-01-01T06:30:00Z" });
  expect([consultation.status, intro.status]).toEqual([201, 201]);
  expect((await upcoming({ meetingTypeId: "intro" })).bookings).toEqual([intro.body]);
  expect((await upcoming({ meetingTypeId: "int" })).bookings).toEqual([]);
  expect((await upcoming({ meetingTypeId: "" })).bookings).toEqual([intro.body, consultation.body]);
});

test("finds literal email fragments without regard to case within the Moscow schedule", async () => {
  const consultation = await post({ ...input, guestEmail: "GUEST%tag@example.com" });
  const future = await post({
    ...input,
    meetingTypeId: "intro",
    guestEmail: "guest%next@example.com",
    startAt: "2027-01-02T06:00:00Z",
  });
  const earlier = await post({
    ...input,
    meetingTypeId: "intro",
    guestEmail: "guest-other@example.com",
    startAt: "2027-01-01T06:30:00Z",
  });
  expect([consultation.status, future.status, earlier.status]).toEqual([201, 201, 201]);
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T20:59:59Z"));

  expect((await upcoming({ email: "EsT" })).bookings).toEqual([
    earlier.body,
    consultation.body,
    future.body,
  ]);
  expect((await upcoming({ email: "EsT%" })).bookings).toEqual([consultation.body, future.body]);
  expect((await upcoming({ meetingTypeId: "intro", email: "EsT%" })).bookings).toEqual([
    future.body,
  ]);
  expect((await upcoming({ email: "missing" })).bookings).toEqual([]);
  expect((await upcoming({ meetingTypeId: "intro", email: "" })).bookings).toEqual([
    earlier.body,
    future.body,
  ]);
  now.mockReturnValue(Date.parse("2027-01-01T21:00:00Z"));
  expect((await upcoming({ email: "EsT" })).bookings).toEqual([future.body]);
});

test("finds phone fragments independently and in combination, within the Moscow schedule", async () => {
  const consultation = await post({ ...input, guestPhone: "+1 (202) 555-0123" });
  const future = await post({
    ...input,
    meetingTypeId: "intro",
    guestEmail: "guest-next@example.com",
    guestPhone: "+1 (202) 555-0124",
    startAt: "2027-01-02T06:00:00Z",
  });
  const earlier = await post({
    ...input,
    meetingTypeId: "intro",
    guestEmail: "guest-other@example.com",
    startAt: "2027-01-01T06:30:00Z",
  });
  expect([consultation.status, future.status, earlier.status]).toEqual([201, 201, 201]);
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T20:59:59Z"));

  expect((await upcoming({ phone: "(555) 01-" })).bookings).toEqual([
    consultation.body,
    future.body,
  ]);
  expect((await upcoming({ phone: "+1 (202) 555-0123" })).bookings).toEqual([consultation.body]);
  expect((await upcoming({ phone: "12025550123" })).bookings).toEqual([consultation.body]);
  expect((await upcoming({ phone: "0" })).bookings).toEqual([consultation.body, future.body]);
  expect((await upcoming({ phone: "999" })).bookings).toEqual([]);
  expect((await upcoming({ phone: "" })).bookings).toEqual([
    earlier.body,
    consultation.body,
    future.body,
  ]);
  expect((await upcoming({ meetingTypeId: "intro", phone: "555" })).bookings).toEqual([
    future.body,
  ]);
  expect((await upcoming({ email: "GuEsT@", phone: "555" })).bookings).toEqual([consultation.body]);
  expect(
    (await upcoming({ meetingTypeId: "intro", email: "GuEsT-", phone: "555" })).bookings,
  ).toEqual([future.body]);
  expect(
    (await upcoming({ meetingTypeId: "intro", email: "GuEsT@", phone: "555" })).bookings,
  ).toEqual([]);
  now.mockReturnValue(Date.parse("2027-01-01T21:00:00Z"));
  expect((await upcoming({ phone: "555" })).bookings).toEqual([future.body]);
});

test.each(["12+3", " +123", "++123", " ( ) - ", " ", "+", "12x3", "12\t3", "123\n"])(
  "rejects invalid phone search %j with a phone field error instead of the schedule",
  async (phone) => {
    expect((await post({ ...input, guestPhone: "+12025550123" })).status).toBe(201);
    const query = new URLSearchParams({ phone });
    const response = await fetch(`${await app.getUrl()}/api/bookings/upcoming?${query}`);
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(validator.validateResponse(body, "listUpcomingBookings", 400).valid).toBe(true);
    expect(body).toMatchObject({
      code: "VALIDATION_ERROR",
      errors: [{ field: "phone", message: expect.stringContaining("цифр") }],
    });
    expect(body).not.toHaveProperty("bookings");
  },
);

test("publishes all filters as optional string query parameters and declares ApiError", async () => {
  const response = await fetch((await app.getUrl()) + "/api/openapi.json");
  expect(response.status).toBe(200);
  const published = await response.json();
  const params = published.paths["/api/bookings/upcoming"].get.parameters;
  expect(params).toEqual(definition.paths["/api/bookings/upcoming"].get.parameters);
  expect(params).toEqual(
    expect.arrayContaining(
      ["meetingTypeId", "email"].map((name) =>
        expect.objectContaining({ name, in: "query", required: false, schema: { type: "string" } }),
      ),
    ),
  );
  expect(params).toContainEqual(
    expect.objectContaining({
      name: "phone",
      in: "query",
      required: false,
      schema: expect.objectContaining({ type: "string", pattern: expect.any(String) }),
    }),
  );
  expect(published.paths["/api/bookings/upcoming"].get.responses["400"]).toMatchObject({
    content: { "application/json": { schema: { $ref: "#/components/schemas/ApiError" } } },
  });
});

test("lists all types from Moscow midnight in start order, without keys or an upper bound", async () => {
  const later = await post();
  const earlier = await post({ ...input, meetingTypeId: "intro", startAt: "2027-01-01T06:30:00Z" });
  expect([later.status, earlier.status]).toEqual([201, 201]);
  const now = jest.spyOn(Date, "now");
  for (const serverTime of ["2026-11-01T00:00:00.000Z", "2027-01-01T20:59:59.999Z"]) {
    now.mockReturnValue(Date.parse(serverTime));
    expect(await upcoming()).toEqual({
      owner: { name: "Александр Иванов", timeZone: "Europe/Moscow" },
      serverTime,
      bookings: [earlier.body, later.body],
    });
  }
  now.mockReturnValue(Date.parse("2027-01-01T21:00Z"));
  expect((await upcoming()).bookings).toEqual([]);
  now.mockReturnValue(Date.parse("2027-01-01T20:59Z"));
  expect((await upcoming()).bookings).toHaveLength(2);
});

test("concurrent confirmations and replays yield a single booking", async () => {
  const key = randomUUID();
  const [first, replay, other] = await Promise.all([post(input, key), post(input, key), post()]);
  expect([first.status, replay.status, other.status]).toEqual(
    first.status === 201 ? [201, 201, 409] : [409, 409, 201],
  );
  const winner = first.status === 201 ? first : other;
  expect((await upcoming()).bookings).toEqual([winner.body]);
});
