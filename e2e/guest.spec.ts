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

test("владелец применяет три фильтра одновременно и возвращает полное расписание", async ({
  page,
}) => {
  const matchingEmail = "match-guest@example.org";
  const matchingPhone = "+1 (202) 555-0123";
  const bookings = [
    { type: /Знакомство/, interval: "09:00–09:30", email: matchingEmail, phone: matchingPhone },
    { type: /Консультация/, interval: "10:00–11:00", email: matchingEmail, phone: matchingPhone },
    {
      type: /Знакомство/,
      interval: "11:00–11:30",
      email: "other-guest@example.org",
      phone: matchingPhone,
    },
    {
      type: /Знакомство/,
      interval: "12:00–12:30",
      email: matchingEmail,
      phone: "+1 (202) 555-0199",
    },
    { type: /Знакомство/, interval: "13:00–13:30", email: matchingEmail },
  ];

  for (const { type, interval, email, phone } of bookings) {
    const [start] = interval.split("–");
    await choose(page, type, start, "Нина", email);
    if (phone) await page.getByLabel(/Телефон/).fill(phone);
    await page.getByRole("button", { name: "Подтвердить" }).click();
    await expect(page.getByRole("heading", { name: "Вы записаны на встречу" })).toBeVisible();
  }
  await page.getByRole("link", { name: "Владельцу" }).click();

  const articles = page.getByRole("article");
  const typeFilter = page.getByLabel("Тип встречи", { exact: true });
  const emailFilter = page.getByLabel("Фрагмент email");
  const phoneFilter = page.getByLabel("Фрагмент телефона");
  const apply = page.getByRole("button", { name: "Применить" });
  await expect(articles).toHaveCount(bookings.length);

  await typeFilter.selectOption("intro");
  await emailFilter.fill("MATCH-GUEST");
  await phoneFilter.fill("(555) 012");
  await apply.click();
  // Each single-criterion mismatch adds an extra card if that criterion is ignored.
  await expect(articles).toHaveCount(1);
  await expect(articles.getByText("09:00–09:30", { exact: true })).toBeVisible();

  await emailFilter.fill("OTHER-GUEST");
  await phoneFilter.fill("(555) 019");
  await apply.click();
  await expect(page.getByText("Встречи по заданным фильтрам не найдены")).toBeVisible();
  await expect(articles).toHaveCount(0);

  await page.getByRole("button", { name: "Сбросить" }).click();
  await expect(typeFilter).toHaveValue("");
  await expect(emailFilter).toHaveValue("");
  await expect(phoneFilter).toHaveValue("");
  await expect(articles).toHaveCount(bookings.length);
  for (const { interval } of bookings) {
    await expect(articles.getByText(interval, { exact: true })).toBeVisible();
  }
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
