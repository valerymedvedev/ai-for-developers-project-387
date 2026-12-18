import type { AvailabilityDay, Slot } from "./generated/models";
import { owner, ownerWorkingHours } from "./meeting-types.service";

export const minute = 60_000;
export const step = 15 * minute;
const day = 24 * 60 * minute;
export const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone: owner.timeZone });
const offset = new Intl.DateTimeFormat("en", {
  timeZone: owner.timeZone,
  timeZoneName: "longOffset",
});

function zoneOffset(midnightUTC: number) {
  return offset
    .formatToParts(midnightUTC)
    .find((part) => part.type === "timeZoneName")!
    .value.slice(3);
}

export function startOfToday(now: number) {
  const date = localDate.format(now);
  return Date.parse(date + "T00:00:00" + zoneOffset(Date.parse(date)));
}

export function bookingWindow(now: number) {
  const today = Date.parse(localDate.format(now));
  return Array.from({ length: 14 }, (_, index) => {
    const midnightUTC = today + (index + 1) * day;
    const date = new Date(midnightUTC).toISOString().slice(0, 10);
    const zone = zoneOffset(midnightUTC);
    return {
      date,
      open: Date.parse(date + "T" + ownerWorkingHours.open + zone),
      close: Date.parse(date + "T" + ownerWorkingHours.close + zone),
    };
  });
}

type WorkingDay = ReturnType<typeof bookingWindow>[number];
export function availabilityDay(
  { date, open, close }: WorkingDay,
  durationMinutes: number,
  bookings: { start: number; end: number }[],
): AvailabilityDay {
  const intervals = bookings.filter((b) => b.start >= open && b.start < close);
  const busyIntervals = intervals.map(({ start, end }) => ({
    startAt: new Date(start).toISOString(),
    endAt: new Date(Math.ceil(end / step) * step).toISOString(),
  }));
  const slots = Array.from({ length: (close - open) / step }, (_, index): Slot => {
    const start = open + index * step;
    const startAt = new Date(start).toISOString();
    const end = start + durationMinutes * minute;
    const conflict = intervals.find((b) => b.start < end && b.end > start);
    if (conflict) {
      if (conflict.start <= start) return { startAt, status: "BUSY" };
      return { startAt, status: "INSUFFICIENT_TIME", reason: "NEXT_BOOKING" };
    }
    if (end > close) return { startAt, status: "INSUFFICIENT_TIME", reason: "END_OF_DAY" };
    return { startAt, status: "AVAILABLE" };
  });
  return {
    date,
    slots,
    busyIntervals,
    availableCount: slots.filter((slot) => slot.status === "AVAILABLE").length,
  };
}
