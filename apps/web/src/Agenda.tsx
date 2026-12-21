import { type ReactNode, useEffect, useState } from "react";
import { type ListUpcomingBookingsRequest, type UpcomingBookingsResponse } from "./generated";
import { listUpcomingBookings, type UpcomingBookingsResult } from "./api";
import { formatCalendarDate, formatDay, formatTime } from "./time";
import { useMeetingTypes } from "./useMeetingTypes";

export function Agenda({ tabs }: { tabs: ReactNode }) {
  const { result: catalog, reload: reloadCatalog } = useMeetingTypes();
  const [filters, setFilters] = useState<ListUpcomingBookingsRequest>({});
  const [result, setResult] = useState<UpcomingBookingsResult>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void listUpcomingBookings(filters, signal).then((response) => {
      if (!signal.aborted) setResult(response);
    });
    return () => controller.abort();
  }, [filters]);
  function load(filters: ListUpcomingBookingsRequest) {
    setResult(undefined);
    setFilters({ ...filters });
  }
  const schedule = result?.status === "loaded" ? result.schedule : undefined;
  const phoneError = result?.status === "invalid" ? result.phoneError : undefined;
  return (
    <>
      <div>
        <p className="eyebrow">Владелец</p>
        <h1>{schedule?.owner.name ?? "Расписание"}</h1>
        {tabs}
        <p>Московское время (МСК)</p>
        <form
          aria-label="Фильтры встреч"
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            load({
              meetingTypeId: String(values.get("meetingTypeId") ?? "") || undefined,
              email: String(values.get("email") ?? "") || undefined,
              phone: String(values.get("phone") ?? "") || undefined,
            });
          }}
          onReset={() => load({})}
        >
          <label htmlFor="agenda-meeting-type">Тип встречи</label>
          <select
            id="agenda-meeting-type"
            name="meetingTypeId"
            defaultValue=""
            disabled={catalog?.status !== "loaded"}
          >
            <option value="">{catalog ? "Все типы встреч" : "Загружаем типы встреч…"}</option>
            {catalog?.status === "loaded" &&
              catalog.catalog.meetingTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name} ({type.id})
                </option>
              ))}
          </select>
          {catalog?.status === "failed" && (
            <>
              <p role="alert">Не удалось загрузить типы встреч</p>
              <button type="button" onClick={reloadCatalog}>
                Повторить загрузку типов
              </button>
            </>
          )}
          <label htmlFor="agenda-email">Фрагмент email</label>
          <input id="agenda-email" name="email" />
          <label htmlFor="agenda-phone">Фрагмент телефона</label>
          <input
            id="agenda-phone"
            name="phone"
            type="tel"
            aria-invalid={Boolean(phoneError)}
            aria-describedby={phoneError ? "agenda-phone-error" : undefined}
          />
          {phoneError && (
            <p id="agenda-phone-error" role="alert">
              {phoneError}
            </p>
          )}
          <div className="form-actions">
            <button className="action" type="submit">
              Применить
            </button>
            <button type="reset">Сбросить</button>
          </div>
        </form>
        {schedule && (
          <button className="action" onClick={() => load(filters)}>
            Обновить
          </button>
        )}
      </div>
      <section className="agenda" aria-label="Встречи">
        {result === undefined ? (
          <p role="status">Загружаем встречи…</p>
        ) : result.status === "failed" ? (
          <>
            <p role="alert">Не удалось загрузить встречи</p>
            <button onClick={() => load(filters)}>Повторить</button>
          </>
        ) : result.status === "loaded" ? (
          <Meetings
            schedule={result.schedule}
            filtered={Boolean(filters.meetingTypeId || filters.email || filters.phone)}
          />
        ) : null}
      </section>
    </>
  );
}

const statusLabel = { past: "Прошедшая", current: "Текущая", future: "Будущая" };

function Meetings({
  schedule,
  filtered,
}: {
  schedule: UpcomingBookingsResponse;
  filtered: boolean;
}) {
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
  if (!visible.length)
    return filtered ? (
      <p role="status">Встречи по заданным фильтрам не найдены</p>
    ) : (
      <p>У вас пока нет встреч</p>
    );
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
      {bookings.map(({ id, startAt, endAt, guestName, guestEmail, guestPhone, meetingType }) => {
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
            {guestPhone && (
              <div>
                <a href={`tel:${guestPhone}`}>{guestPhone}</a>
              </div>
            )}
          </article>
        );
      })}
    </div>
  ));
}
