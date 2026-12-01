/**
 * Booking reads and writes against the storage contract in `db.ts`. Writers
 * never open or end transactions here; callers own them.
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

/** A stored idempotency outcome. */
export type IdempotencyRecord = {
  requestHash: string;
  statusCode: number;
  responseBody: string;
};

/** The stored outcome for `key`, or `undefined` when the key is unused. */
export function getIdempotencyKey(db: DatabaseSync, key: string): IdempotencyRecord | undefined {
  const row = db
    .prepare("SELECT request_hash, status_code, response_body FROM idempotency_keys WHERE key = ?")
    .get(key) as { request_hash: string; status_code: number; response_body: string } | undefined;
  if (row === undefined) return undefined;
  return {
    requestHash: row.request_hash,
    statusCode: Number(row.status_code),
    responseBody: row.response_body,
  };
}

/** True when the court has an active booking starting at `slotStartUtc`. */
export function hasActiveBooking(db: DatabaseSync, courtId: string, slotStartUtc: string): boolean {
  const row = db
    .prepare(
      "SELECT 1 AS found FROM bookings WHERE court_id = ? AND slot_start_utc = ? AND status = 'active' LIMIT 1",
    )
    .get(courtId, slotStartUtc);
  return row !== undefined;
}

export type NewBookingRow = {
  id: string;
  courtId: string;
  slotStartUtc: string;
  name: string;
  email: string;
  createdAt: string;
};

/**
 * Inserts an active booking. Returns `false`, writing nothing, when the slot
 * already has an active booking (the `bookings_one_active_per_slot` partial
 * unique index); every other database error is thrown.
 */
export function insertActiveBooking(db: DatabaseSync, row: NewBookingRow): boolean {
  const result = db
    .prepare(
      `INSERT INTO bookings (id, court_id, slot_start_utc, name, email, status, created_at, cancelled_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, NULL)
       ON CONFLICT (court_id, slot_start_utc) WHERE status = 'active' DO NOTHING`,
    )
    .run(row.id, row.courtId, row.slotStartUtc, row.name, row.email, row.createdAt);
  return Number(result.changes) === 1;
}

export type NewIdempotencyRow = {
  key: string;
  requestHash: string;
  statusCode: number;
  responseBody: string;
  createdAt: string;
};

/** Stores an outcome for a new key. Never replaces an existing row (a duplicate key throws). */
export function insertIdempotencyKey(db: DatabaseSync, row: NewIdempotencyRow): void {
  db.prepare(
    "INSERT INTO idempotency_keys (key, request_hash, status_code, response_body, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(row.key, row.requestHash, row.statusCode, row.responseBody, row.createdAt);
}

/**
 * Cancels an active booking, setting `cancelled_at`. Returns whether a row
 * changed; an already-cancelled or unknown booking is left untouched.
 */
export function cancelActiveBooking(db: DatabaseSync, bookingId: string, cancelledAt: string): boolean {
  const result = db
    .prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status = 'active'")
    .run(cancelledAt, bookingId);
  return Number(result.changes) > 0;
}

/** True when a booking with this id exists, whatever its status. */
export function bookingExists(db: DatabaseSync, bookingId: string): boolean {
  return db.prepare("SELECT 1 AS found FROM bookings WHERE id = ?").get(bookingId) !== undefined;
}
