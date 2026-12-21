import { test, expect } from "./fixtures";

test("гость открывает каталог с главной и по прямой ссылке", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url());
  });
  await page.goto("/");
  await expect(page.getByText("Как это работает")).toBeVisible();
  expect(requests).toEqual([]);
  for (const role of ["banner", "main"] as const) {
    await page.getByRole(role).getByRole("link", { name: "Записаться" }).click();
    await expect(page.getByText("Александр Иванов")).toBeVisible();
    await expect(page.getByRole("listitem")).toContainText([
      "Знакомство30 мин",
      "Консультация60 мин",
    ]);
    await page.getByRole("link", { name: "Calendar" }).click();
  }
  await page.setViewportSize({ width: 375, height: 750 });
  await page.goto("/booking");
  await expect(page.getByText("Консультация")).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(375);
});

test("тип владельца доступен гостю без показа id", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 750 });
  await page.goto("/");
  await page.getByRole("link", { name: "Владельцу" }).click();
  await expect(page).toHaveURL(/\/owner$/);
  await page.reload();
  await page.getByRole("button", { name: "Типы встреч" }).click();
  await page.getByRole("button", { name: "Создать тип встречи" }).click();
  const id = await page.getByLabel("Идентификатор").inputValue();
  expect(id).toHaveLength(36);
  await page.getByLabel("Название").fill("Обзор проекта");
  await page.getByLabel("Длительность, мин").fill("37");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(page.getByText("Тип встречи создан")).toBeVisible();
  await expect(page.getByText(id)).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("link", { name: "Записаться" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Обзор проекта" })).toContainText(
    "37 мин",
  );
  await expect(page.getByText(id)).toHaveCount(0);

  await page.getByRole("button", { name: /Обзор проекта/ }).click();
  const date = page.getByRole("button", { name: /свободных стартов/, pressed: true });
  const label = (await date.getAttribute("aria-label"))!.split(",")[0];
  const refreshed = page.waitForResponse((r) =>
    r.url().endsWith(`/meeting-types/${id}/availability`),
  );
  await date.click();
  await refreshed;
  await page.getByRole("button", { name: "14:00", exact: true }).click();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByLabel("Имя", { exact: true }).fill("Нина");
  const email = "nina.long.address.for.mobile.layout@example.org";
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Подтвердить" }).click();
  await expect(page.getByRole("heading", { name: "Вы записаны на встречу" })).toBeVisible();
  await expect(page.getByText(/14:00–14:37 по Москве/)).toBeVisible();
  await page.goto("/owner");
  await expect(page.getByRole("heading", { name: label })).toBeVisible();
  const booking = page.getByRole("article").filter({ hasText: email });
  for (const text of ["Обзор проекта", "14:00–14:37", "37 мин", "Нина", email])
    await expect(booking.getByText(text)).toBeVisible();

  const typeFilter = page.getByLabel("Тип встречи", { exact: true });
  const emailFilter = page.getByLabel("Фрагмент email");
  const apply = page.getByRole("button", { name: "Применить" });
  await typeFilter.selectOption("intro");
  await emailFilter.fill("LONG.ADDRESS");
  await apply.click();
  await expect(page.getByText("Встречи по заданным фильтрам не найдены")).toBeVisible();
  await expect(booking).toHaveCount(0);

  await typeFilter.selectOption(id);
  await apply.click();
  await expect(booking).toBeVisible();
  await page.getByRole("button", { name: "Сбросить" }).click();
  await expect(typeFilter).toHaveValue("");
  await expect(emailFilter).toHaveValue("");
  await expect(booking).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(320);
});
