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
