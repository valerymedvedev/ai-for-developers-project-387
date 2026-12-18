import { Agenda } from "./Agenda";
import { type ReactNode, useState } from "react";
import type { CreateMeetingTypeRequest, MeetingType } from "./generated";
import { createMeetingType } from "./api";
import { useMeetingTypes } from "./useMeetingTypes";
import "./owner.css";

export function OwnerPage() {
  const [types, setTypes] = useState(false);
  const tabs = (
    <div className="owner-tabs" role="group" aria-label="Раздел владельца">
      <button aria-pressed={!types} onClick={() => setTypes(false)}>
        Встречи
      </button>
      <button aria-pressed={types} onClick={() => setTypes(true)}>
        Типы встреч
      </button>
    </div>
  );
  return <main className="owner">{types ? <Types tabs={tabs} /> : <Agenda tabs={tabs} />}</main>;
}

function Types({ tabs }: { tabs: ReactNode }) {
  const { result, setResult, reload } = useMeetingTypes();
  const [created, setCreated] = useState(false);
  const [editing, setEditing] = useState(false);
  if (!result)
    return (
      <>
        {tabs}
        <p role="status">Загружаем типы встреч…</p>
      </>
    );
  if (result.status === "failed")
    return (
      <>
        {tabs}
        <div>
          <p role="alert">Не удалось загрузить типы встреч</p>
          <button className="action" onClick={reload}>
            Повторить
          </button>
        </div>
      </>
    );
  const { owner, meetingTypes } = result.catalog;
  return (
    <>
      <div>
        <p className="eyebrow">Владелец</p>
        <h1>{owner.name}</h1>
        {tabs}
        {created && <p role="status">Тип встречи создан</p>}
        {editing ? (
          <TypeForm
            onCreated={(type) => {
              setResult({
                status: "loaded",
                catalog: { owner, meetingTypes: [...meetingTypes, type] },
              });
              setEditing(false);
              setCreated(true);
            }}
            cancel={() => setEditing(false)}
          />
        ) : (
          <button
            className="action"
            onClick={() => {
              setCreated(false);
              setEditing(true);
            }}
          >
            Создать тип встречи
          </button>
        )}
      </div>
      <section aria-label="Типы встреч">
        {!meetingTypes.length ? (
          <p>Пока нет типов встреч</p>
        ) : (
          <ol>
            {meetingTypes.map((type) => (
              <li key={type.id}>
                <div>
                  <h2>{type.name}</h2>
                  <strong>{type.durationMinutes} мин</strong> · <code>{type.id}</code>
                  {type.description && <p>{type.description}</p>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

type Errors = Record<string, string>;

function validate({ id, name, description, durationMinutes }: CreateMeetingTypeRequest) {
  const errors: Errors = {};
  if (id.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id))
    errors.id =
      "Используйте строчные латинские буквы, цифры и одиночные дефисы между ними (1–64 символа)";
  if (!name || [...name].length > 100) errors.name = "Введите от 1 до 100 символов";
  if (description && [...description].length > 1000)
    errors.description = "Введите до 1000 символов";
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 120)
    errors.durationMinutes = "Укажите целое число от 15 до 120";
  return errors;
}

function TypeForm({
  cancel,
  onCreated,
}: {
  cancel: () => void;
  onCreated: (type: MeetingType) => void;
}) {
  const [id, setId] = useState<string>(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  function field(name: string) {
    return {
      id: name,
      name,
      "aria-invalid": Boolean(errors[name]),
      "aria-describedby": errors[name] ? name + "-error" : undefined,
    };
  }
  function error(name: string) {
    return (
      errors[name] && (
        <p id={name + "-error"} role="alert">
          {errors[name]}
        </p>
      )
    );
  }

  return (
    <form
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        const description = String(data.get("description")).trim();
        const input = {
          id: String(data.get("id")).trim(),
          name: String(data.get("name")).trim(),
          durationMinutes: Number(data.get("durationMinutes")),
          ...(description ? { description } : {}),
        };
        const invalid = validate(input);
        setConflict(false);
        setErrors(invalid);
        if (Object.keys(invalid).length) return;
        setPending(true);
        const result = await createMeetingType(input);
        setPending(false);
        if (result.status === "created") onCreated(result.type);
        else if (result.status === "conflict") {
          setConflict(true);
          setErrors({ id: "Этот идентификатор уже занят" });
        } else if (result.status === "invalid") {
          setErrors(
            Object.fromEntries(result.errors.map(({ field, message }) => [field, message])),
          );
        } else setErrors({ form: "Не удалось создать тип встречи. Попробуйте ещё раз." });
      }}
    >
      <fieldset disabled={pending}>
        <label htmlFor="id">Идентификатор</label>
        <input
          {...field("id")}
          value={id}
          onChange={(event) => {
            setId(event.target.value);
            setConflict(false);
            setErrors({ ...errors, id: "" });
          }}
        />
        {error("id")}
        {conflict && (
          <button
            type="button"
            onClick={() => {
              setId(crypto.randomUUID());
              setConflict(false);
              setErrors({});
            }}
          >
            Сгенерировать новый id
          </button>
        )}
        <label htmlFor="name">Название</label>
        <input {...field("name")} />
        {error("name")}
        <label htmlFor="description">Описание</label>
        <textarea {...field("description")} placeholder="Необязательно" />
        {error("description")}
        <label htmlFor="durationMinutes">Длительность, мин</label>
        <input type="number" {...field("durationMinutes")} min={15} max={120} defaultValue="30" />
        {error("durationMinutes")}
        {error("form")}
        <div className="form-actions">
          <button className="action" type="submit">
            Создать
          </button>
          <button type="button" onClick={cancel}>
            Отмена
          </button>
        </div>
      </fieldset>
    </form>
  );
}
