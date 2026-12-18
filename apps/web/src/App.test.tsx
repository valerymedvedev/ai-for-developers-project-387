import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { fireEvent, cleanup, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, afterEach, expect, it } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it("главная страница объясняет гостю, как записаться", () => {
  render(<App />);
  screen.getByRole("heading", { level: 1, name: "Calendar" });
  screen.getByText("Быстрая запись на звонок");
  screen.getByText(/Выберите тип встречи, удобную дату и свободное время/);
  screen.getByRole("heading", { name: "Как это работает" });
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Выберите тип встречи.",
    "Найдите удобную дату и свободное время.",
    "Укажите контактные данные и подтвердите запись.",
  ]);
});

it("ссылка в шапке и основное действие ведут на страницу записи", () => {
  render(<App />);
  for (const role of ["banner", "main"]) {
    const link = within(screen.getByRole(role)).getByRole("link", { name: "Записаться" });
    expect(link.getAttribute("href")).toBe("/booking");
  }
});

it("при прямом открытии страницы записи гость может вернуться на главную", () => {
  window.history.replaceState(null, "", "/booking");
  render(<App />);
  screen.getByRole("heading", { name: "Запись на звонок" });
  for (const name of ["Вернуться на главную", "Calendar"]) {
    expect(screen.getByRole("link", { name }).getAttribute("href")).toBe("/");
  }
});

const endpoint = "/api/meeting-types";
const owner = { name: "Мария Орлова", timeZone: "Europe/Moscow" };
const catalog = {
  owner,
  meetingTypes: [
    { id: "secret", name: "Разбор проекта", durationMinutes: 37, description: "Обсудим дизайн" },
    { id: "a", name: "Интервью", durationMinutes: 22 },
  ],
};
const server = setupServer(http.get(endpoint, () => HttpResponse.json(catalog)));
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
function openCatalog() {
  window.history.replaceState(null, "", "/booking");
  render(<App />);
}
it("гость видит типы в порядке создания, без технических идентификаторов", async () => {
  openCatalog();
  screen.getByRole("status");
  await screen.findByText(owner.name);
  const rows = screen.getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    "Разбор проекта37 минОбсудим дизайн",
    "Интервью22 мин",
  ]);
  expect(screen.queryByText("secret")).toBeNull();
});
it("пустой каталог сохраняет имя владельца", async () => {
  server.use(http.get(endpoint, () => HttpResponse.json({ owner, meetingTypes: [] })));
  openCatalog();
  await screen.findByText(owner.name);
  screen.getByText("Пока нет доступных типов встреч");
});
it.each([
  ["без сети", () => HttpResponse.error()],
  [
    "при ошибке сервера",
    () => HttpResponse.json({ code: "INTERNAL_ERROR", message: "Ошибка" }, { status: 500 }),
  ],
] as const)("можно повторить загрузку %s", async (_, failure) => {
  server.use(http.get(endpoint, failure, { once: true }));
  openCatalog();
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await screen.findByText(owner.name);
  expect(screen.queryByRole("alert")).toBeNull();
});

async function openTypeForm() {
  server.use(
    http.get("/api/bookings/upcoming", () =>
      HttpResponse.json({ owner, serverTime: "2027-01-01T00:00:00Z", bookings: [] }),
    ),
  );
  window.history.replaceState(null, "", "/owner");
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Типы встреч" }));
  fireEvent.click(await screen.findByRole("button", { name: "Создать тип встречи" }));
}

it("владелец видит каталог, может отменить создание и получает новый UUID", async () => {
  await openTypeForm();
  screen.getByText("secret");
  screen.getByText("Обсудим дизайн");
  const id = screen.getByLabelText("Идентификатор") as HTMLInputElement;
  expect(id.value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  fireEvent.click(screen.getByText("Отмена"));
  expect(screen.queryByLabelText("Идентификатор")).toBeNull();
  fireEvent.click(screen.getByText("Создать тип встречи"));
  expect(screen.queryByDisplayValue(id.value)).toBeNull();
});

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
it("отправляет один нормализованный тип и добавляет его в конец каталога", async () => {
  const inputs: unknown[] = [];
  server.use(
    http.post(endpoint, async ({ request }) => {
      const type = await request.json();
      inputs.push(type);
      return HttpResponse.json(type, { status: 201 });
    }),
  );
  await openTypeForm();
  fill("Идентификатор", " a-1 ");
  fill("Название", " Интервью ");
  fill("Описание", "   ");
  fill("Длительность, мин", "37");
  const submit = screen.getByRole("button", { name: "Создать" });
  fireEvent.click(submit);
  fireEvent.click(submit);
  await screen.findByText("Тип встречи создан");
  expect(inputs).toEqual([{ id: "a-1", name: "Интервью", durationMinutes: 37 }]);
  expect(screen.queryByLabelText("Название")).toBeNull();
  expect(screen.getAllByRole("listitem").at(-1)?.textContent).toContain("a-1");
});

it("при конфликте сохраняет все поля и меняет id только по просьбе владельца", async () => {
  server.use(
    http.post(endpoint, () =>
      HttpResponse.json(
        { code: "MEETING_TYPE_ID_TAKEN", message: "Этот идентификатор уже занят" },
        { status: 409 },
      ),
    ),
  );
  await openTypeForm();
  fill("Идентификатор", "secret");
  fill("Название", "Демо");
  fill("Описание", "Новая версия");
  fill("Длительность, мин", "37");
  fireEvent.click(screen.getByText("Создать"));
  await screen.findByText("Этот идентификатор уже занят");
  screen.getByDisplayValue("secret");
  fireEvent.click(screen.getByText("Сгенерировать новый id"));
  expect(screen.queryByDisplayValue("secret")).toBeNull();
  for (const value of ["Демо", "Новая версия", "37"]) screen.getByDisplayValue(value);
});

it("проверяет поля до запроса, показывает ошибку сервера у поля", async () => {
  let count = 0;
  server.use(
    http.post(endpoint, () => {
      count++;
      return HttpResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: "Проверьте данные запроса",
          errors: [{ field: "name", message: "Проверьте значение поля" }],
        },
        { status: 400 },
      );
    }),
  );
  await openTypeForm();
  fill("Идентификатор", "BAD-id");
  fill("Название", " ");
  fill("Описание", "🙂".repeat(1001));
  fill("Длительность, мин", "37.5");
  fireEvent.click(screen.getByText("Создать"));
  expect(screen.getAllByRole("alert")).toHaveLength(4);
  screen.getByText(/строчные латинские/);
  expect(count).toBe(0);
  fill("Идентификатор", "new");
  fill("Название", "Обзор");
  fill("Описание", "🙂".repeat(1000));
  fill("Длительность, мин", "37");
  fireEvent.click(screen.getByText("Создать"));
  const error = await screen.findByText("Проверьте значение поля");
  expect(screen.getByLabelText("Название").getAttribute("aria-describedby")).toBe(error.id);
  screen.getByDisplayValue("Обзор");
});
