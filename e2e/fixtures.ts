import { test as base } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication } from "../apps/api/dist/application.js";

export { expect } from "@playwright/test";

export const test = base.extend({
  baseURL: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), "calendar-"));
    try {
      process.env.WEB_ROOT = "apps/web/dist";
      const app = await createApplication(join(dir, "calendar.sqlite"));
      try {
        await app.listen(0, "127.0.0.1");
        await use(await app.getUrl());
      } finally {
        await app.close();
      }
    } finally {
      await rm(dir, { recursive: true });
    }
  },
});
