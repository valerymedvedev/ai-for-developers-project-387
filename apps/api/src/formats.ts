import addFormats from "ajv-formats";
import type { OpenAPIBackend } from "openapi-backend";

export const calendarFormats: NonNullable<OpenAPIBackend["customizeAjv"]> = (ajv) =>
  addFormats(ajv, ["date", "date-time", "email"]);
