const clocks = new Map<string, Intl.DateTimeFormat>();
const fullDates = new Map<string, Intl.DateTimeFormat>();
const days = new Map<string, Intl.DateTimeFormat>();
const dates = new Map<string, Intl.DateTimeFormat>();

function formatter<T extends Intl.DateTimeFormat>(
  cache: Map<string, T>,
  timeZone: string,
  create: () => T,
): T {
  let value = cache.get(timeZone);
  if (!value) {
    value = create();
    cache.set(timeZone, value);
  }
  return value;
}

export function formatTime(value: Date | number, timeZone: string, locale = "ru") {
  return formatter(
    clocks,
    timeZone,
    () => new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit" }),
  ).format(value);
}

export function formatFullDate(value: Date | number, timeZone: string, locale = "ru") {
  return formatter(
    fullDates,
    timeZone,
    () =>
      new Intl.DateTimeFormat(locale, { timeZone, day: "numeric", month: "long", year: "numeric" }),
  ).format(value);
}

export function formatDay(value: Date | number, timeZone: string, locale = "ru-RU") {
  return formatter(
    days,
    timeZone,
    () => new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full" }),
  ).format(value);
}

export function formatLocalFullDate(value: Date | number, locale = "ru") {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(value);
}

export function formatLocalMonth(value: Date | number, locale = "ru") {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(value);
}

export function formatCalendarDate(value: Date | number, timeZone: string) {
  return formatter(dates, timeZone, () => new Intl.DateTimeFormat("sv-SE", { timeZone })).format(
    value,
  );
}
