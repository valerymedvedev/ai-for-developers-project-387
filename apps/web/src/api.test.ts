import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { expect, it } from "vitest";
import { listMeetingTypes } from "./api";

it("преобразует ошибку SDK в состояние ошибки загрузки типов встреч", async () => {
  const server = setupServer(
    http.get("/api/meeting-types", () => new HttpResponse(null, { status: 500 })),
  );
  server.listen();
  try {
    await expect(listMeetingTypes(new AbortController().signal)).resolves.toEqual({
      status: "failed",
    });
  } finally {
    server.close();
  }
});
