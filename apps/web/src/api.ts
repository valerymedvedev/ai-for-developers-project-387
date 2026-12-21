import {
  ApiErrorFromJSON,
  BookingsApi,
  type CreateBookingRequest,
  ResponseError,
  type CreateMeetingTypeRequest,
  Configuration,
  MeetingTypesApi,
  type MeetingTypesResponse,
  type ApiError,
  type ListUpcomingBookingsRequest,
  type UpcomingBookingsResponse,
} from "./generated";

const api = new MeetingTypesApi(new Configuration({ basePath: "" }));

async function parseApiError(error: unknown): Promise<ApiError | undefined> {
  if (!(error instanceof ResponseError)) return undefined;
  return error.response
    .json()
    .then(ApiErrorFromJSON)
    .catch(() => undefined);
}

export type CatalogResult =
  | { status: "loaded"; catalog: MeetingTypesResponse }
  | { status: "failed" };

export async function listMeetingTypes(signal: AbortSignal): Promise<CatalogResult> {
  try {
    return { status: "loaded", catalog: await api.listMeetingTypes({ signal }) };
  } catch {
    return { status: "failed" };
  }
}

export async function createMeetingType(createMeetingTypeRequest: CreateMeetingTypeRequest) {
  try {
    return {
      status: "created",
      type: await api.createMeetingType({ createMeetingTypeRequest }),
    } as const;
  } catch (error) {
    if (error instanceof ResponseError && error.response.status === 409)
      return { status: "conflict" } as const;
    if (error instanceof ResponseError && error.response.status === 400) {
      const details = await parseApiError(error);
      if (details?.errors?.length) return { status: "invalid", errors: details.errors } as const;
    }
    return { status: "failed" } as const;
  }
}

const bookings = new BookingsApi(new Configuration({ basePath: "" }));

export type UpcomingBookingsResult =
  | { status: "loaded"; schedule: UpcomingBookingsResponse }
  | { status: "invalid"; phoneError: string }
  | { status: "failed" };

export async function listUpcomingBookings(
  filters: ListUpcomingBookingsRequest,
  signal: AbortSignal,
): Promise<UpcomingBookingsResult> {
  try {
    return { status: "loaded", schedule: await bookings.listUpcomingBookings(filters, { signal }) };
  } catch (error) {
    if (error instanceof ResponseError && error.response.status === 400) {
      const details = await parseApiError(error);
      if (details?.code === "VALIDATION_ERROR") {
        const phoneError = details.errors?.find(({ field }) => field === "phone");
        if (phoneError) return { status: "invalid", phoneError: phoneError.message };
      }
    }
    return { status: "failed" };
  }
}

export async function createBooking(
  createBookingRequest: CreateBookingRequest,
  idempotencyKey: string,
) {
  try {
    return {
      status: "created",
      booking: await bookings.createBooking({ createBookingRequest, idempotencyKey }),
    } as const;
  } catch (error) {
    const details = await parseApiError(error);
    return {
      status: "failed",
      details,
      statusCode: error instanceof ResponseError ? error.response.status : undefined,
    } as const;
  }
}
