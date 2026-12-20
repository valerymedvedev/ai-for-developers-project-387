import { defineConfig } from "@playwright/test";
import { join } from "node:path";

const evidenceDir = process.env.CALENDAR_BROWSER_EVIDENCE_DIR;

export default defineConfig({
  testDir: "./e2e",
  reporter: evidenceDir
    ? [["list"], ["json", { outputFile: join(evidenceDir, "raw", "playwright.json") }]]
    : [["list"], ["html", { open: "never" }]],
  ...(evidenceDir && { outputDir: join(evidenceDir, "raw", "test-results") }),
  use: {
    trace: evidenceDir ? "on" : "retain-on-failure",
    screenshot: "only-on-failure",
    channel: process.env.PLAYWRIGHT_CHANNEL,
  },
});
