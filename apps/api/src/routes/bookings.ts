import type { FastifyError, FastifyInstance, onRequestHookHandler } from "fastify";
import { makeRequireAdmin } from "../auth.ts";
import { cancelBooking, decideBooking } from "../bookings.ts";
import { sendError } from "../errors.ts";

const IDEMPOTENCY_KEY = /^[\x21-\x7E]{1,200}$/;
const SLOT_START_PATTERN = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$";
const SLOT_START_FIELDS =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/** Content-type failures this plugin reports as `400 invalid_body`. */
const INVALID_BODY_CODES = new Set(["FST_ERR_CTP_INVALID_MEDIA_TYPE", "FST_ERR_CTP_BODY_TOO_LARGE"]);

type BookingBody = { courtId: string; slotStartUtc: string; name: string; email: string };

type BookingRequest = {
  Headers: { "idempotency-key": string };
  Body: BookingBody;
};

type CancelRequest = { Params: { bookingId: string } };

const bookingSchema = {
  headers: {
    type: "object",
    required: ["idempotency-key"],
    properties: {
      "idempotency-key": { type: "string", minLength: 1, maxLength: 200, pattern: "^[\\x21-\\x7E]+$" },
    },
  },
  body: {
    type: "object",
    additionalProperties: false,
    required: ["courtId", "slotStartUtc", "name", "email"],
    properties: {
      courtId: { type: "string", minLength: 1, maxLength: 100 },
      slotStartUtc: { type: "string", pattern: SLOT_START_PATTERN },
      name: { type: "string", maxLength: 200, pattern: "\\S" },
      email: { type: "string", maxLength: 254, pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" },
    },
  },
} as const;

/**
 * `new Date(value)` when it is a real instant whose UTC fields, shifted by the
 * written offset, match the written calendar date and clock time (so
 * `2026-02-30T10:00:00Z` is rejected rather than rolled over); otherwise
 * `undefined`. Uses only UTC fields, never the machine's time zone.
 */
function parseBookingInstant(value: string): Date | undefined {
  const match = SLOT_START_FIELDS.exec(value);
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second, sign, offsetHour, offsetMinute] = match;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return undefined;
  let offsetMs = 0;
  if (sign !== undefined) {
    if (Number(offsetHour) > 23 || Number(offsetMinute) > 59) return undefined;
    offsetMs = (sign === "-" ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute)) * 60_000;
  }

  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return undefined;

  // The written wall time, read back through UTC getters.
  const written = new Date(instant.getTime() + offsetMs);
  const matches =
    written.getUTCFullYear() === Number(year) &&
    written.getUTCMonth() + 1 === Number(month) &&
    written.getUTCDate() === Number(day) &&
    written.getUTCHours() === Number(hour) &&
    written.getUTCMinutes() === Number(minute) &&
    written.getUTCSeconds() === Number(second);
  return matches ? instant : undefined;
}

/**
 * Accepts exactly one `Idempotency-Key` header occurrence whose value is 1–200
 * visible ASCII characters. Counted from the raw header pairs, so a repeated
 * header is caught while a single key containing a comma is kept whole.
 */
const requireIdempotencyKey: onRequestHookHandler = async (request, reply) => {
  const raw = request.raw.rawHeaders;
  const values: string[] = [];
  for (let index = 0; index + 1 < raw.length; index += 2) {
    if (raw[index].toLowerCase() === "idempotency-key") values.push(raw[index + 1]);
  }
  if (values.length !== 1 || !IDEMPOTENCY_KEY.test(values[0])) {
    return sendError(reply, 400, "missing_idempotency_key");
  }
};

/**
 * `POST /bookings/:bookingId/cancel`, in its own scope so its JSON parser
 * (empty body means no body) does not change `POST /bookings`.
 */
async function cancelRoutes(app: FastifyInstance): Promise<void> {
  const defaultJsonParser = app.getDefaultJsonParser("error", "error");
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    if (body.length === 0) {
      done(null, undefined);
      return;
    }
    // parseAs "string" always yields a string; the type is a union.
    defaultJsonParser(request, String(body), done);
  });

  app.post<CancelRequest>("/bookings/:bookingId/cancel", async (request, reply) => {
    const { bookingId } = request.params;
    if (!cancelBooking(app.db, app.now, bookingId)) return sendError(reply, 404, "booking_not_found");
    return reply.code(200).send({ bookingId, status: "cancelled" });
  });
}

/**
 * The write endpoints. Every route here requires the admin bearer token,
 * checked in `onRequest` before any parsing, validation or database work.
 * Neither the Authorization header, the token nor a booking's email is logged.
 */
export async function bookingRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", makeRequireAdmin(app.adminToken));

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (INVALID_BODY_CODES.has(error.code)) return sendError(reply, 400, "invalid_body");
    // Everything else goes to the root handler.
    throw error;
  });

  app.post<BookingRequest>(
    "/bookings",
    { schema: bookingSchema, onRequest: requireIdempotencyKey },
    async (request, reply) => {
      const { courtId, slotStartUtc, name, email } = request.body;
      const instant = parseBookingInstant(slotStartUtc);
      if (instant === undefined) return sendError(reply, 400, "invalid_body");

      const outcome = decideBooking(app.db, app.courts, app.now, {
        idempotencyKey: request.headers["idempotency-key"],
        courtId,
        instant,
        name,
        email,
      });
      return reply.code(outcome.statusCode).type("application/json").send(outcome.bodyText);
    },
  );

  app.register(cancelRoutes);
}

export default bookingRoutes;
