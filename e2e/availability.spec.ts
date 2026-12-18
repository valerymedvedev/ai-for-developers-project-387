import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

async function guestFlow(page: Page) {
  async function checkWidth() {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
  }
  await page.goto("/");
  await page.getByRole("main").getByRole("link", { name: "Записаться" }).click();
  await expect(page.getByText("Консультация")).toBeVisible();
  await checkWidth();
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/meeting-types/consultation/availability"),
  );
  await page.getByRole("button", { name: /Консультация/ }).click();
  const { days } = await (await response).json();
  const date = new Date(days[0].date).toLocaleDateString("ru", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  await expect(page.getByRole("heading", { name: date })).toBeVisible();
  const panels = await page
    .locator("main > section")
    .evaluateAll((sections) => sections.map((section) => section.getBoundingClientRect().toJSON()));
  expect(panels).toHaveLength(3);
  for (const [i, panel] of panels.entries()) {
    expect(panel.width).toBeGreaterThan(0);
    expect(panel.left).toBe(panels[0].left);
    if (i) expect(panel.top).toBeGreaterThanOrEqual(panels[i - 1].bottom);
  }
  await checkWidth();
  await page.getByRole("button", { name: "17:00", exact: true }).click();
  await expect(page.getByText(/17:00–18:00/)).toBeVisible();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByLabel("Имя", { exact: true }).fill("Саша");
  await page.getByLabel("Email", { exact: true }).fill("sasha@example.org");
  await checkWidth();
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page.getByRole("heading", { name: "Вы записаны на встречу" })).toBeVisible();
  await expect(page.getByText(/17:00–18:00 по Москве/)).toBeVisible();
  await expect(page.getByText("sasha@example.org")).toBeVisible();
  await checkWidth();
}

for (const timezoneId of ["America/Los_Angeles", "Asia/Tokyo"]) {
  test.describe(`часовой пояс устройства ${timezoneId}`, () => {
    test.use({ timezoneId, viewport: { width: 375, height: 750 } });
    test("гость выбирает московское время на телефоне", async ({ page }) => guestFlow(page));
  });
}
