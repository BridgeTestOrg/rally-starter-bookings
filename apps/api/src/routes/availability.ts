import { isClosedOn, isPast, parseLocalDate, slotsForDate } from "@rally/domain";
import type { FastifyInstance } from "fastify";
import { activeSlotStarts } from "../bookings-store.ts";
import { toUtcText } from "../db.ts";
import { sendError } from "../errors.ts";

type AvailabilityRequest = {
  Params: { courtId: string };
  // Untrusted: a repeated `date` arrives as an array and is rejected.
  Querystring: { date?: unknown };
};

/**
 * `GET /courts/:courtId/availability?date=YYYY-MM-DD` (public): the court's
 * slots on its local date, each marked unavailable when it has an active
 * booking or starts before the current time. The court is looked up before
 * the date is checked, so the date is validated here rather than by a
 * querystring schema.
 */
export async function availabilityRoutes(app: FastifyInstance): Promise<void> {
  app.get<AvailabilityRequest>("/courts/:courtId/availability", async (request, reply) => {
    // One clock reading for the whole response.
    const now = app.now();

    const court = app.courts.find((candidate) => candidate.id === request.params.courtId);
    if (court === undefined) return sendError(reply, 404, "court_not_found");

    const date = parseLocalDate(request.query.date);
    if (date === null) return sendError(reply, 400, "invalid_date");

    const closed = isClosedOn(court, date);
    const slots = slotsForDate(court, date);
    const first = slots[0];
    const last = slots[slots.length - 1];
    const booked =
      first === undefined || last === undefined
        ? new Set<string>()
        : activeSlotStarts(app.db, court.id, toUtcText(first.startUtc), toUtcText(last.startUtc));

    const body = {
      courtId: court.id,
      date,
      timeZone: court.timeZone,
      closed,
      slots: slots.map((slot) => {
        const slotStartUtc = toUtcText(slot.startUtc);
        return {
          slotStartUtc,
          slotEndUtc: toUtcText(slot.endUtc),
          startLocal: slot.startLocal,
          available: !booked.has(slotStartUtc) && !isPast(slot, now),
        };
      }),
    };
    return reply.header("Cache-Control", "no-store").code(200).send(body);
  });
}

export default availabilityRoutes;
