import { parseLocalDate } from "@rally/domain";

/** The one source of "now" for every time-dependent path. */
export type Clock = () => Date;

/** The real clock. This is the only zero-argument `new Date()` in apps/api/src. */
export const realClock: Clock = () => new Date();

const RFC3339 =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{3})?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * A clock fixed at `isoInstant`, which must be exactly
 * `YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)` and a real instant. Each call returns
 * a fresh `Date`. Errors never echo the input.
 */
export function fixedClock(isoInstant: string): Clock {
  const match = RFC3339.exec(isoInstant);
  if (match === null) {
    throw new Error("must be an RFC 3339 instant YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)");
  }
  const [, date, hour, minute, second, offsetHour, offsetMinute] = match;
  if (parseLocalDate(date) === null) throw new Error("has an impossible calendar date");
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) {
    throw new Error("has an out-of-range time of day");
  }
  if (offsetHour !== undefined && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) {
    throw new Error("has an out-of-range UTC offset");
  }
  const epochMs = new Date(isoInstant).getTime();
  if (!Number.isFinite(epochMs)) throw new Error("is not a representable instant");
  return () => new Date(epochMs);
}
