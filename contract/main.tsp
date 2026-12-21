import "@typespec/http";

using TypeSpec.Http;

@service(#{ title: "Call Calendar" })
namespace CallCalendar;

model Health {
  status: "ok";
}

@tag("Health")
@get
@route("/api/health")
op health(): Health;

model Owner {
  name: string;
  timeZone: string;
}

model MeetingType {
  @minLength(1) @maxLength(64) @pattern("^[a-z0-9]+(-[a-z0-9]+)*$")
  id: string;
  @minLength(1) @maxLength(100)
  name: string;
  @maxLength(1000)
  description?: string;
  @minValue(15) @maxValue(120)
  durationMinutes: int32;
}

model MeetingTypesResponse {
  owner: Owner;
  meetingTypes: MeetingType[];
}

enum ErrorCode {
  VALIDATION_ERROR,
  DATE_OUT_OF_RANGE,
  INVALID_START_TIME,
  SLOT_TAKEN,
  IDEMPOTENCY_KEY_REUSED,
  MEETING_TYPE_ID_TAKEN,
  MEETING_TYPE_NOT_FOUND,
  INTERNAL_ERROR,
  SERVICE_UNAVAILABLE,
}

model FieldError {
  field: string;
  message: string;
}

model ApiError {
  code: ErrorCode;
  message: string;
  errors?: FieldError[];
}

@error
model Failure<Status extends int32> {
  @statusCode status: Status;
  @body error: ApiError;
}

@tag("MeetingTypes")
@get
@route("/api/meeting-types")
op listMeetingTypes(): MeetingTypesResponse | Failure<400> | Failure<500> | Failure<503>;

model CreateMeetingTypeRequest {
  ...MeetingType;
}

@tag("MeetingTypes")
@post
@route("/api/meeting-types")
op createMeetingType(@body input: CreateMeetingTypeRequest): {
  @statusCode status: 201;
  @body result: MeetingType;
} | Failure<400> | Failure<409> | Failure<500> | Failure<503>;

enum SlotStatus {
  AVAILABLE,
  BUSY,
  INSUFFICIENT_TIME,
}

enum InsufficientTimeReason {
  NEXT_BOOKING,
  END_OF_DAY,
}

model Slot {
  startAt: utcDateTime;
  status: SlotStatus;
  /** Present only for INSUFFICIENT_TIME. */
  reason?: InsufficientTimeReason;
}

model BusyInterval {
  startAt: utcDateTime;
  endAt: utcDateTime;
}

model AvailabilityDay {
  date: plainDate;
  @minValue(0) @maxValue(36)
  availableCount: int32;
  @minItems(36) @maxItems(36)
  slots: Slot[];
  busyIntervals: BusyInterval[];
}

model AvailabilityResponse {
  meetingTypeId: string;
  timeZone: string;
  @minValue(15) @maxValue(120)
  durationMinutes: int32;
  slotStepMinutes: 15;
  @minItems(14) @maxItems(14)
  days: AvailabilityDay[];
}

@tag("Availability")
@get
@route("/api/meeting-types/{id}/availability")
op getMeetingTypeAvailability(@path id: string): AvailabilityResponse | Failure<400> | Failure<404> | Failure<500> | Failure<503>;

model Guest {
  @minLength(1) @maxLength(100)
  @pattern("^[^\\x00]+$")
  guestName: string;
  @minLength(1) @maxLength(254) @format("email")
  guestEmail: string;
}

model CreateBookingRequest {
  @minLength(1) @maxLength(64) @pattern("^[a-z0-9]+(-[a-z0-9]+)*$")
  meetingTypeId: string;
  startAt: utcDateTime;
  ...Guest;
  /** Optional international guest phone. An empty string means no phone. */
  @pattern("^(?:\\+[ ()-]*[1-9](?:[ ()-]*[0-9]){6,14}[ ()-]*)?$")
  guestPhone?: string;
}

model MeetingTypeSummary {
  ...OmitProperties<MeetingType, "description">;
}

model Booking {
  id: int64;
  meetingType: MeetingTypeSummary;
  startAt: utcDateTime;
  endAt: utcDateTime;
  ...Guest;
  /** Normalized international guest phone, present only when provided. */
  @pattern("^\\+[1-9][0-9]{6,14}$")
  guestPhone?: string;
}

@tag("Bookings")
@post
@route("/api/bookings")
op createBooking(
  @header("Idempotency-Key")
  @pattern("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
  idempotencyKey: string,
  @body input: CreateBookingRequest,
): {
  @statusCode status: 201;
  @body result: Booking;
} | Failure<400> | Failure<404> | Failure<409> | Failure<500> | Failure<503>;

model UpcomingBookingsResponse {
  owner: Owner;
  serverTime: utcDateTime;
  bookings: Booking[];
}

/** Bookings since Moscow midnight, ordered by start time. Public demo includes guest contacts. */
@tag("Bookings")
@get
@route("/api/bookings/upcoming")
op listUpcomingBookings(
  /** Exact meeting type identifier. Omit or leave empty to include all types. */
  @query(#{explode: true}) meetingTypeId?: string,
  /** Case-insensitive literal substring of the guest email. Omit or leave empty to include all emails. */
  @query(#{explode: true}) email?: string,
  /** Substring of the guest phone's digits. Omit or leave empty to include bookings without a phone. */
  @pattern("^(?:\\+?[0-9 ()-]*[0-9][0-9 ()-]*)?$")
  @query(#{explode: true}) phone?: string,
): UpcomingBookingsResponse | Failure<400> | Failure<500> | Failure<503>;
