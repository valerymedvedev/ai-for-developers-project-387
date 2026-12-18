import { type ReactNode, useEffect, useState } from "react";
import { BookingsApi, Configuration, type UpcomingBookingsResponse } from "./generated";
import { formatCalendarDate, formatDay, formatTime } from "./time";

const api = new BookingsApi(new Configuration({ basePath: "" }));

export function Agenda({ tabs }: { tabs: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<UpcomingBookingsResponse | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api
      .listUpcomingBookings({ signal })
      .then((response) => {
        if (!signal.aborted) setResult(response);
      })
      .catch(() => {
        if (!signal.aborted) setResult(null);
      });
    return () => controller.abort();
  }, [attempt]);
  function reload() {
    setResult(undefined);
    setAttempt(attempt + 1);
  }
  return (
    <>
      <div>
        <p className="eyebrow">Владелец</p>
        <h1>{result?.owner.name ?? "Расписание"}</h1>
        {tabs}
        <p>Московское время (МСК)</p>
        {result && (
          <button className="action" onClick={reload}>
            Обновить
          </button>
        )}
      </div>
      <section className="agenda" aria-label="Встречи">
        {result === undefined ? (
          <p role="status">Загружаем встречи…</p>
        ) : result === null ? (
          <>
            <p role="alert">Не удалось загрузить встречи</p>
            <button onClick={reload}>Повторить</button>
          </>
        ) : (
          <Meetings schedule={result} />
        )}
      </section>
    </>
  );
}

const statusLabel = { past: "Прошедшая", current: "Текущая", future: "Будущая" };

function Meetings({ schedule }: { schedule: UpcomingBookingsResponse }) {
  const [now, setNow] = useState(() => schedule.serverTime.getTime());
  useEffect(() => {
    const offset = schedule.serverTime.getTime() - Date.now();
    let timer: number;
    // All starts, exact ends and midnight lie on minute boundaries.
    function sync() {
      window.clearTimeout(timer);
      const current = Date.now() + offset;
      setNow(current);
      timer = window.setTimeout(sync, 60000 - (current % 60000));
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [schedule]);
  const timeZone = schedule.owner.timeZone;
  const today = formatCalendarDate(now, timeZone);
  const visible = schedule.bookings.filter(
    (booking) => formatCalendarDate(booking.startAt, timeZone) >= today,
  );
  if (!visible.length) return <p>У вас пока нет встреч</p>;
  const groups = new Map<string, typeof visible>();
  for (const booking of visible) {
    const label = formatDay(booking.startAt, timeZone);
    const group = groups.get(label);
    if (group) group.push(booking);
    else groups.set(label, [booking]);
  }
  return Array.from(groups, ([label, bookings]) => (
    <div key={label}>
      <h2>{label}</h2>
      {bookings.map(({ id, startAt, endAt, guestName, guestEmail, meetingType }) => {
        const state =
          now >= endAt.getTime() ? "past" : now >= startAt.getTime() ? "current" : "future";
        return (
          <article
            key={id}
            className={state}
            aria-label={`${statusLabel[state]} встреча ${meetingType.name}`}
          >
            <div className="interval">
              <strong>
                {formatTime(startAt, timeZone)}–{formatTime(endAt, timeZone)}
              </strong>
              {state === "current" && <span>Сейчас</span>}
            </div>
            <h3>{meetingType.name}</h3>
            <small>{meetingType.durationMinutes} мин</small>
            <div>{guestName}</div>
            <div>{guestEmail}</div>
          </article>
        );
      })}
    </div>
  ));
}
