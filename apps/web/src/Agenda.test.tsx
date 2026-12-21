import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { act, fireEvent, cleanup, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, afterEach, expect, it, vi } from "vitest";
import { App } from "./App";

const endpoint = "/api/bookings/upcoming";
const owner = { name: "Мария Орлова", timeZone: "Europe/Moscow" };
const empty = { owner, serverTime: "2027-01-01T08:59:59Z", bookings: [] };
const introType = { id: "intro", name: "Знакомство", durationMinutes: 30 };
const callType = { id: "call", name: "Звонок", durationMinutes: 23 };
const server = setupServer(
  http.get(endpoint, () => HttpResponse.json(empty)),
  http.get("/api/meeting-types", () =>
    HttpResponse.json({ owner, meetingTypes: [introType, callType] }),
  ),
);
beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  server.resetHandlers();
  window.history.replaceState(null, "", "/");
});
afterAll(() => server.close());
function openOwner() {
  window.history.replaceState(null, "", "/owner");
  render(<App />);
}
it("загружает расписание при входе, после ошибки, по кнопке и при возврате с вкладки типов", async () => {
  let count = 0;
  server.use(
    http.get(endpoint, () => (++count === 1 ? HttpResponse.error() : HttpResponse.json(empty))),
    http.get("/api/meeting-types", () => HttpResponse.json({ owner, meetingTypes: [] })),
  );
  openOwner();
  screen.getByRole("status");
  await screen.findByRole("alert");
  fireEvent.click(screen.getByText("Повторить"));
  await screen.findByText("У вас пока нет встреч");
  screen.getByText(owner.name);
  fireEvent.click(screen.getByText("Обновить"));
  await screen.findByText("У вас пока нет встреч");
  fireEvent.click(screen.getByText("Типы встреч"));
  await screen.findByText("Пока нет типов встреч");
  fireEvent.click(screen.getByText("Встречи"));
  await screen.findByText("У вас пока нет встреч");
  expect(count).toBe(4);
});

it("применяет и сбрасывает фильтры расписания, сохраняя группировку и критерии при повторе", async () => {
  const intro = {
    id: 1,
    meetingType: introType,
    startAt: "2027-01-01T08:30:00Z",
    endAt: "2027-01-01T09:00:00Z",
    guestName: "Нина",
    guestEmail: "nina@example.org",
    guestPhone: "+12025550123",
  };
  const nextDay = {
    ...intro,
    id: 3,
    startAt: "2027-01-02T08:30:00Z",
    endAt: "2027-01-02T09:00:00Z",
  };
  const call = {
    ...intro,
    id: 2,
    meetingType: callType,
    startAt: "2027-01-01T09:00:00Z",
    endAt: "2027-01-01T09:23:00Z",
    guestName: "Иван",
    guestEmail: "ivan@example.org",
  };
  let failFirstCombinedRequest = true;
  server.use(
    http.get(endpoint, ({ request }) => {
      const query = new URL(request.url).searchParams;
      query.sort();
      switch (query.toString()) {
        case "":
          return HttpResponse.json({ ...empty, bookings: [intro, call, nextDay] });
        case "meetingTypeId=intro":
          return HttpResponse.json({ ...empty, bookings: [intro, nextDay] });
        case "phone=%2B1+%28202%29+555-0123":
          return HttpResponse.json({ ...empty, bookings: [intro, nextDay] });
        case "phone=999":
          return HttpResponse.json(empty);
        case "email=NINA&meetingTypeId=intro&phone=555-01":
          return HttpResponse.json({ ...empty, bookings: [intro, nextDay] });
        case "email=IVAN&meetingTypeId=intro":
          if (failFirstCombinedRequest) {
            failFirstCombinedRequest = false;
            return HttpResponse.error();
          }
          return HttpResponse.json(empty);
        default:
          return new HttpResponse(null, { status: 400 });
      }
    }),
  );

  openOwner();
  await screen.findByText(call.guestEmail);
  await screen.findByRole("option", { name: /Знакомство/ });
  const type = screen.getByRole("combobox", { name: "Тип встречи" }) as HTMLSelectElement;
  const email = screen.getByRole("textbox", { name: "Фрагмент email" }) as HTMLInputElement;
  const phone = screen.getByRole("textbox", { name: "Фрагмент телефона" }) as HTMLInputElement;
  const apply = screen.getByRole("button", { name: "Применить" });
  fireEvent.change(phone, { target: { value: "+1 (202) 555-0123" } });
  fireEvent.click(apply);
  screen.getByText("Загружаем встречи…");
  await screen.findByRole("heading", { name: /2 января/ });
  expect(screen.queryByText(call.guestEmail)).toBeNull();

  fireEvent.change(phone, { target: { value: "999" } });
  fireEvent.click(apply);
  await screen.findByText("Встречи по заданным фильтрам не найдены");

  fireEvent.change(phone, { target: { value: "" } });
  fireEvent.change(type, { target: { value: "intro" } });
  fireEvent.click(apply);
  screen.getByText("Загружаем встречи…");
  await screen.findByRole("heading", { name: /2 января/ });
  const [firstDay, secondDay] = screen.getAllByRole("heading", { level: 2 });
  expect(firstDay.textContent).toMatch(/1 января/);
  expect(secondDay.textContent).toMatch(/2 января/);
  expect(screen.queryByText(call.guestEmail)).toBeNull();
  expect(screen.getAllByText(intro.guestEmail)).toHaveLength(2);

  fireEvent.change(email, { target: { value: "IVAN" } });
  fireEvent.click(apply);
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await screen.findByText("Встречи по заданным фильтрам не найдены");
  expect(type.value).toBe("intro");
  expect(email.value).toBe("IVAN");
  expect(screen.queryByRole("article")).toBeNull();

  fireEvent.change(email, { target: { value: "NINA" } });
  fireEvent.change(phone, { target: { value: "555-01" } });
  fireEvent.click(apply);
  await screen.findByRole("heading", { name: /2 января/ });
  expect(screen.queryByText(call.guestEmail)).toBeNull();
  expect(screen.getAllByText(intro.guestEmail)).toHaveLength(2);

  fireEvent.click(screen.getByRole("button", { name: "Сбросить" }));
  await screen.findByText(call.guestEmail);
  expect(type.value).toBe("");
  expect(email.value).toBe("");
  expect(phone.value).toBe("");
  expect(screen.getAllByRole("article")).toHaveLength(3);
});

