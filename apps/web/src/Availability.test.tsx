import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { cleanup, render, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, afterAll, beforeAll, expect, it } from "vitest";
import { App } from "./App";
import { parseDate } from "./generated/runtime";
import { formatLocalFullDate } from "./time";

const owner = { name: "Мария", timeZone: "Europe/Moscow" };
const short = { id: "short", name: "Обсуждение", durationMinutes: 23 };
const long = { id: "long", name: "Консультация", durationMinutes: 60 };
const endpoint = "/api/meeting-types";
function schedule(type = short) {
  const days = Array.from({ length: 14 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 11, 30 + i)).toISOString().slice(0, 10);
    const slots = Array.from({ length: 36 }, (_, j) => {
      const startAt = new Date(Date.parse(date + "T06:00Z") + j * 900000).toISOString();
      return j > (type === short ? 34 : 32)
        ? { startAt, status: "INSUFFICIENT_TIME", reason: "END_OF_DAY" }
        : { startAt, status: "AVAILABLE" };
    });
    return {
      date,
      availableCount: type === short ? 35 : 33,
      slots,
      busyIntervals: [] as { startAt: string; endAt: string }[],
    };
  });
  return {
    days,
    timeZone: owner.timeZone,
    meetingTypeId: type.id,
    durationMinutes: type.durationMinutes,
    slotStepMinutes: 15,
  };
}
const server = setupServer(
  http.get(endpoint, () => HttpResponse.json({ owner, meetingTypes: [short] })),
  http.get(endpoint + "/:id/availability", ({ params }) =>
    HttpResponse.json(schedule(params.id === "short" ? short : long)),
  ),
);
beforeAll(() => server.listen());
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  server.resetHandlers();
});
afterAll(() => server.close());
function button(name: string | RegExp) {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}
async function open() {
  window.history.replaceState(null, "", "/booking");
  render(<App />);
  await screen.findByText(short.name);
}
it("гость сам выбирает единственный тип и видит точный интервал по Москве", async () => {
  await open();
  expect(screen.queryByText("09:00")).toBeNull();
  fireEvent.click(button(/Обсуждение/));
  await screen.findByText("09:00");
  screen.getByText(/Московское время/);
  expect(button(/30 декабря.*35/).getAttribute("aria-pressed")).toBe("true");
  expect(button(/29 декабря/).disabled).toBe(true);
  expect(button(/17:45/).disabled).toBe(true);
  fireEvent.click(button("09:00"));
  expect(button("09:00").getAttribute("aria-pressed")).toBe("true");
  screen.getByText(/09:00–09:23/);
});
it("даты доступности остаются в календарном часовом поясе устройства", async () => {
  const originalTimeZone = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    expect(formatLocalFullDate(parseDate("2027-01-01"))).toMatch(/1 января/);
    await open();
    fireEvent.click(button(/Обсуждение/));
    await screen.findByText("09:00");
    expect(button(/^30 декабря/)).toBeDefined();
    fireEvent.click(button("Следующий месяц"));
    expect(button(/^1 января/)).toBeDefined();
    fireEvent.click(button(/^1 января/));
    await screen.findByRole("heading", { name: /1 января/ });
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  }
});
it("при смене типа дата сохраняется, интервал обновляется или сбрасывается", async () => {
  server.use(http.get(endpoint, () => HttpResponse.json({ owner, meetingTypes: [short, long] })));
  await open();
  fireEvent.click(button(/Обсуждение/));
  await screen.findByText("09:00");
  fireEvent.click(button("Следующий месяц"));
  fireEvent.click(button(/^1 января/));
  await screen.findByRole("heading", { name: /1 января/ });
  fireEvent.click(button("17:00"));
  fireEvent.click(button(/Консультация/));
  expect(screen.queryByText("17:00")).toBeNull();
  await screen.findByText(/17:00–18:00/);
  expect(button(/^1 января/).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button(/Обсуждение/));
  await screen.findByText(/17:00–17:23/);
  fireEvent.click(button("17:30"));
  fireEvent.click(button(/Консультация/));
  await screen.findByText(/Выбранное время больше недоступно/);
  expect(button(/17:30/).disabled).toBe(true);
  expect(screen.queryByText(/17:30–/)).toBeNull();
});
it("восстановленный старт сохраняет дату и время при выборе другого типа", async () => {
  const start = Date.parse("2026-12-30T06:00:00Z");
  sessionStorage.setItem(
    "calendar.pendingBooking",
    JSON.stringify({
      key: "recovery-key",
      meetingTypeId: short.id,
      start,
      guestName: "Лена",
      guestEmail: "guest@example.org",
    }),
  );
  server.use(http.get(endpoint, () => HttpResponse.json({ owner, meetingTypes: [short, long] })));
  await open();
  await screen.findByDisplayValue("guest@example.org");
  fireEvent.click(button(/Консультация/));
  await screen.findByRole("heading", { name: /30 декабря/ });
  await screen.findByText(/Вы выбрали 09:00–10:00/);
  expect(button("09:00").getAttribute("aria-pressed")).toBe("true");
});
function fill(day: ReturnType<typeof schedule>["days"][number]) {
  day.availableCount = 0;
  day.slots = day.slots.map(({ startAt }) => ({ startAt, status: "BUSY" }));
  day.busyIntervals = day.slots
    .filter((_, i) => i % 2 === 0)
    .map(({ startAt }) => ({
      startAt,
      endAt: new Date(Date.parse(startAt) + 1800000).toISOString(),
    }));
}
it("расписание пропускает занятый день, но позволяет его посмотреть", async () => {
  const data = schedule();
  fill(data.days[0]);
  server.use(http.get(endpoint + "/short/availability", () => HttpResponse.json(data)));
  await open();
  fireEvent.click(button(/Обсуждение/));
  await screen.findByRole("heading", { name: /31 декабря/ });
  fireEvent.click(button(/30 декабря.*0$/));
  await screen.findByText(/Выберите другую дату/);
  screen.getByText("09:00–09:30");
  screen.getByText("09:30–10:00");
  expect(screen.queryByText("09:15")).toBeNull();
});
it("если всё окно занято, показывает завтра и предлагает другой тип", async () => {
  const data = schedule();
  data.days.forEach(fill);
  server.use(http.get(endpoint + "/short/availability", () => HttpResponse.json(data)));
  await open();
  fireEvent.click(button(/Обсуждение/));
  await screen.findByText(/Выберите другой тип/);
  screen.getByRole("heading", { name: /30 декабря/ });
});
it("после ошибки обновления даты прежние старты скрыты до повтора", async () => {
  await open();
  fireEvent.click(button(/Обсуждение/));
  await screen.findByText("09:00");
  fireEvent.click(button("09:00"));
  server.use(
    http.get(endpoint + "/short/availability", () => HttpResponse.error(), { once: true }),
  );
  fireEvent.click(button(/31 декабря/));
  screen.getByText(/Загружаем расписание/);
  await screen.findByRole("alert");
  expect(screen.queryByText(/09:00/)).toBeNull();
  fireEvent.click(button("Повторить"));
  await screen.findByRole("heading", { name: /31 декабря/ });
  expect(button("09:00").getAttribute("aria-pressed")).toBe("false");
});

