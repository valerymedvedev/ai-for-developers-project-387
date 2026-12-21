import { restoreBooking, saveBooking, type PendingBooking } from "./pendingBooking";
import "./planner.css";
import type { Booking } from "./generated";
import { GuestForm, MeetingDetails } from "./GuestForm";
import { Availability } from "./Availability";
import { useCallback, useState } from "react";
import { OwnerPage } from "./OwnerPage";
import { useMeetingTypes } from "./useMeetingTypes";

export function App() {
  return (
    <>
      <header>
        <nav>
          <a className="brand" href="/">
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="2" y="4" width="20" height="18" rx="4" />
              <path d="M7 2v5M17 2v5M2 10h20m-14 6 3 3 5-6" />
            </svg>
            Calendar
          </a>
          <a href="/owner">Владельцу</a>
          <a href="/booking">Записаться</a>
        </nav>
      </header>
      {window.location.pathname === "/owner" ? (
        <OwnerPage />
      ) : window.location.pathname === "/booking" ? (
        <BookingPage />
      ) : (
        <HomePage />
      )}
    </>
  );
}

function HomePage() {
  return (
    <main>
      <div>
        <p className="eyebrow">Быстрая запись на звонок</p>
        <h1>Calendar</h1>
        <p>
          Выберите тип встречи, удобную дату и свободное время. Запишитесь на звонок за несколько
          простых шагов.
        </p>
        <a className="action" href="/booking">
          Записаться <span aria-hidden="true">→</span>
        </a>
      </div>
      <section>
        <h2>Как это работает</h2>
        <ol>
          <li>Выберите тип встречи.</li>
          <li>Найдите удобную дату и свободное время.</li>
          <li>Укажите контактные данные и подтвердите запись.</li>
        </ol>
      </section>
    </main>
  );
}

function BookingPage() {
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const [booking, setBooking] = useState<Booking>();
  const [retry, setRetry] = useState(restoreBooking);
  function remember(operation?: PendingBooking) {
    saveBooking(operation);
    setRetry(operation);
  }
  const [contacts, setContacts] = useState({
    guestName: retry?.guestName ?? "",
    guestEmail: retry?.guestEmail ?? "",
    guestPhone: retry?.guestPhone ?? "",
  });
  const [typeId, setTypeId] = useState<string | undefined>(retry?.meetingTypeId);
  const { result, reload: refreshCatalog } = useMeetingTypes();
  const catalog = result?.status === "loaded" ? result.catalog : undefined;
  const type = catalog?.meetingTypes.find((t) => t.id === typeId);
  const missingType = useCallback(() => {
    setMissing(true);
    setTypeId(undefined);
    refreshCatalog();
  }, [refreshCatalog]);
  if (booking && catalog)
    return (
      <main className="booking confirmation">
        <div>
          <h1
            tabIndex={-1}
            ref={(node) => {
              node?.focus();
            }}
          >
            Вы записаны на встречу
          </h1>
          <p>{catalog.owner.name}</p>
          <a className="back" href="/">
            На главную
          </a>
        </div>
        <section>
          <MeetingDetails
            type={booking.meetingType}
            start={+booking.startAt}
            end={+booking.endAt}
            timeZone={catalog.owner.timeZone}
          />
          <p>{booking.guestName}</p>
          <p>{booking.guestEmail}</p>
          <button
            className="action"
            onClick={() => {
              setBooking(undefined);
              setContacts({ guestName: "", guestEmail: "", guestPhone: "" });
              setTypeId(undefined);
            }}
          >
            Записаться ещё
          </button>
        </section>
      </main>
    );
  return (
    <main className={typeId ? "booking planner active" : "booking planner"}>
      <div>
        <h1>Запись на звонок</h1>
        {catalog && <p>{catalog.owner.name}</p>}
        <a className="back" href="/">
          <span aria-hidden="true">←</span> Вернуться на главную
        </a>
      </div>
      <section aria-label="Типы встреч">
        {missing && <p role="alert">Тип встречи недоступен. Выберите другой тип.</p>}
        {result?.status === "failed" ? (
          <>
            <p role="alert">Не удалось загрузить типы встреч</p>
            <button className="action" onClick={refreshCatalog}>
              Повторить
            </button>
          </>
        ) : !catalog ? (
          <p role="status">Загружаем типы встреч…</p>
        ) : catalog.meetingTypes.length === 0 ? (
          <p>Пока нет доступных типов встреч</p>
        ) : (
          <>
            <h2>Тип встречи</h2>
            <ol>
              {catalog.meetingTypes.map((type) => (
                <li key={type.id}>
                  <button
                    className="meeting-choice"
                    disabled={pending}
                    aria-pressed={typeId === type.id}
                    onClick={() => {
                      setMissing(false);
                      setTypeId(type.id);
                    }}
                  >
                    <strong>{type.name}</strong>
                    <span>{type.durationMinutes} мин</span>
                    {type.description && <span>{type.description}</span>}
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
      {type && (
        <Availability
          id={type.id}
          restored={retry}
          missingType={missingType}
          timeZone={catalog?.owner.timeZone ?? "Europe/Moscow"}
        >
          {(start, back, timeZone) => (
            <GuestForm
              retry={retry}
              remember={remember}
              missingType={missingType}
              pending={pending}
              setPending={setPending}
              onSuccess={setBooking}
              type={type}
              timeZone={timeZone}
              start={start}
              back={back}
              contacts={contacts}
              onChange={setContacts}
            />
          )}
        </Availability>
      )}
    </main>
  );
}
