import { calendarFormats } from "../src/formats";
import { readFileSync } from "node:fs";
import { OpenAPIBackend } from "openapi-backend";

test("catalog responses require durationMinutes before SDK conversion", async () => {
  const definition = JSON.parse(readFileSync("../../contract/generated/openapi.json", "utf8"));
  const api = new OpenAPIBackend({ definition, strict: true, customizeAjv: calendarFormats });
  await api.init();
  const result = api.validateResponse(
    {
      owner: { name: "Иван", timeZone: "Europe/Moscow" },
      meetingTypes: [{ id: "test", name: "Пример" }],
    },
    "listMeetingTypes",
    200,
  );
  expect(result.errors).toContainEqual(
    expect.objectContaining({ params: { missingProperty: "durationMinutes" } }),
  );
});
