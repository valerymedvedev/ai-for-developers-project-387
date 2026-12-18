import { ConflictException, Injectable, Inject } from "@nestjs/common";
import { MeetingTypesApi } from "./generated/api";
import {
  ApiError,
  CreateMeetingTypeRequest,
  MeetingTypesResponse,
  MeetingType,
} from "./generated/models";
import { withDatabase } from "./database";

export const databasePath = Symbol("databasePath");
export const owner = { name: "Александр Иванов", timeZone: "Europe/Moscow" };
export const ownerWorkingHours = { open: "09:00:00", close: "18:00:00" };

@Injectable()
export class MeetingTypesService extends MeetingTypesApi {
  constructor(@Inject(databasePath) private readonly path: string) {
    super();
  }
  createMeetingType(input: CreateMeetingTypeRequest): MeetingType {
    return withDatabase(this.path, (db) => {
      const result = db
        .prepare(
          "INSERT INTO meeting_types(id,name,description,duration_minutes,created_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
        )
        .run(input.id, input.name, input.description ?? null, input.durationMinutes, Date.now());
      if (!result.changes) {
        throw new ConflictException({
          code: "MEETING_TYPE_ID_TAKEN",
          message: "Этот идентификатор уже занят",
        } satisfies ApiError);
      }
      return input;
    });
  }

  listMeetingTypes(): MeetingTypesResponse {
    return withDatabase(this.path, (db) => {
      const rows = db
        .prepare(`SELECT id,name,description,duration_minutes AS durationMinutes
 FROM meeting_types ORDER BY created_at,rowid`)
        .all();
      const meetingTypes = rows.map(({ id, name, durationMinutes, description }): MeetingType => ({
        id: String(id),
        name: String(name),
        durationMinutes: Number(durationMinutes),
        ...(description === null ? {} : { description: String(description) }),
      }));
      return { owner, meetingTypes };
    });
  }
}
