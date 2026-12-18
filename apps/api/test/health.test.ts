import { calendarFormats } from "../src/formats";
import { request, type IncomingMessage } from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OpenAPIBackend } from "openapi-backend";
import { createApplication } from "../src/application";
import { Configuration, HealthApi, MeetingTypesApi } from "../../web/src/generated";

const dir = mkdtempSync(join(tmpdir(), "calendar-http-"));
const path = join(dir, "db");
let app: Awaited<ReturnType<typeof createApplication>>;
let basePath: string;
const definition = JSON.parse(readFileSync("../../contract/generated/openapi.json", "utf8"));
const validator = new OpenAPIBackend({
  definition: structuredClone(definition),
  strict: true,
  customizeAjv: calendarFormats,
});
beforeAll(async () => {
  await validator.init();
  app = await createApplication(path);
  await app.listen(0, "127.0.0.1");
  basePath = await app.getUrl();
});
afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true });
});

test("the application responds to the generated health client", async () => {
  const api = new HealthApi(new Configuration({ basePath }));
  const response = await api.healthRaw();
  expect(response.raw.status).toBe(200);
  await expect(response.value()).resolves.toEqual({ status: "ok" });
});

test("catalog matches the contract before and after SDK decoding", async () => {
  const owner = { name: "Александр Иванов", timeZone: "Europe/Moscow" };
  const meetingTypes = [
    { id: "intro", name: "Знакомство", durationMinutes: 30 },
    { id: "consultation", name: "Консультация", durationMinutes: 60 },
  ];
  const api = new MeetingTypesApi(new Configuration({ basePath }));
  async function check(expected: typeof meetingTypes) {
    const res = await fetch(basePath + "/api/meeting-types");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    const body = await res.json();
    expect(validator.validateResponse(body, "listMeetingTypes", res.status).valid).toBe(true);
    expect(body).toStrictEqual({ owner, meetingTypes: expected });
    await expect(api.listMeetingTypes()).resolves.toEqual({ owner, meetingTypes: expected });
  }
  await check(meetingTypes);
  const db = new DatabaseSync(path);
  try {
    db.exec("DELETE FROM meeting_types");
  } finally {
    db.close();
  }
  await check([]);
});

test("Swagger serves the generated document and interactive UI", async () => {
  const schema = await fetch(basePath + "/api/openapi.json");
  expect(await schema.json()).toEqual(definition);
  const ui = await fetch(basePath + "/api/docs");
  expect(await ui.text()).toContain("swagger-ui");
  expect(await (await fetch(basePath + "/api/docs/swagger-ui.css")).text()).toContain(
    ".swagger-ui",
  );
});

test("startup fails without a valid generated API document", async () => {
  await expect(createApplication(path, join(dir, "missing.json"))).rejects.toThrow(/OpenAPI/);
  await expect(createApplication(path, path)).rejects.toThrow(/OpenAPI/);
});

test("catalog errors follow ApiError without leaking database details", async () => {
  const db = new DatabaseSync(path);
  try {
    db.exec("ALTER TABLE meeting_types RENAME TO unavailable");
  } finally {
    db.close();
  }
  try {
    const res = await fetch(basePath + "/api/meeting-types");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(validator.validateResponse(body, "listMeetingTypes", 500).valid).toBe(true);
    expect(body).toEqual({ code: "INTERNAL_ERROR", message: "Не удалось выполнить запрос" });
  } finally {
    const restore = new DatabaseSync(path);
    try {
      restore.exec("ALTER TABLE unavailable RENAME TO meeting_types");
    } finally {
      restore.close();
    }
  }
});

test("malformed JSON on a catalog request returns a validation error", async () => {
  // fetch does not allow a GET request with a body.
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      basePath + "/api/meeting-types",
      {
        method: "GET",
        headers: { "Content-Type": "application/json", "Content-Length": 1 },
      },
      resolve,
    );
    req.on("error", reject);
    req.end("{");
  });
  expect(response.statusCode).toBe(400);
  expect(response.headers["content-type"]).toMatch(/^application\/json/);
  let data = "";
  for await (const chunk of response.setEncoding("utf8")) data += chunk;
  const body = JSON.parse(data);
  expect(body).toEqual({ code: "VALIDATION_ERROR", message: "Проверьте данные запроса" });
  expect(validator.validateResponse(body, "listMeetingTypes", 400).valid).toBe(true);
});

async function postType(input: unknown, status: number) {
  const res = await fetch(basePath + "/api/meeting-types", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(status);
  expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
  const body = await res.json();
  expect(validator.validateResponse(body, "createMeetingType", status).valid).toBe(true);
  return body;
}

test("creates a normalized meeting type visible on a new connection", async () => {
  const result = await postType(
    { id: "  abc-1 ", name: " Знакомство ", description: " текст ", durationMinutes: 37 },
    201,
  );
  expect(result).toStrictEqual({
    id: "abc-1",
    name: "Знакомство",
    description: "текст",
    durationMinutes: 37,
  });
  const api = new MeetingTypesApi(new Configuration({ basePath }));
  expect((await api.listMeetingTypes()).meetingTypes.at(-1)).toEqual(result);
});

const validType = { id: "a", name: "Разговор", durationMinutes: 15 };
test.each([
  ["id", "A"],
  ["id", "a--b"],
  ["id", "-a"],
  ["id", "a-"],
  ["id", "a".repeat(65)],
  ["name", "  "],
  ["name", "я".repeat(101)],
  ["name", null],
  ["description", null],
  ["description", "я".repeat(1001)],
  ["durationMinutes", 14],
  ["durationMinutes", 121],
  ["durationMinutes", 15.5],
  ["durationMinutes", "37"],
  ["createdAt", 123],
] as const)("rejects invalid meeting type field %s, case %#", async (field, value) => {
  const result = await postType({ ...validType, [field]: value }, 400);
  expect(result).toMatchObject({
    code: "VALIDATION_ERROR",
    errors: expect.arrayContaining([
      expect.objectContaining({ field, message: expect.any(String) }),
    ]),
  });
});

test("reusing a trimmed id leaves the original intact, duplicate names remain valid", async () => {
  expect(await postType({ ...validType, description: "  " }, 201)).toStrictEqual(validType);
  expect(await postType({ ...validType, id: " a ", name: "Изменено" }, 409)).toMatchObject({
    code: "MEETING_TYPE_ID_TAKEN",
  });
  const longest = {
    ...validType,
    id: "a".repeat(64),
    durationMinutes: 120,
    description: "🙂".repeat(1000),
  };
  expect(await postType(longest, 201)).toStrictEqual(longest);
  const api = new MeetingTypesApi(new Configuration({ basePath }));
  expect((await api.listMeetingTypes()).meetingTypes.slice(-2)).toEqual([validType, longest]);
});

test("reports all missing meeting type fields together", async () => {
  const result = await postType({}, 400);
  expect(result.errors).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: "id" }),
      expect.objectContaining({ field: "name" }),
      expect.objectContaining({ field: "durationMinutes" }),
    ]),
  );
});

test("a locked catalog can be retried after the writer releases SQLite", async () => {
  const db = new DatabaseSync(path);
  const input = { ...validType, id: "retry" };
  try {
    db.exec("BEGIN IMMEDIATE");
    expect(await postType(input, 503)).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  } finally {
    db.close();
  }
  expect(await postType(input, 201)).toEqual(input);
});
