import type { DatabaseSync } from "node:sqlite";
import type { ReportBooking } from "@rally/domain";

/** The last instant `toUtcText` can store; a window clamped here includes it. */
export const MAX_UTC_TEXT = "9999-12-31T23:59:59Z";

const HALF_OPEN_SQL =
  "SELECT court_id, slot_start_utc, status FROM bookings WHERE slot_start_utc >= ? AND slot_start_utc < ?";
const CLOSED_SQL =
  "SELECT court_id, slot_start_utc, status FROM bookings WHERE slot_start_utc >= ? AND slot_start_utc <= ?";

type BookingRow = {
  court_id: string;
  slot_start_utc: string;
  status: ReportBooking["status"];
};

/**
 * Every booking (active or cancelled) whose slot starts in
 * [fromUtcText, toUtcText), read-only, using only the storage contract's
 * `court_id`, `slot_start_utc` and `status` columns. Both bounds are
 * `toUtcText` strings, so text comparison is time comparison. When
 * `toUtcText` is the clamped maximum (`MAX_UTC_TEXT`), that last second is
 * included. Rows are streamed, not buffered, and never limited.
 */
export function* bookingsInUtcWindow(
  db: DatabaseSync,
  fromUtcText: string,
  toUtcText: string,
): Generator<ReportBooking> {
  const statement = db.prepare(toUtcText === MAX_UTC_TEXT ? CLOSED_SQL : HALF_OPEN_SQL);
  for (const row of statement.iterate(fromUtcText, toUtcText) as Iterable<BookingRow>) {
    yield { courtId: row.court_id, slotStartUtc: row.slot_start_utc, status: row.status };
  }
}
