import {
  BadRequestException,
  ConflictException,
  Injectable,
  Inject,
  NotFoundException,
} from "@nestjs/common";
import { BookingsApi } from "./generated/api";
import {
  UpcomingBookingsResponse,
  Booking,
  ApiError,
  CreateBookingRequest,
  MeetingTypeSummary,
} from "./generated/models";
import { type DatabaseSync } from "node:sqlite";
import { withDatabase } from "./database";
import { startOfToday, bookingWindow, localDate, step, minute } from "./calendar";
import { owner, databasePath } from "./meeting-types.service";

@Injectable()
export class BookingsService extends BookingsApi {
  constructor(@Inject(databasePath) private readonly path: string) {
    super();
  }

  listUpcomingBookings(meetingTypeId = "", email = "", phone = ""): UpcomingBookingsResponse {
    const phoneDigits = phone.replaceAll(/[^0-9]/g, "");
    return withDatabase(this.path, (db) => {
      const now = Date.now();
      const rows = db
        .prepare(`SELECT b.id, b.start_at, b.end_at, b.guest_name, b.guest_email, b.guest_phone,
          t.id AS type_id, t.name, t.duration_minutes
        FROM bookings b JOIN meeting_types t ON t.id = b.meeting_type_id
        WHERE b.start_at >= ? AND (? = '' OR b.meeting_type_id = ?)
          AND instr(lower(b.guest_email), lower(?)) > 0
          AND (? = '' OR instr(substr(b.guest_phone, 2), ?) > 0)
        ORDER BY b.start_at`)
        .all(startOfToday(now), meetingTypeId, meetingTypeId, email, phoneDigits, phoneDigits);
      return {
        owner,
        serverTime: new Date(now).toISOString(),
        bookings: rows.map((row) => ({
          id: Number(row.id),
          startAt: new Date(Number(row.start_at)).toISOString(),
          endAt: new Date(Number(row.end_at)).toISOString(),
          guestName: String(row.guest_name),
          guestEmail: String(row.guest_email),
          ...(typeof row.guest_phone === "string" ? { guestPhone: row.guest_phone } : {}),
          meetingType: {
            id: String(row.type_id),
            name: String(row.name),
            durationMinutes: Number(row.duration_minutes),
          },
        })),
      };
    });
  }

  createBooking(key: string, input: CreateBookingRequest): Booking {
    // RFC 3339 allows leap seconds that Unix timestamps cannot represent.
    const start = Date.parse(input.startAt);
    if (!Number.isFinite(start)) {
      throw new BadRequestException({
        code: "VALIDATION_ERROR",
        message: "Некорректное время начала",
      } satisfies ApiError);
    }
    return withDatabase(this.path, (db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const booking = confirmBooking(
          db,
          key.toLowerCase(),
          input,
          start,
          hasSubMillisecondPrecision(input.startAt),
        );
        db.exec("COMMIT");
        return booking;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    });
  }
}

function hasSubMillisecondPrecision(value: string): boolean {
  const fraction = value.match(/\.(\d+)(?=Z|[+-]\d{2}:?\d{2}$)/i)?.[1];
  return Boolean(fraction && fraction.length > 3 && /[1-9]/.test(fraction.slice(3)));
}

function confirmBooking(
  db: DatabaseSync,
  key: string,
  input: CreateBookingRequest,
  start: number,
  subMillisecondPrecision: boolean,
): Booking {
  const { meetingTypeId, guestName, guestEmail } = input;
  const guestPhone = input.guestPhone?.replaceAll(/[ ()-]/g, "") || null;
  const previous = db
    .prepare(
      "SELECT id,meeting_type_id,start_at,end_at,guest_name,guest_email,guest_phone FROM bookings WHERE idempotency_key=?",
    )
    .get(key);
  if (
    previous &&
    (previous.meeting_type_id !== meetingTypeId ||
      previous.start_at !== start ||
      subMillisecondPrecision ||
      previous.guest_name !== guestName ||
      previous.guest_email !== guestEmail ||
      previous.guest_phone !== guestPhone)
  ) {
    throw new ConflictException({
      code: "IDEMPOTENCY_KEY_REUSED",
      message: "Ключ уже использован с другими данными",
    } satisfies ApiError);
  }
  const meetingType = db
    .prepare("SELECT id,name,duration_minutes AS durationMinutes FROM meeting_types WHERE id=?")
    .get(meetingTypeId) as MeetingTypeSummary | undefined;
  if (!meetingType)
    throw new NotFoundException({
      code: "MEETING_TYPE_NOT_FOUND",
      message: "Тип встречи не найден",
    } satisfies ApiError);
  const details = {
    meetingType,
    startAt: new Date(start).toISOString(),
    guestName,
    guestEmail,
    ...(guestPhone ? { guestPhone } : {}),
  };
  if (previous)
    return {
      ...details,
      id: Number(previous.id),
      endAt: new Date(Number(previous.end_at)).toISOString(),
    };
  const now = Date.now();
  const date = localDate.format(start);
  const day = bookingWindow(now).find((day) => day.date === date);
  if (!day)
    throw new BadRequestException({
      code: "DATE_OUT_OF_RANGE",
      message: "Дата вне окна записи",
    } satisfies ApiError);
  const end = start + meetingType.durationMinutes * minute;
  if (
    subMillisecondPrecision ||
    start < day.open ||
    (start - day.open) % step !== 0 ||
    end > day.close
  )
    throw new BadRequestException({
      code: "INVALID_START_TIME",
      message: "Выберите другое время начала",
    } satisfies ApiError);
  if (
    db.prepare("SELECT 1 FROM bookings WHERE start_at < ? AND end_at > ? LIMIT 1").get(end, start)
  )
    throw new ConflictException({
      code: "SLOT_TAKEN",
      message: "Это время уже занято",
    } satisfies ApiError);
  const { lastInsertRowid } = db
    .prepare(`INSERT INTO bookings
      (meeting_type_id,start_at,end_at,guest_name,guest_email,idempotency_key,created_at,guest_phone)
      VALUES (?,?,?,?,?,?,?,?)`)
    .run(meetingTypeId, start, end, guestName, guestEmail, key, now, guestPhone);
  return { ...details, id: Number(lastInsertRowid), endAt: new Date(end).toISOString() };
}
