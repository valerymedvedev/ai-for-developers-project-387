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

test("владелец находит запись по телефону и видит её до конца московского дня", async ({
  page,
}) => {
  await page.clock.install();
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

  const phoneFilter = page.getByLabel("Фрагмент телефона");
  const applyFilters = page.getByRole("button", { name: "Применить" });
  const phoneFragment = "(555) 01";
  await phoneFilter.fill(phoneFragment);
  await applyFilters.click();
  await expect(withPhone).toBeVisible();
  await expect(withoutPhone).toHaveCount(0);
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByText("10:00–10:30")).toBeVisible();

  await page.getByRole("button", { name: "Сбросить" }).click();
  await expect(phoneFilter).toHaveValue("");
  await expect(withPhone).toBeVisible();
  await expect(withoutPhone).toBeVisible();

  await phoneFilter.fill(phoneFragment);
  const filtered = page.waitForResponse(
    (response) => new URL(response.url()).searchParams.get("phone") === phoneFragment,
  );
  await applyFilters.click();
  const { serverTime, bookings } = await (await filtered).json();
  await expect(withPhone).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(1);

  // This slot starts at 10:00 Moscow time; 14 hours later it is the next Moscow day.
  const midnight = Date.parse(bookings[0].startAt) + 14 * 60 * 60 * 1000;
  await page.clock.fastForward(midnight - Date.parse(serverTime) - 10000);
  await expect(withPhone).toHaveAccessibleName("Прошедшая встреча Знакомство");
  await page.clock.fastForward(20000);
  await expect(page.getByText("Встречи по заданным фильтрам не найдены")).toBeVisible();
  await expect(withPhone).toHaveCount(0);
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
