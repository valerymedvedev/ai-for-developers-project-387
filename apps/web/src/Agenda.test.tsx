import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { act, fireEvent, cleanup, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, afterEach, expect, it, vi } from "vitest";
import { App } from "./App";

const endpoint = "/api/bookings/upcoming";
const owner = { name: "Мария Орлова", timeZone: "Europe/Moscow" };
const empty = { owner, serverTime: "2027-01-01T08:59:59Z", bookings: [] };
const server = setupServer(http.get(endpoint, () => HttpResponse.json(empty)));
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