async function choose() {
  await open();
  fireEvent.click(button(/Обсуждение/));
  fireEvent.click(await screen.findByText("09:00"));
  fireEvent.click(button("Продолжить"));
}
it("перед подтверждением гость видит детали и предупреждение, смена типа сохраняет контакты", async () => {
  server.use(http.get(endpoint, () => HttpResponse.json({ owner, meetingTypes: [short, long] })));
  await choose();
  const warning = screen.getByText(/демо публичное.*контакты доступны.*только вымышленные/i);
  const phone = screen.getByLabelText(/Телефон/) as HTMLInputElement;
  expect(phone.required).toBe(false);
  for (const field of [screen.getByLabelText("Имя"), screen.getByLabelText("Email"), phone]) {
    expect(warning.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  screen.getByText(/30 декабря.*09:00–09:23.*Моск/);
  screen.getByText(owner.name);
  fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Лена" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.org" } });
  fireEvent.change(phone, { target: { value: "+1 (202) 555-0123" } });
  fireEvent.click(button(/Консультация/));
  await screen.findByText(/09:00–10:00/);
  fireEvent.click(button("Продолжить"));
  screen.getByDisplayValue("Лена");
  screen.getByDisplayValue("guest@example.org");
  screen.getByDisplayValue("+1 (202) 555-0123");
});

