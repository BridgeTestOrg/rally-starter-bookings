/**
 * Local-date helpers shared by every Rally feature.
 *
 * All calendar math here is independent of the machine's time zone: dates are
 * built and read with UTC methods only, and a court's local wall-clock time
 * comes from `Intl.DateTimeFormat` with an explicit `timeZone`.
 */

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Returns `text` when it is exactly `YYYY-MM-DD` and a real calendar date,
 * otherwise `null`.
 *
 * The date is built with `Date.UTC` and read back with the `getUTC*` methods;
 * a rolled-over date (for example `2026-02-30` becoming March 2) fails the
 * comparison. The year is shifted by 400 before building: the Gregorian
 * calendar repeats exactly every 400 years (146,097 days, a whole number of
 * weeks), so leap years fall on the same shifted years, and the shift moves
 * years 0000-0099 out of the range that `Date.UTC` reinterprets as 1900-1999.
 */
export function parseLocalDate(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const match = LOCAL_DATE.exec(text);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const shiftedYear = year + 400;
  const candidate = new Date(Date.UTC(shiftedYear, month - 1, day));
  if (
    candidate.getUTCFullYear() !== shiftedYear ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) {
    return null;
  }
  return text;
}

export type LocalParts = {
  /** The local calendar date, `YYYY-MM-DD`. */
  date: string;
  hour: number;
  minute: number;
  second: number;
  /** The UTC offset in effect, `±HH:MM`. */
  offset: string;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

const SIGNED_OFFSET = /^GMT([+-])(\d{2}):(\d{2})$/;

/** Turns Intl's `longOffset` name into `±HH:MM`; throws on anything finer. */
function normalizeOffset(name: string): { text: string; minutes: number } {
  if (name === "GMT") return { text: "+00:00", minutes: 0 };
  const match = SIGNED_OFFSET.exec(name);
  if (match === null) {
    // Historical local mean time can carry seconds (for example GMT-06:59:56).
    // Truncating it would silently move the instant, so refuse it instead.
    throw new RangeError(`Unsupported UTC offset "${name}"`);
  }
  const sign = match[1] === "-" ? -1 : 1;
  const minutes = sign * (Number(match[2]) * 60 + Number(match[3]));
  return { text: `${match[1]}${match[2]}:${match[3]}`, minutes };
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/**
 * The wall-clock fields of `instant` in `timeZone`. One formatter is cached
 * per time zone. Parts are read by type, never by position.
 */
export function localParts(instant: Date, timeZone: string): LocalParts {
  const values = new Map<string, string>();
  for (const part of formatterFor(timeZone).formatToParts(instant)) {
    values.set(part.type, part.value);
  }
  const read = (type: string): string => {
    const value = values.get(type);
    if (value === undefined) throw new Error(`Intl returned no ${type} part`);
    return value;
  };

  const offset = normalizeOffset(read("timeZoneName"));
  let year = Number(read("year"));
  const month = read("month");
  const day = read("day");
  const hour = Number(read("hour"));
  const minute = Number(read("minute"));
  const second = Number(read("second"));

  // en-US prints a year-of-era with no era by default, so ISO year 0000 (1 BC)
  // comes back as "1". Recover the ISO year from the instant and the
  // validated offset using UTC getters.
  const shifted = new Date(instant.getTime() + offset.minutes * 60_000);
  if (shifted.getUTCFullYear() < 1) year = shifted.getUTCFullYear();
  if (year < 0 || year > 9999) {
    throw new RangeError("Instant is outside the years 0000-9999");
  }

  return {
    date: `${pad(year, 4)}-${month}-${day}`,
    hour,
    minute,
    second,
    offset: offset.text,
  };
}

/** The local calendar date (`YYYY-MM-DD`) of `instant` in `timeZone`. */
export function localDateOf(instant: Date, timeZone: string): string {
  return localParts(instant, timeZone).date;
}
