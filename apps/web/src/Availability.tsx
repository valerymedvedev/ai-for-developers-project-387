import type { PendingBooking } from "./pendingBooking";
import { type ReactNode, useEffect, useState } from "react";
import {
  AvailabilityApi,
  Configuration,
  type AvailabilityDay,
  type AvailabilityResponse,
} from "./generated";
import { ResponseError } from "./generated";
import {
  formatCalendarDate,
  formatFullDate,
  formatLocalFullDate,
  formatLocalMonth,
  formatTime,
} from "./time";

const api = new AvailabilityApi(new Configuration({ basePath: "" }));

function Month({
  days,
  day,
  onChoose,
}: {
  days: AvailabilityDay[];
  day: AvailabilityDay;
  onChoose: (date: number) => void;
}) {
  const [shown, setShown] = useState(day.date);
  const month = shown.getMonth(),
    year = shown.getFullYear();
  const first = days[0].date,
    last = days[days.length - 1].date;
  const count = new Date(year, month + 1, 0).getDate();
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  return (
    <section className="month">
      <div className="month-switch">
        <button
          aria-label="Предыдущий месяц"
          disabled={first.getMonth() === month}
          onClick={() => setShown(first)}
        >
          ‹
        </button>
        <h2>{formatLocalMonth(shown)}</h2>
        <button
          aria-label="Следующий месяц"
          disabled={last.getMonth() === month}
          onClick={() => setShown(last)}
        >
          ›
        </button>
      </div>
      <div className="month-grid">
        {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((label) => (
          <span key={label}>{label}</span>
        ))}
        {Array.from({ length: count }, (_, i) => {
          const date = new Date(year, month, i + 1);
          const item = days.find((d) => +d.date === +date);
          return (
            <button
              key={i}
              disabled={!item}
              style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
              aria-pressed={item === day}
              aria-label={
                formatLocalFullDate(date) +
                (item ? ", свободных стартов " + item.availableCount : "")
              }
              onClick={() => onChoose(+date)}
            >
              {i + 1}
              {item && <small>{item.availableCount}</small>}
            </button>
          );
        })}
      </div>
      <p>Под датой — число свободных стартов.</p>
    </section>
  );
}

