import { dailyCityCounts, parseLocalDate } from "@rally/domain";
import type { FastifyInstance } from "fastify";
import { makeRequireAdmin } from "../auth.ts";
import { toUtcText } from "../db.ts";
import { sendError } from "../errors.ts";
import { bookingsInUtcWindow } from "../report-store.ts";

// The range `toUtcText` can store.
const MIN_INSTANT_MS = new Date("0000-01-01T00:00:00Z").getTime();
const MAX_INSTANT_MS = new Date("9999-12-31T23:59:59Z").getTime();

/**
 * UTC midnight `dayOffset` days after the validated local date `date`.
 * `setUTCFullYear` takes the full year as given (unlike `Date.UTC`, which
 * maps years 0-99 to 1900-1999) and rolls over month and year boundaries.
 * The result is clamped to the storable range.
 */
function utcMidnight(date: string, dayOffset: number): Date {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day + dayOffset);
  const ms = Math.min(Math.max(instant.getTime(), MIN_INSTANT_MS), MAX_INSTANT_MS);
  return new Date(ms);
}

/**
 * `GET /reports/daily?date=YYYY-MM-DD`: active and cancelled booking counts
 * per city, counting each booking on its slot's date in its court's time
 * zone. Admin only: the hook below is scoped to this plugin, so it rejects
 * unauthenticated requests before the date is read, and public routes stay
 * public.
 */
export async function reportRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", makeRequireAdmin(app.adminToken));

  app.get("/reports/daily", async (request, reply) => {
    const date = parseLocalDate((request.query as Record<string, unknown>).date);
    if (date === null) return sendError(reply, 400, "invalid_date");

    // Every real UTC offset is within a day of UTC, so this window holds every
    // slot that can start on `date` somewhere; dailyCityCounts filters exactly.
    const from = toUtcText(utcMidnight(date, -1));
    const to = toUtcText(utcMidnight(date, 2));
    const cities = dailyCityCounts(app.courts, bookingsInUtcWindow(app.db, from, to), date);
    return { date, cities };
  });
}
