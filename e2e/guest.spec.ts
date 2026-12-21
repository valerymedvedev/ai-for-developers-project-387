import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

test.use({ timezoneId: "America/Los_Angeles", viewport: { width: 375, height: 750 } });

async function choose(page: Page, type: RegExp, time: string, name: string, email: string) {
  await page.goto("/booking");
  await page.getByRole("button", { name: type }).click();
  await page.getByRole("button", { name: time, exact: true }).click();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByLabel("Имя", { exact: true }).fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
}

test("гость записывается с телефоном и без него, владелец видит ссылку только при наличии номера", async ({
  page,
}) => {
  await choose(page, /Знакомство/, "10:00", "Аня", "anna@example.org");
  await expect(page.getByText(/демо публичное.*только вымышленные/i)).toBeVisible();
  await page.getByLabel(/Телефон/).fill("+1 (202) 555-0123");
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page.getByRole("heading", { name: "Вы записаны на встречу" })).toBeVisible();

  await choose(page, /Консультация/, "11:00", "Иван", "ivan@example.org");
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page.getByRole("heading", { name: "Вы записаны на встречу" })).toBeVisible();
  await page.getByRole("link", { name: "Владельцу" }).click();

  const withPhone = page.getByRole("article").filter({ hasText: "anna@example.org" });
  await expect(withPhone.getByRole("link", { name: "+12025550123" })).toHaveAttribute(
    "href",
    "tel:+12025550123",
  );
  const withoutPhone = page.getByRole("article").filter({ hasText: "ivan@example.org" });
  await expect(withoutPhone).toBeVisible();
  await expect(withoutPhone.getByRole("link")).toHaveCount(0);
});

test("два гостя выбирают пересекающиеся интервалы и подтверждают соседние встречи", async ({
  page,
  browser,
  baseURL,
}) => {
  const other = await browser.newPage({ baseURL });
  try {
    await choose(other, /Консультация/, "10:00", "Аня", "anna@example.org");
    await choose(page, /Знакомство/, "10:30", "Иван", "ivan@example.org");
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(375);
    await other.getByRole("button", { name: "Подтвердить" }).click();
    await expect(other.getByRole("heading", { name: "Вы записаны на встречу" })).toBeVisible();
    const response = page.waitForResponse((r) => r.url().endsWith("/api/bookings"));
    await page.getByRole("button", { name: "Подтвердить" }).click();
    const conflict = await response;
    expect(conflict.status()).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "SLOT_TAKEN" });
    await expect(page.getByText(/время уже занято/)).toBeVisible();
    await expect(page.getByText("10:00–11:00")).toBeVisible();
    await expect(page.getByRole("button", { name: "Продолжить" })).toBeDisabled();
    await page.getByRole("button", { name: "11:00", exact: true }).click();
    await page.getByRole("button", { name: "Продолжить" }).click();
    await expect(page.getByLabel("Имя", { exact: true })).toHaveValue("Иван");
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue("ivan@example.org");
    await page.getByRole("button", { name: "Подтвердить" }).click();
    await expect(page.getByRole("heading", { name: "Вы записаны на встречу" })).toBeVisible();
    await expect(page.getByText(/11:00–11:30 по Москве/)).toBeVisible();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(375);
    await page.getByRole("link", { name: "На главную" }).click();
    await expect(page.getByRole("heading", { name: "Calendar" })).toBeVisible();
  } finally {
    await other.close();
  }
});
