/**
 * Slot rules: the single definition of a court's real one-hour slots.
 *
 * Everything here is in the court's own local time and independent of the
 * machine's time zone. Local wall-clock fields come only from `localParts`
 * (Intl with an explicit `timeZone`); calendar arithmetic uses `Date.UTC` and
 * the `getUTC*` methods only. The module has no clock, storage or HTTP
 * dependency: callers pass the date, the court and "now".
 */
import type { Court } from "./courts.ts";
import { type LocalParts, localDateOf, localParts } from "./time.ts";

export type Slot = {
  startUtc: Date;
  endUtc: Date;
  /** The local start with its offset, for example `2026-03-08T07:00:00-06:00`. */
  startLocal: string;
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SLOT_MS = 60 * MINUTE_MS;
const SCAN_STEP_MS = 15 * MINUTE_MS;
const SCAN_BEFORE_MS = 15 * HOUR_MS;
const SCAN_AFTER_MS = 39 * HOUR_MS;
/** 400 Gregorian years are exactly 146,097 days. */
const FOUR_HUNDRED_YEARS_MS = 146_097 * DAY_MS;

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** `YYYY-MM-DDTHH:MM:SS±HH:MM` for parts already read from `localParts`. */
function formatParts(parts: LocalParts): string {
  return `${parts.date}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}${parts.offset}`;
}

/**
 * The local wall time of `instant` in `timeZone` with its UTC offset, for
 * example `2026-03-08T07:00:00-06:00`. Seconds are always present and a zero
 * offset is written `+00:00`, never `Z`.
 */
export function formatLocalIso(instant: Date, timeZone: string): string {
  return formatParts(localParts(instant, timeZone));
}

/** True when `localDate` (`YYYY-MM-DD`) is one of the court's closure dates. */
export function isClosedOn(court: Court, localDate: string): boolean {
  return court.closures.includes(localDate);
}

/**
 * Epoch milliseconds of UTC midnight at the start of `localDate`, a validated
 * `YYYY-MM-DD`. The year is shifted by 400 before `Date.UTC` (which would read
 * years 0-99 as 1900-1999) and the 400 years are taken off again afterwards.
 */
function utcMidnightMs(localDate: string): number {
  const match = LOCAL_DATE.exec(localDate);
  if (match === null) throw new RangeError("Local date must be YYYY-MM-DD");
  const shifted = Date.UTC(Number(match[1]) + 400, Number(match[2]) - 1, Number(match[3]));
  return shifted - FOUR_HUNDRED_YEARS_MS;
}

/** The calendar date after `localDate`, by UTC calendar arithmetic. */
function nextDate(localDate: string): string {
  const next = new Date(utcMidnightMs(localDate) + DAY_MS + FOUR_HUNDRED_YEARS_MS);
  return `${pad(next.getUTCFullYear() - 400, 4)}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

/** Local `HH:MM` of already-read parts. */
function wallTime(parts: LocalParts): string {
  return `${pad(parts.hour)}:${pad(parts.minute)}`;
}

/** True when the instant's UTC year is within 0000-9999 (the stored form). */
function storable(instant: Date): boolean {
  const year = instant.getUTCFullYear();
  return year >= 0 && year <= 9999;
}

/**
 * `localParts`, or `undefined` for an instant that cannot be described in the
 * published formats: a local year outside 0000-9999 or a historical offset
 * with seconds (local mean time). Such an instant is never a slot.
 */
function partsOrUndefined(instant: Date, timeZone: string): LocalParts | undefined {
  try {
    return localParts(instant, timeZone);
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

/**
 * Every real slot of `court` on its local date `localDate` (a validated
 * `YYYY-MM-DD`), in ascending UTC order. Returns `[]` on a closure date.
 *
 * A slot is an instant where all of these hold:
 * - its local date in `court.timeZone` is `localDate`, and its local minute
 *   and second are 0 (it starts on the local hour);
 * - its local `HH:MM` is at or after `court.opens` and strictly before
 *   `court.closes`;
 * - it ends exactly 60 elapsed minutes later, and the end's local wall time is
 *   at or before `court.closes` on the same local date, or `court.closes` is
 *   `24:00` and the end is local 00:00:00 on the next date.
 *
 * It finds them by walking UTC instants in 15-minute steps from 15 hours
 * before to 39 hours after UTC midnight of `localDate`, so a spring-forward
 * local time that does not exist never matches, and a repeated fall-back hour
 * matches twice, at two UTC instants with two different offsets.
 *
 * ASSUMPTION: every UTC offset of the court's zone on the requested date is a
 * whole multiple of 15 minutes (true of every current zone). An offset that is
 * not would put the local hour between two scanned instants, and that slot
 * would be missed. Instants outside the years 0000-9999 (UTC or local) are
 * never slots.
 */
export function slotsForDate(court: Court, localDate: string): Slot[] {
  if (isClosedOn(court, localDate)) return [];

  const midnight = utcMidnightMs(localDate);
  const following = court.closes === "24:00" ? nextDate(localDate) : undefined;
  const slots: Slot[] = [];

  for (let ms = midnight - SCAN_BEFORE_MS; ms <= midnight + SCAN_AFTER_MS; ms += SCAN_STEP_MS) {
    const startUtc = new Date(ms);
    if (!storable(startUtc)) continue;
    const start = partsOrUndefined(startUtc, court.timeZone);
    if (start === undefined) continue;
    if (start.date !== localDate || start.minute !== 0 || start.second !== 0) continue;
    const startTime = wallTime(start);
    // Zero-padded HH:MM strings compare in time order.
    if (startTime < court.opens || startTime >= court.closes) continue;

    const endUtc = new Date(ms + SLOT_MS);
    if (!storable(endUtc)) continue;
    const end = partsOrUndefined(endUtc, court.timeZone);
    if (end === undefined) continue;
    const endsSameDay = end.date === localDate && wallTime(end) <= court.closes;
    const endsAtNextMidnight =
      following !== undefined &&
      end.date === following &&
      end.hour === 0 &&
      end.minute === 0 &&
      end.second === 0;
    if (!endsSameDay && !endsAtNextMidnight) continue;

    slots.push({ startUtc, endUtc, startLocal: formatParts(start) });
  }
  return slots;
}

/**
 * The slot of `court` that starts at exactly `instant` (same epoch
 * milliseconds), or `undefined`. The date searched is the instant's local date
 * in the court's zone.
 */
export function findSlot(court: Court, instant: Date): Slot | undefined {
  const time = instant.getTime();
  if (!Number.isFinite(time)) return undefined;
  let localDate: string;
  try {
    localDate = localDateOf(instant, court.timeZone);
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
  return slotsForDate(court, localDate).find((slot) => slot.startUtc.getTime() === time);
}

/** True when the slot starts strictly before `now`; a slot starting at `now` is not past. */
export function isPast(slot: Slot, now: Date): boolean {
  return slot.startUtc.getTime() < now.getTime();
}
