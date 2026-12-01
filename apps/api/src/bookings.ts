/**
 * The booking and cancellation decisions. Each runs in one synchronous
 * `BEGIN IMMEDIATE` transaction on the app's `DatabaseSync`, with no `await`
 * or promise inside it, so a decision and its idempotency record are written
 * together or not at all, and a second writer (even in another process) waits
 * on SQLite's busy timeout instead of interleaving.
 */
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type Court, findSlot, isPast } from "@rally/domain";
import {
  bookingExists,
  cancelActiveBooking,
  getIdempotencyKey,
  hasActiveBooking,
  insertActiveBooking,
  insertIdempotencyKey,
} from "./bookings-store.ts";
import type { Clock } from "./clock.ts";
import { toUtcText } from "./db.ts";

/** A validated `POST /bookings` request. `name` and `email` are exactly as sent. */
export type BookingInput = {
  idempotencyKey: string;
  courtId: string;
  instant: Date;
  name: string;
  email: string;
};

/** A decision's HTTP outcome; `bodyText` is the exact JSON text to send. */
export type BookingOutcome = { statusCode: number; bodyText: string };

/**
 * Runs `work` inside `BEGIN IMMEDIATE` … `COMMIT`. On any failure after the
 * transaction began, tries `ROLLBACK` (ignoring a rollback failure) and
 * rethrows the original error. A failed `BEGIN` is rethrown as is.
 */
function inWriteTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Keep the original failure.
    }
    throw error;
  }
}

/** Lowercase SHA-256 hex of the request's identity: court, instant, name and email. */
function requestHash(input: BookingInput): string {
  const identity = JSON.stringify([input.courtId, input.instant.toISOString(), input.name, input.email]);
  return createHash("sha256").update(identity, "utf8").digest("hex");
}

function errorOutcome(statusCode: number, code: string): BookingOutcome {
  return { statusCode, bodyText: JSON.stringify({ error: code }) };
}

/**
 * Decides a booking request. A known key replays its stored outcome byte for
 * byte (same request) or gives `409 idempotency_key_conflict` (different
 * request), writing nothing. A new key is decided in order: unknown court or
 * no slot starting at the instant (`422 invalid_slot`), a slot starting
 * strictly before the clock (`422 slot_in_past`), an active booking for the
 * slot (`409 slot_unavailable`), else a new active booking (`201`). The
 * outcome is stored under the key in the same transaction. Unexpected
 * database errors (including a busy timeout) roll back and are thrown, so the
 * key stays unused.
 */
export function decideBooking(
  db: DatabaseSync,
  courts: readonly Court[],
  now: Clock,
  input: BookingInput,
): BookingOutcome {
  return inWriteTransaction(db, () => {
    const hash = requestHash(input);

    const stored = getIdempotencyKey(db, input.idempotencyKey);
    if (stored !== undefined) {
      if (stored.requestHash === hash) {
        return { statusCode: stored.statusCode, bodyText: stored.responseBody };
      }
      return errorOutcome(409, "idempotency_key_conflict");
    }

    // One clock reading for the whole new decision.
    const clockNow = now();
    const outcome = decideNew(db, courts, clockNow, input);

    insertIdempotencyKey(db, {
      key: input.idempotencyKey,
      requestHash: hash,
      statusCode: outcome.statusCode,
      responseBody: outcome.bodyText,
      createdAt: toUtcText(clockNow),
    });
    return outcome;
  });
}

function decideNew(
  db: DatabaseSync,
  courts: readonly Court[],
  clockNow: Date,
  input: BookingInput,
): BookingOutcome {
  const court = courts.find((candidate) => candidate.id === input.courtId);
  const slot = court === undefined ? undefined : findSlot(court, input.instant);
  if (court === undefined || slot === undefined) return errorOutcome(422, "invalid_slot");
  if (isPast(slot, clockNow)) return errorOutcome(422, "slot_in_past");

  const slotStartUtc = toUtcText(slot.startUtc);
  if (hasActiveBooking(db, court.id, slotStartUtc)) return errorOutcome(409, "slot_unavailable");

  const bookingId = randomUUID();
  const inserted = insertActiveBooking(db, {
    id: bookingId,
    courtId: court.id,
    slotStartUtc,
    name: input.name,
    email: input.email,
    createdAt: toUtcText(clockNow),
  });
  if (!inserted) return errorOutcome(409, "slot_unavailable");

  return {
    statusCode: 201,
    bodyText: JSON.stringify({ bookingId, courtId: court.id, slotStartUtc, status: "active" }),
  };
}

/**
 * Cancels a booking in one write transaction. Returns `true` when the booking
 * exists (newly cancelled, or already cancelled and left unchanged) and
 * `false` when no booking has this id. `cancelled_at` is set only on the
 * first cancel.
 */
export function cancelBooking(db: DatabaseSync, now: Clock, bookingId: string): boolean {
  return inWriteTransaction(db, () => {
    if (cancelActiveBooking(db, bookingId, toUtcText(now()))) return true;
    return bookingExists(db, bookingId);
  });
}