it.each([
  { reason: "нет цифр", malformed: "  " },
  { reason: "плюс не в начале", malformed: "01+23" },
])(
  "показывает ошибку телефонного фильтра у поля ($reason) и позволяет исправить запрос",
  async ({ malformed }) => {
    const booking = {
      id: 1,
      meetingType: introType,
      startAt: "2027-01-01T09:30:00Z",
      endAt: "2027-01-01T10:00:00Z",
      guestName: "Нина",
      guestEmail: "nina@example.org",
      guestPhone: "+12025550123",
    };
    const otherBooking = {
      id: 2,
      meetingType: callType,
      startAt: "2027-01-01T10:00:00Z",
      endAt: "2027-01-01T10:23:00Z",
      guestName: "Иван",
      guestEmail: "ivan@example.org",
    };
    const message =
      "Введите хотя бы одну цифру. Допустимы пробелы, скобки, дефисы и один + в начале";
    const received: (string | null)[] = [];
    server.use(
      http.get(endpoint, ({ request }) => {
        const phone = new URL(request.url).searchParams.get("phone");
        received.push(phone);
        switch (phone) {
          case null:
            return HttpResponse.json({ ...empty, bookings: [booking, otherBooking] });
          case "0123":
            return HttpResponse.json({ ...empty, bookings: [booking] });
          case malformed:
            return HttpResponse.json(
              {
                code: "VALIDATION_ERROR",
                message: "Проверьте данные запроса",
                errors: [{ field: "phone", message }],
              },
              { status: 400 },
            );
          default:
            return HttpResponse.error();
        }
      }),
    );

    openOwner();
    await screen.findByText(otherBooking.guestEmail);
    const phone = screen.getByRole("textbox", { name: "Фрагмент телефона" }) as HTMLInputElement;
    const apply = screen.getByRole("button", { name: "Применить" });

    fireEvent.change(phone, { target: { value: malformed } });
    fireEvent.click(apply);
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(received).toEqual([null, malformed]);
    expect(screen.getByRole("textbox", { name: "Фрагмент телефона", description: message })).toBe(
      phone,
    );
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(phone.value).toBe(malformed);
    expect(screen.queryByRole("article")).toBeNull();

    fireEvent.change(phone, { target: { value: "0123" } });
    fireEvent.click(apply);
    await screen.findByText(booking.guestEmail);
    expect(received).toEqual([null, malformed, "0123"]);
    expect(screen.queryByText(otherBooking.guestEmail)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("по часам сервера переключает соседние встречи и скрывает вчерашние в полночь без запросов", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2031-01-01T20:00Z"));
  let requests = 0;
  const guest = { guestName: "Нина", guestEmail: "nina@example.org" };
  const intro = {
    id: 1,
    meetingType: { id: "intro", name: "Знакомство", durationMinutes: 30 },
    startAt: "2027-01-01T08:30:00Z",
    endAt: "2027-01-01T09:00:00Z",
    ...guest,
  };
  const next = {
    id: 2,
    meetingType: { id: "call", name: "Звонок", durationMinutes: 23 },
    startAt: "2027-01-01T09:00:00Z",
    endAt: "2027-01-01T09:23:00Z",
    ...guest,
  };
  server.use(
    http.get(endpoint, () => {
      requests++;
      return HttpResponse.json({
        ...empty,
        bookings: [
          intro,
          next,
          { ...intro, id: 3, startAt: "2027-01-02T08:30:00Z", endAt: "2027-01-02T09:00:00Z" },
        ],
      });
    }),
  );
  openOwner();
  await vi.waitFor(() => screen.getByText("Сейчас"));
  screen.getByText(/Московское время/);
  expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(2);
  const [first, second] = screen.getAllByRole("article");
  within(first).getByText("Сейчас");
  screen.getByRole("article", { name: "Будущая встреча Звонок" });
  for (const text of ["12:00–12:23", "Звонок", "23 мин", "Нина", "nina@example.org"])
    within(second).getByText(text);
  act(() => vi.advanceTimersByTime(1000));
  within(second).getByText("Сейчас");
  screen.getByRole("article", { name: "Прошедшая встреча Знакомство" });
  expect(within(first).queryByText("Сейчас")).toBeNull();
  act(() => vi.advanceTimersByTime(23 * 60000));
  expect(screen.queryByText("Сейчас")).toBeNull();
  act(() => vi.advanceTimersByTime((12 * 60 - 23) * 60000));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  screen.getByText(/2 января/);
  expect(requests).toBe(1);
});
