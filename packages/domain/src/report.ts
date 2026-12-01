/**
 * The daily report's counting rule: active and cancelled bookings per city,
 * where a booking counts on the date its slot starts in its own court's
 * local time (not the UTC date, and not the machine's local date).
 */
import type { Court } from "./courts.ts";
import { localDateOf } from "./time.ts";

export type CityCount = { city: string; active: number; cancelled: number };

/** The three booking columns the report reads. */
export type ReportBooking = {
  courtId: string;
  slotStartUtc: string;
  status: "active" | "cancelled";
};

// The exact messages `localParts` throws for its two known edge cases.
const OUT_OF_RANGE_YEAR = "Instant is outside the years 0000-9999";
const UNSUPPORTED_OFFSET = /^Unsupported UTC offset "/;

const dateOnlyFormatters = new Map<string, Intl.DateTimeFormat>();

function dateOnlyFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateOnlyFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      era: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateOnlyFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/**
 * The local calendar date only, for instants where `localDateOf` refuses a
 * historical offset with seconds (local mean time). Only the date is read,
 * so the seconds-level offset cannot move it. Returns null outside the years
 * 0000-9999.
 */
function calendarDateOnly(instant: Date, timeZone: string): string | null {
  const values = new Map<string, string>();
  for (const part of dateOnlyFormatter(timeZone).formatToParts(instant)) {
    values.set(part.type, part.value);
  }
  const era = values.get("era");
  const yearText = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (era === undefined || yearText === undefined || month === undefined || day === undefined) {
    throw new Error("Intl returned an incomplete date");
  }
  const yearOfEra = Number(yearText);
  // en-US Gregorian eras are "BC" and "AD"; ISO year = 1 - year-of-era before AD 1.
  const year = era === "BC" ? 1 - yearOfEra : yearOfEra;
  if (year < 0 || year > 9999) return null;
  return `${pad(year, 4)}-${month}-${day}`;
}

/** The court-local date of `slotStartUtc`, or null when it cannot be one. */
function localDateOrNull(slotStartUtc: string, timeZone: string): string | null {
  const instant = new Date(slotStartUtc);
  try {
    return localDateOf(instant, timeZone);
  } catch (error) {
    if (error instanceof RangeError) {
      if (error.message === OUT_OF_RANGE_YEAR) return null;
      if (UNSUPPORTED_OFFSET.test(error.message)) return calendarDateOnly(instant, timeZone);
    }
    throw error;
  }
}

function byCodeUnit(a: CityCount, b: CityCount): number {
  return a.city < b.city ? -1 : a.city > b.city ? 1 : 0;
}

/**
 * Counts bookings per city for `localDate` (`YYYY-MM-DD`).
 *
 * - The cities are the distinct `city` values of `courts`, ordered by plain
 *   code-unit comparison; every city appears, with zeros when it has none.
 * - A booking counts when its slot start, in its own court's time zone, falls
 *   on `localDate`. It adds 1 to `active` or `cancelled` by its current status.
 * - A booking whose court id is not in `courts` is ignored.
 *
 * Neither input is changed. `bookings` is read once, so an iterator over
 * database rows works without buffering them.
 */
export function dailyCityCounts(
  courts: Court[],
  bookings: ReportBooking[],
  localDate: string,
): CityCount[];
export function dailyCityCounts(
  courts: Court[],
  bookings: Iterable<ReportBooking>,
  localDate: string,
): CityCount[];
export function dailyCityCounts(
  courts: Court[],
  bookings: Iterable<ReportBooking>,
  localDate: string,
): CityCount[] {
  const courtsById = new Map<string, Court>();
  const countsByCity = new Map<string, CityCount>();
  for (const court of courts) {
    courtsById.set(court.id, court);
    if (!countsByCity.has(court.city)) {
      countsByCity.set(court.city, { city: court.city, active: 0, cancelled: 0 });
    }
  }

  for (const booking of bookings) {
    const court = courtsById.get(booking.courtId);
    if (court === undefined) continue;
    if (localDateOrNull(booking.slotStartUtc, court.timeZone) !== localDate) continue;
    const counts = countsByCity.get(court.city) as CityCount;
    if (booking.status === "active") counts.active += 1;
    else if (booking.status === "cancelled") counts.cancelled += 1;
  }

  return [...countsByCity.values()].sort(byCodeUnit);
}