export function Availability({
  id,
  restored,
  children,
  missingType,
  timeZone,
}: {
  id: string;
  restored?: PendingBooking;
  missingType: () => void;
  timeZone: string;
  children: (
    start: number,
    back: (notice?: string, resetDate?: boolean) => void,
    timeZone: string,
  ) => ReactNode;
}) {
  const [recovery, setRecovery] = useState(restored);
  const [confirming, setConfirming] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [selection, setSelection] = useState<{ date?: number; start?: number; notice?: string }>(
    {},
  );
  const [response, setResponse] = useState<AvailabilityResponse>();
  useEffect(() => {
    if (recovery?.meetingTypeId === id) return;
    const recoveredStart = recovery?.start;
    const recoveredDate = recoveredStart
      ? +new Date(formatCalendarDate(recoveredStart, timeZone) + "T00:00:00")
      : undefined;
    if (recoveredStart)
      setSelection((previous) => ({
        ...previous,
        date: previous.date ?? recoveredDate,
        start: previous.start ?? recoveredStart,
      }));
    setRecovery(undefined);
    const controller = new AbortController();
    setConfirming(false);
    setFailed(false);
    setResponse(undefined);
    api.getMeetingTypeAvailability({ id }, { signal: controller.signal }).then(
      (data) => {
        if (controller.signal.aborted) return;
        setSelection((previous) => {
          const date = previous.date ?? recoveredDate;
          const requestedStart = previous.start ?? recoveredStart;
          const day =
            data.days.find((d) => +d.date === date) ??
            data.days.find((d) => d.availableCount > 0) ??
            data.days[0];
          const start = day.slots.find(
            (s) => +s.startAt === requestedStart && s.status === "AVAILABLE",
          )?.startAt;
          if (start) return { date: +day.date, start: +start };
          return {
            date: +day.date,
            notice: requestedStart
              ? "Выбранное время больше недоступно. Выберите другое."
              : previous.notice,
          };
        });
        setResponse(data);
      },
      (error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ResponseError && error.response.status === 404) missingType();
        else setFailed(true);
      },
    );
    return () => controller.abort();
  }, [id, attempt, recovery, timeZone, missingType]);
  function retry() {
    setAttempt((n) => n + 1);
  }
  if (recovery?.meetingTypeId === id)
    return children(
      recovery.start,
      (notice, resetDate) => {
        const date = formatCalendarDate(recovery.start, timeZone);
        setSelection({ date: resetDate ? undefined : +new Date(date + "T00:00:00"), notice });
        setRecovery(undefined);
      },
      timeZone,
    );
  if (failed)
    return (
      <div>
        <p role="alert">Не удалось загрузить расписание</p>
        <button className="action" onClick={retry}>
          Повторить
        </button>
      </div>
    );
  if (!response || response.meetingTypeId !== id) return <p role="status">Загружаем расписание…</p>;
  const { date, start, notice } = selection;
  const day = response.days.find((d) => +d.date === date)!;
  if (confirming && start)
    return children(
      start,
      (message, resetDate) => {
        setConfirming(false);
        if (message) {
          setSelection({ date: resetDate ? undefined : date, notice: message });
          setResponse(undefined);
          retry();
        }
      },
      response.timeZone,
    );
  function chooseDate(date: number) {
    if (date !== selection.date) setSelection({ date });
    retry();
  }
  return (
    <>
      <Month days={response.days} day={day} onChoose={chooseDate} />
      <section className="schedule">
        <h2>{formatLocalFullDate(day.date)}</h2>
        <p>Московское время</p>
        {notice && <p role="status">{notice}</p>}
        {start && (
          <p role="status">
            Вы выбрали {formatTime(start, response.timeZone)}–
            {formatTime(start + response.durationMinutes * 60000, response.timeZone)}. Время пока
            свободно для других гостей.
          </p>
        )}
        {!day.availableCount && (
          <p role="status">
            {response.days.some((d) => d.availableCount > 0)
              ? "Нет свободного времени. Выберите другую дату."
              : "На ближайшие 14 дней нет свободного времени. Выберите другой тип встречи."}
          </p>
        )}
        <div className="slot-grid">
          {day.slots.map((slot) => {
            const time = +slot.startAt;
            if (slot.status === "BUSY") {
              const block = day.busyIntervals.find((b) => +b.startAt === time);
              return (
                block && (
                  <span key={time} className="busy">
                    <span className="busy-label">Занято</span>{" "}
                    <span>
                      {formatTime(time, response.timeZone)}–
                      {formatTime(block.endAt, response.timeZone)}
                    </span>
                  </span>
                )
              );
            }
            if (slot.status === "INSUFFICIENT_TIME") {
              const finalSlot = day.slots[day.slots.length - 1];
              const endOfDay = finalSlot
                ? formatTime(
                    +finalSlot.startAt + response.slotStepMinutes * 60000,
                    response.timeZone,
                  )
                : "";
              const reason =
                slot.reason === "NEXT_BOOKING" ? "до следующей записи" : `до ${endOfDay}`;
              return (
                <button key={time} disabled>
                  {formatTime(time, response.timeZone)}
                  <small>Не хватает времени {reason}</small>
                </button>
              );
            }
            return (
              <button
                key={time}
                aria-pressed={time === start}
                onClick={() => setSelection({ date, start: time })}
              >
                {formatTime(time, response.timeZone)}
              </button>
            );
          })}
        </div>
        <button className="action" disabled={!start} onClick={() => setConfirming(true)}>
          Продолжить
        </button>
      </section>
    </>
  );
}
