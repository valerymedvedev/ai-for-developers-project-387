import { Injectable, Inject, NotFoundException } from "@nestjs/common";
import { AvailabilityApi } from "./generated/api";
import { AvailabilityResponse, ApiError } from "./generated/models";
import { withDatabase } from "./database";
import { bookingWindow, availabilityDay } from "./calendar";
import { databasePath, owner } from "./meeting-types.service";
@Injectable()
export class AvailabilityService extends AvailabilityApi {
  constructor(@Inject(databasePath) private readonly path: string) {
    super();
  }
  getMeetingTypeAvailability(id: string): AvailabilityResponse {
    return withDatabase(this.path, (db) => {
      const type = db.prepare("SELECT duration_minutes FROM meeting_types WHERE id=?").get(id);
      if (!type)
        throw new NotFoundException({
          code: "MEETING_TYPE_NOT_FOUND",
          message: "Тип встречи не найден",
        } satisfies ApiError);
      const days = bookingWindow(Date.now());
      const bookings = db
        .prepare(
          "SELECT start_at,end_at FROM bookings WHERE start_at >= ? AND start_at < ? ORDER BY start_at",
        )
        .all(days[0].open, days[days.length - 1].close)
        .map((row) => ({ start: Number(row.start_at), end: Number(row.end_at) }));
      const durationMinutes = Number(type.duration_minutes);
      return {
        meetingTypeId: id,
        timeZone: owner.timeZone,
        durationMinutes,
        slotStepMinutes: 15,
        days: days.map((day) => availabilityDay(day, durationMinutes, bookings)),
      };
    });
  }
}
