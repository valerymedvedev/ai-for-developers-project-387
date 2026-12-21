import type { PendingBooking } from "./pendingBooking";
import { useState, type FormEvent } from "react";
import { formatFullDate, formatTime } from "./time";
import { createBooking } from "./api";
import type { Booking, MeetingType } from "./generated";

const contactFields = {
  guestName: { label: "Имя", type: "text", required: true },
  guestEmail: { label: "Email", type: "email", required: true },
  guestPhone: { label: "Телефон (необязательно)", type: "tel", required: false },
};
type ContactField = keyof typeof contactFields;
type Contacts = Record<ContactField, string>;
function isFinalBookingError(statusCode: number | undefined, code: string | undefined) {
  if (statusCode === 400)
    return ["VALIDATION_ERROR", "DATE_OUT_OF_RANGE", "INVALID_START_TIME"].includes(code ?? "");
  if (statusCode === 404) return code === "MEETING_TYPE_NOT_FOUND";
  if (statusCode === 409) return ["SLOT_TAKEN", "IDEMPOTENCY_KEY_REUSED"].includes(code ?? "");
  return false;
}
const emailPattern =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const phonePattern = /^\+[ ()-]*[1-9](?:[ ()-]*[0-9]){6,14}[ ()-]*$/;

function normalizePhone(value = "") {
  return value.replaceAll(/[ ()-]/g, "");
}

export function MeetingDetails({
  type,
  start,
  end,
  timeZone,
}: {
  type: MeetingType;
  start: number;
  end: number;
  timeZone: string;
}) {
  return (
    <>
      <h2>
        {type.name} · {type.durationMinutes} мин
      </h2>
      <p>
        {formatFullDate(start, timeZone)} · {formatTime(start, timeZone)}–
        {formatTime(end, timeZone)} по Москве
      </p>
    </>
  );
}
function focusForm(node: HTMLElement | null) {
  node?.focus();
}
export function GuestForm({
  retry,
  remember,
  missingType,
  pending,
  setPending,
  onSuccess,
  type,
  start,
  timeZone,
  back,
  contacts,
  onChange,
}: {
  retry?: PendingBooking;
  remember: (operation?: PendingBooking) => void;
  missingType: () => void;
  pending: boolean;
  setPending: (pending: boolean) => void;
  onSuccess: (booking: Booking) => void;
  type: MeetingType;
  start: number;
  timeZone: string;
  back: (notice?: string, resetDate?: boolean) => void;
  contacts: Contacts;
  onChange: (contacts: Contacts) => void;
}) {
  const [message, setMessage] = useState("");
  const same =
    retry &&
    retry.meetingTypeId === type.id &&
    retry.start === start &&
    retry.guestEmail === contacts.guestEmail.trim() &&
    retry.guestName === contacts.guestName.trim() &&
    normalizePhone(retry.guestPhone) === normalizePhone(contacts.guestPhone);
  const [errors, setErrors] = useState<Partial<Contacts>>({});
  async function submit(event: FormEvent) {
    event.preventDefault();
    const guestName = contacts.guestName.trim();
    const guestEmail = contacts.guestEmail.trim();
    const guestPhone = contacts.guestPhone || undefined;
    const invalid: Partial<Contacts> = {};
    if (!guestName) invalid.guestName = "Введите имя";
    else if ([...guestName].length > 100)
      invalid.guestName = "Имя должно содержать не более 100 символов";
    if ([...guestEmail].length > 254)
      invalid.guestEmail = "Email должен содержать не более 254 символов";
    else if (!emailPattern.test(guestEmail)) invalid.guestEmail = "Введите корректный email";
    if (guestPhone && !phonePattern.test(guestPhone))
      invalid.guestPhone =
        "Введите международный номер с + и 7–15 цифрами, начиная с ненулевой цифры";
    setErrors(invalid);
    if (pending || Object.keys(invalid).length) return;
    setPending(true);
    setMessage("");
    const operation = same
      ? retry
      : {
          key: crypto.randomUUID(),
          meetingTypeId: type.id,
          start,
          guestName,
          guestEmail,
          guestPhone,
        };
    remember(operation);
    const result = await createBooking(
      {
        meetingTypeId: operation.meetingTypeId,
        startAt: new Date(operation.start),
        guestName: operation.guestName,
        guestEmail: operation.guestEmail,
        guestPhone: operation.guestPhone,
      },
      operation.key,
    );
    setPending(false);
    if (result.status === "created") {
      remember();
      return onSuccess(result.booking);
    }
    if (
      result.status === "failed" &&
      !isFinalBookingError(result.statusCode, result.details?.code)
    ) {
      setMessage(
        result.details?.code === "SERVICE_UNAVAILABLE"
          ? "Сервис временно недоступен"
          : "Не удалось получить подтверждение записи",
      );
      return;
    }
    remember();
    if (result.details?.code === "VALIDATION_ERROR") {
      const fields: Partial<Contacts> = {};
      for (const { field, message } of result.details.errors ?? []) {
        if (Object.hasOwn(contactFields, field)) fields[field as ContactField] = message;
      }
      if (Object.keys(fields).length) return setErrors(fields);
      return setMessage(result.details.message);
    }
    if (result.details?.code === "MEETING_TYPE_NOT_FOUND") return missingType();
    if (result.details?.code === "DATE_OUT_OF_RANGE")
      return back("Дата вышла за пределы окна записи. Выберите новое время.", true);
    if (result.details?.code === "INVALID_START_TIME")
      return back("Недопустимое время начала. Выберите другое.", false);
    if (result.details?.code === "SLOT_TAKEN")
      return back("Это время уже занято. Выберите другое.");
    if (result.details?.code === "IDEMPOTENCY_KEY_REUSED")
      return setMessage("С этим ключом уже есть другая запись. Начните новое подтверждение.");
  }
  return (
    <section className="guest" ref={focusForm} tabIndex={-1} aria-label="Подтверждение записи">
      <MeetingDetails
        type={type}
        start={start}
        end={start + type.durationMinutes * 60000}
        timeZone={timeZone}
      />
      <p className="warning">
        Демо публичное: контакты доступны всем посетителям. Используйте только вымышленные данные.
      </p>
      <form noValidate onSubmit={submit}>
        {(Object.keys(contactFields) as ContactField[]).map((field) => (
          <div key={field}>
            <label htmlFor={field}>{contactFields[field].label}</label>
            <input
              disabled={pending}
              id={field}
              aria-invalid={!!errors[field]}
              aria-describedby={errors[field] ? field + "Error" : undefined}
              type={contactFields[field].type}
              required={contactFields[field].required}
              value={contacts[field]}
              onChange={(e) => onChange({ ...contacts, [field]: e.target.value })}
            />
            {errors[field] && (
              <p id={field + "Error"} role="alert">
                {errors[field]}
              </p>
            )}
          </div>
        ))}
        {!pending && retry && !same ? (
          <p role="alert">
            Предыдущая запись могла сохраниться. С изменёнными данными вы создадите новую запись.
          </p>
        ) : message ? (
          <p role="alert">{message}</p>
        ) : (
          !pending && same && <p role="alert">Не удалось получить подтверждение записи</p>
        )}
        <div className="actions">
          <button disabled={pending} className="action">
            {pending ? "Подтверждаем…" : same ? "Повторить" : "Подтвердить"}
          </button>
          <button disabled={pending} type="button" onClick={() => back()}>
            Изменить время
          </button>
        </div>
      </form>
    </section>
  );
}
