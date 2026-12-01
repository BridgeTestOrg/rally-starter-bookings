/**
 * Booking reads and writes against the storage contract in `db.ts`.
 *
 * Every UTC text argument and value here is the canonical
 * `YYYY-MM-DDTHH:MM:SSZ` form produced by `toUtcText`, so text order is time
 * order and `BETWEEN` is an inclusive time range.
 */
import type { DatabaseSync } from "node:sqlite";

/**
 * The `slot_start_utc` values of the court's active bookings whose start is
 * between `fromUtcText` and `toUtcText`, inclusive. Uses the
 * `bookings_court_slot` index; reads only.
 */
export function activeSlotStarts(
  db: DatabaseSync,
  courtId: string,
  fromUtcText: string,
  toUtcText: string,
): Set<string> {
  const rows = db
    .prepare(
      "SELECT slot_start_utc FROM bookings WHERE court_id = ? AND status = 'active' AND slot_start_utc BETWEEN ? AND ?",
    )
    .all(courtId, fromUtcText, toUtcText) as Array<{ slot_start_utc: string }>;
  return new Set(rows.map((row) => row.slot_start_utc));
}
