export type PendingBooking = {
  key: string;
  meetingTypeId: string;
  start: number;
  guestName: string;
  guestEmail: string;
  guestPhone?: string;
};
const storageKey = "calendar.pendingBooking";
export function restoreBooking(): PendingBooking | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if (
      saved &&
      typeof saved.key === "string" &&
      typeof saved.meetingTypeId === "string" &&
      typeof saved.guestName === "string" &&
      typeof saved.guestEmail === "string" &&
      (saved.guestPhone === undefined || typeof saved.guestPhone === "string") &&
      typeof saved.start === "number" &&
      Number.isFinite(+new Date(saved.start))
    )
      return saved;
  } catch {
    // Storage may be disabled in this tab.
  }
  return undefined;
}
export function saveBooking(booking?: PendingBooking) {
  try {
    if (booking) sessionStorage.setItem(storageKey, JSON.stringify(booking));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // In-memory retries still work without storage.
  }
}