function enter(name = "  Лена ", email = "Guest@example.org") {
  fireEvent.change(screen.getByLabelText("Имя"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.click(button("Подтвердить"));
}
it("ошибки ввода привязаны к полям до запроса", async () => {
  await choose();
  enter(" ", "a@");
  screen.getByText(/Введите имя/);
  screen.getByText(/корректный email/);
  enter("а".repeat(101), "b".repeat(245) + "@example.org");
  screen.getByText(/100 символов/);
  screen.getByText(/254 символов/);
});

it("не отправляет форму с неверным телефоном и сохраняет имя и email", async () => {
  let requests = 0;
  server.use(
    http.post("/api/bookings", () => {
      requests++;
      return HttpResponse.error();
    }),
  );
  await choose();
  const phone = screen.getByLabelText(/Телефон/);
  fireEvent.change(phone, { target: { value: "202-555-0123" } });
  enter();
  const error = within(screen.getByRole("region", { name: "Подтверждение записи" })).getByRole(
    "alert",
  );
  expect(error.textContent).toMatch(/международный номер с \+/);
  expect(phone.getAttribute("aria-describedby")).toBe(error.id);
  expect((screen.getByLabelText("Имя") as HTMLInputElement).value).toBe("  Лена ");
  screen.getByDisplayValue("Guest@example.org");
  expect(requests).toBe(0);
});

it("одна отправка с ключом, точное подтверждение и новая запись без контактов", async () => {
  const requests: unknown[] = [];
  const payload = {
    meetingTypeId: short.id,
    startAt: "2026-12-30T06:00:00.000Z",
    guestName: "Лена",
    guestEmail: "Guest@example.org",
  };
  server.use(
    http.post("/api/bookings", async ({ request }) => {
      requests.push({ key: request.headers.get("Idempotency-Key"), body: await request.json() });
      return HttpResponse.json(
        {
          id: 1,
          meetingType: short,
          startAt: payload.startAt,
          endAt: "2026-12-30T06:23:00.000Z",
          guestName: payload.guestName,
          guestEmail: payload.guestEmail,
        },
        { status: 201 },
      );
    }),
  );
  await choose();
  enter();
  expect(button(/Подтверждаем/).disabled).toBe(true);
  fireEvent.click(button(/Подтверждаем/));
  await screen.findByRole("heading", { name: "Вы записаны на встречу" });
  expect(requests).toEqual([
    {
      key: expect.stringMatching(
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i,
      ),
      body: payload,
    },
  ]);
  screen.getByText(/30 декабря.*09:00–09:23.*Моск/);
  screen.getByText(/Обсуждение.*23 мин/);
  screen.getByText(owner.name);
  screen.getByText("Лена");
  screen.getByText("Guest@example.org");
  expect(screen.getByRole("link", { name: "На главную" }).getAttribute("href")).toBe("/");
  fireEvent.click(button("Записаться ещё"));
  fireEvent.click(await screen.findByText(short.name));
  fireEvent.click(await screen.findByText("09:00"));
  fireEvent.click(button("Продолжить"));
  expect(screen.getAllByDisplayValue("")).toHaveLength(3);
});
it("конфликт сохраняет выбранную дату и контакты, обновляет занятость и сбрасывает старт", async () => {
  await open();
  fireEvent.click(button(/Обсуждение/));
  fireEvent.click(await screen.findByRole("button", { name: /31 декабря/ }));
  fireEvent.click(await screen.findByText("09:00"));
  fireEvent.click(button("Продолжить"));
  const data = schedule();
  const day = data.days[1];
  day.availableCount -= 2;
  day.slots[0].status = day.slots[1].status = "BUSY";
  day.busyIntervals = [{ startAt: day.slots[0].startAt, endAt: day.slots[2].startAt }];
  server.use(
    http.post("/api/bookings", () =>
      HttpResponse.json({ code: "SLOT_TAKEN", message: "Занято" }, { status: 409 }),
    ),
    http.get(endpoint + "/short/availability", () => HttpResponse.json(data)),
  );
  enter();
  await screen.findByText(/время уже занято/i);
  screen.getByRole("heading", { name: /31 декабря/ });
  screen.getByText("09:00–09:30");
  expect(button("Продолжить").disabled).toBe(true);
  fireEvent.click(button("09:30"));
  fireEvent.click(button("Продолжить"));
  screen.getByDisplayValue(/Лена/);
  screen.getByDisplayValue("Guest@example.org");
});
it.each([
  ["DATE_OUT_OF_RANGE", /дата.*вышла/i],
  ["INVALID_START_TIME", /недопустимое время/i],
])("%s обновляет доступность", async (code, notice) => {
  await choose();
  const data = schedule();
  fill(data.days[0]);
  server.use(
    http.post("/api/bookings", () =>
      HttpResponse.json({ code, message: "Ошибка" }, { status: 400 }),
    ),
    http.get(endpoint + "/short/availability", () => HttpResponse.json(data)),
  );
  enter();
  await screen.findByText(notice);
  screen.getByRole("heading", { name: code === "DATE_OUT_OF_RANGE" ? /31 декабря/ : /30 декабря/ });
  expect(button("Продолжить").disabled).toBe(true);
});
it("после удаления типа обновляет каталог и сохраняет контакты", async () => {
  await choose();
  server.use(
    http.post("/api/bookings", () =>
      HttpResponse.json(
        { code: "MEETING_TYPE_NOT_FOUND", message: "Тип не найден" },
        { status: 404 },
      ),
    ),
    http.get(endpoint, () => HttpResponse.json({ owner, meetingTypes: [long] })),
  );
  enter();
  await screen.findByText(long.name);
  screen.getByText(/Выберите другой тип/);
  fireEvent.click(button(/Консультация/));
  fireEvent.click(await screen.findByText("09:00"));
  fireEvent.click(button("Продолжить"));
  screen.getByDisplayValue(/Лена/);
});
it("после 404 доступности обновляет каталог и сохраняет введённые контакты", async () => {
  server.use(http.get(endpoint, () => HttpResponse.json({ owner, meetingTypes: [short, long] })));
  await open();
  fireEvent.click(button(/Обсуждение/));
  await screen.findByText("09:00");
  fireEvent.click(button("09:00"));
  fireEvent.click(button("Продолжить"));
  fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Лена" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.org" } });
  server.use(
    http.get(endpoint + "/long/availability", () =>
      HttpResponse.json(
        { code: "MEETING_TYPE_NOT_FOUND", message: "Тип не найден" },
        { status: 404 },
      ),
    ),
  );
  fireEvent.click(button(/Консультация/));
  await screen.findByText(/Тип встречи недоступен/);
  await screen.findByText(short.name);
  fireEvent.click(button(/Обсуждение/));
  await screen.findByText("09:00");
  fireEvent.click(button("09:00"));
  fireEvent.click(button("Продолжить"));
  expect(screen.getByDisplayValue("Лена")).toBeDefined();
  expect(screen.getByDisplayValue("guest@example.org")).toBeDefined();
});
it.each([
  ["guestEmail", "Email"],
  ["guestPhone", /Телефон/],
] as const)("связывает ошибку сервера с полем %s", async (field, label) => {
  await choose();
  server.use(
    http.post("/api/bookings", () =>
      HttpResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: "Ошибка",
          errors: [{ field, message: "Исправьте контактные данные" }],
        },
        { status: 400 },
      ),
    ),
  );
  enter();
  const error = await screen.findByText("Исправьте контактные данные");
  expect(screen.getByLabelText(label).getAttribute("aria-describedby")).toBe(error.id);
});
it("при недоступном сервисе повторяет подтверждение с прежним ключом", async () => {
  await choose();
  const keys: (string | null)[] = [];
  server.use(
    http.post("/api/bookings", ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      return HttpResponse.json(
        { code: "SERVICE_UNAVAILABLE", message: "Сервис недоступен" },
        { status: 503 },
      );
    }),
  );
  enter();
  fireEvent.click(await screen.findByText("Повторить"));
  await screen.findByText("Повторить");
  expect(keys).toEqual([expect.any(String), keys[0]]);
});
it.each([
  [500, HttpResponse.json({ message: "Ошибка" }, { status: 500 })],
  [500, HttpResponse.json({ code: "SLOT_TAKEN", message: "Ошибка" }, { status: 500 })],
  [502, HttpResponse.text("upstream failure", { status: 502 })],
  [503, HttpResponse.json({ code: "NEW_SERVER_ERROR", message: "Ошибка" }, { status: 503 })],
])(
  "сохраняет ключ и повторяет тот же запрос после неизвестной ошибки %s",
  async (_status, response) => {
    await choose();
    const keys: (string | null)[] = [];
    server.use(
      http.post("/api/bookings", ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return keys.length === 1
          ? response
          : HttpResponse.json(
              {
                id: 1,
                meetingType: short,
                startAt: "2026-12-30T06:00:00.000Z",
                endAt: "2026-12-30T06:23:00.000Z",
                guestName: "Лена",
                guestEmail: "Guest@example.org",
              },
              { status: 201 },
            );
      }),
    );
    enter();
    fireEvent.click(await screen.findByText("Повторить"));
    await screen.findByText("Вы записаны на встречу");
    expect(keys).toEqual([expect.any(String), keys[0]]);
  },
);
it.each([undefined, "+1 (202) 555-0123"])(
  "после потери ответа восстанавливает телефон %s и вручную повторяет исходный запрос",
  async (guestPhone) => {
    const requests: unknown[] = [];
    const data = schedule();
    fill(data.days[0]);
    await choose();
    server.use(
      http.get(endpoint + "/short/availability", () => HttpResponse.json(data)),
      http.post("/api/bookings", async ({ request }) => {
        requests.push({
          key: request.headers.get("Idempotency-Key"),
          body: await request.json(),
          saved: sessionStorage.length,
        });
        if (requests.length === 1) return HttpResponse.error();
        return HttpResponse.json(
          {
            id: 1,
            meetingType: short,
            startAt: "2026-12-30T06:00:00.000Z",
            endAt: "2026-12-30T06:23:00.000Z",
            guestName: "Лена",
            guestEmail: "Guest@example.org",
          },
          { status: 201 },
        );
      }),
    );
    if (guestPhone)
      fireEvent.change(screen.getByLabelText(/Телефон/), { target: { value: guestPhone } });
    enter();
    await screen.findByText("Не удалось получить подтверждение записи");
    expect(requests).toMatchObject([{ saved: 1, key: expect.any(String) }]);
    expect(requests[0]).toHaveProperty("body", {
      meetingTypeId: short.id,
      startAt: "2026-12-30T06:00:00.000Z",
      guestName: "Лена",
      guestEmail: "Guest@example.org",
      ...(guestPhone ? { guestPhone } : {}),
    });
    cleanup();
    await open();
    await screen.findByDisplayValue("Guest@example.org");
    screen.getByDisplayValue(/Лена/);
    expect((screen.getByLabelText(/Телефон/) as HTMLInputElement).value).toBe(guestPhone ?? "");
    screen.getByText(/30 декабря.*09:00–09:23/);
    expect(requests).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Имя"), { target: { value: "Лена  " } });
    if (guestPhone)
      fireEvent.change(screen.getByLabelText(/Телефон/), { target: { value: "+12025550123" } });
    fireEvent.click(button("Повторить"));
    await screen.findByText("Вы записаны на встречу");
    expect(requests).toEqual([requests[0], requests[0]]);
    expect(sessionStorage.length).toBe(0);
  },
);
it("предупреждает при изменении данных после 500 и начинает новое подтверждение после конфликта ключа", async () => {
  await choose();
  const keys: (string | null)[] = [];
  server.use(
    http.post("/api/bookings", ({ request }) => {
      keys.push(request.headers.get("Idempotency-Key"));
      return keys.length === 1
        ? HttpResponse.json({ code: "INTERNAL_ERROR", message: "Ошибка" }, { status: 500 })
        : HttpResponse.json(
            { code: "IDEMPOTENCY_KEY_REUSED", message: "Конфликт" },
            { status: 409 },
          );
    }),
  );
  enter();
  await screen.findByText("Не удалось получить подтверждение записи");
  screen.getByText("Повторить");
  fireEvent.change(screen.getByLabelText(/Телефон/), { target: { value: "+12025550123" } });
  screen.getByText(/запись могла сохраниться/i);
  fireEvent.click(button("Подтвердить"));
  await screen.findByText(/Начните новое подтверждение/);
  expect(sessionStorage.length).toBe(0);
  expect(keys[1]).not.toBe(keys[0]);
  fireEvent.click(button("Подтвердить"));
  await screen.findByText(/Начните новое подтверждение/);
  expect(new Set(keys).size).toBe(3);
});
