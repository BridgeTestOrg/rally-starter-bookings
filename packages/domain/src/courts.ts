import { parseLocalDate } from "./time.ts";

export type Court = {
  id: string;
  name: string;
  city: string;
  timeZone: string;
  lights: boolean;
  parking: boolean;
  opens: string;
  closes: string;
  closures: string[];
};

const LOCAL_TIME = /^(\d{2}):(\d{2})$/;

/** Minutes after midnight for `HH:MM` in 00:00-24:00, or null. */
function minutesOf(text: string): number | null {
  const match = LOCAL_TIME.exec(text);
  if (match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute > 59 || hour > 24) return null;
  if (hour === 24 && minute !== 0) return null;
  return hour * 60 + minute;
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates the `{ "courts": [...] }` shape of `data/courts.json` and returns
 * fresh `Court` objects holding only the declared fields (extra fields are
 * ignored). Throws an `Error` naming the court id and the field on the first
 * problem; a court whose `id` itself is unusable is named by its position.
 */
export function parseCourtsFile(json: unknown): Court[] {
  if (!isRecord(json) || !Array.isArray(json.courts)) {
    throw new Error('Courts file must be an object with a "courts" array');
  }

  const seen = new Set<string>();
  return json.courts.map((entry: unknown, index: number): Court => {
    if (!isRecord(entry)) {
      throw new Error(`Court at index ${index} must be an object`);
    }
    if (typeof entry.id !== "string" || entry.id === "") {
      throw new Error(`Court at index ${index}: field "id" must be a non-empty string`);
    }
    const id = entry.id;
    const fail = (field: string, problem: string): never => {
      throw new Error(`Court "${id}": field "${field}" ${problem}`);
    };

    if (seen.has(id)) fail("id", "is a duplicate");
    seen.add(id);

    const text = (field: string): string => {
      const value = entry[field];
      if (typeof value !== "string") return fail(field, "must be a string");
      return value;
    };
    const flag = (field: string): boolean => {
      const value = entry[field];
      if (typeof value !== "boolean") return fail(field, "must be a boolean");
      return value;
    };

    const name = text("name");
    const city = text("city");
    const timeZone = text("timeZone");
    if (!isValidTimeZone(timeZone)) fail("timeZone", "is not a known time zone");
    const lights = flag("lights");
    const parking = flag("parking");

    const opens = text("opens");
    const opensAt = minutesOf(opens);
    if (opensAt === null) fail("opens", "must be HH:MM between 00:00 and 24:00");
    const closes = text("closes");
    const closesAt = minutesOf(closes);
    if (closesAt === null) fail("closes", "must be HH:MM between 00:00 and 24:00");
    if ((opensAt as number) >= (closesAt as number)) fail("opens", "must be before closes");

    const rawClosures = entry.closures;
    if (!Array.isArray(rawClosures)) fail("closures", "must be an array");
    const closures = (rawClosures as unknown[]).map((closure, position) => {
      const date = parseLocalDate(closure);
      if (date === null) {
        return fail(`closures[${position}]`, "must be a real YYYY-MM-DD date");
      }
      return date;
    });

    return { id, name, city, timeZone, lights, parking, opens, closes, closures };
  });
}

/** A copy of `courts` ordered by plain code-unit comparison of `id`. */
export function sortCourtsById<T extends { id: string }>(courts: readonly T[]): T[] {
  return [...courts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
