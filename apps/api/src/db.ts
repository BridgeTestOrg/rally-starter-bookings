/**
 * SQLite storage for Rally Bookings (`node:sqlite`, one file at RALLY_DB_PATH).
 *
 * STORAGE CONTRACT, schema version 1 (`PRAGMA user_version = 1`). Later
 * features code and test against this exactly and never change it.
 *
 * Table `bookings`, columns in this order:
 *   id             TEXT PRIMARY KEY  a UUID from crypto.randomUUID()
 *   court_id       TEXT NOT NULL     a court id from the courts file
 *   slot_start_utc TEXT NOT NULL     always YYYY-MM-DDTHH:MM:SSZ from toUtcText,
 *                                    so text order is time order
 *   name           TEXT NOT NULL
 *   email          TEXT NOT NULL
 *   status         TEXT NOT NULL CHECK (status IN ('active','cancelled'))
 *                                    the only two values
 *   created_at     TEXT NOT NULL     toUtcText of the clock when the booking was made
 *   cancelled_at   TEXT              NULL while active, then toUtcText of the clock
 *                                    at the first cancel, never changed after that
 *
 * Index `bookings_court_slot` ON bookings(court_id, slot_start_utc).
 * Unique index `bookings_one_active_per_slot` ON bookings(court_id, slot_start_utc)
 *   WHERE status = 'active': the database-level guarantee against double booking.
 *
 * Table `idempotency_keys`, columns in this order:
 *   key            TEXT PRIMARY KEY
 *   request_hash   TEXT NOT NULL     lowercase SHA-256 hex
 *   status_code    INTEGER NOT NULL
 *   response_body  TEXT NOT NULL     the exact JSON text that was sent
 *   created_at     TEXT NOT NULL     toUtcText format
 *
 * Writers: a booking decision and its idempotency record must be written in
 * one synchronous `BEGIN IMMEDIATE` transaction with no `await` inside it.
 * There is no foreign key to the courts file.
 */
import { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 1;

const RALLY_OBJECTS = [
  "bookings",
  "idempotency_keys",
  "bookings_court_slot",
  "bookings_one_active_per_slot",
] as const;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  court_id TEXT NOT NULL,
  slot_start_utc TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','cancelled')),
  created_at TEXT NOT NULL,
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS bookings_court_slot ON bookings(court_id, slot_start_utc);
CREATE UNIQUE INDEX IF NOT EXISTS bookings_one_active_per_slot
  ON bookings(court_id, slot_start_utc) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
PRAGMA user_version = ${SCHEMA_VERSION};
`;

const SQLITE_BUSY = 5;
const WAL_RETRY_LIMIT = 50;
const WAL_RETRY_WAIT_MS = 20;

function isBusy(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { errcode?: unknown }).errcode === SQLITE_BUSY
  );
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Switching a new file to WAL can return SQLITE_BUSY without consulting the
 * busy handler while another connection is making the same switch. Retry only
 * that error, for a bounded time (about one second).
 */
function enableWal(db: DatabaseSync): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error) || attempt >= WAL_RETRY_LIMIT) throw error;
      sleepSync(WAL_RETRY_WAIT_MS);
    }
  }
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function tooNew(path: string, version: number): Error {
  return new Error(
    `Database ${path} has schema version ${version}; this build supports version ${SCHEMA_VERSION}`,
  );
}

/** Creates the version-1 schema in a new (version 0) file, under a write lock. */
function initialize(db: DatabaseSync, path: string): void {
  db.exec("BEGIN IMMEDIATE");
  let open = true;
  try {
    // Another process may have initialized the file while we waited for the lock.
    const version = userVersion(db);
    if (version === SCHEMA_VERSION) {
      db.exec("COMMIT");
      open = false;
      return;
    }
    if (version > SCHEMA_VERSION) throw tooNew(path, version);

    const placeholders = RALLY_OBJECTS.map(() => "?").join(", ");
    const existing = db
      .prepare(
        `SELECT type, name FROM sqlite_master WHERE lower(name) IN (${placeholders}) LIMIT 1`,
      )
      .get(...RALLY_OBJECTS) as { type: string; name: string } | undefined;
    if (existing !== undefined) {
      throw new Error(
        `Database ${path} has no schema version but already contains ${existing.type} "${existing.name}"; refusing to adopt it`,
      );
    }

    db.exec(SCHEMA_SQL);
    db.exec("COMMIT");
    open = false;
  } finally {
    if (open) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Keep the original failure.
      }
    }
  }
}

/**
 * Opens (and if new, initializes) the database at `path`. The parent folder
 * must already exist. On any failure the connection is closed and the
 * original error is rethrown.
 */
export function openDatabase(path: string): DatabaseSync {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path);
  } catch (error) {
    throw new Error(`Cannot open database ${path} (does its folder exist?)`, { cause: error });
  }

  try {
    // Set the busy timeout first so every later lock-taking statement waits.
    db.exec("PRAGMA busy_timeout = 5000");
    enableWal(db);
    db.exec("PRAGMA foreign_keys = ON");

    const version = userVersion(db);
    if (version > SCHEMA_VERSION) throw tooNew(path, version);
    if (version === 0) initialize(db, path);
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Keep the original failure.
    }
    throw error;
  }
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/**
 * The canonical stored form of an instant, `YYYY-MM-DDTHH:MM:SSZ`, built from
 * UTC fields. Seconds are kept; milliseconds are dropped, not rounded.
 */
export function toUtcText(instant: Date): string {
  const time = instant.getTime();
  const year = instant.getUTCFullYear();
  if (!Number.isFinite(time) || year < 0 || year > 9999) {
    throw new RangeError("Instant cannot be stored as YYYY-MM-DDTHH:MM:SSZ");
  }
  return (
    `${pad(year, 4)}-${pad(instant.getUTCMonth() + 1)}-${pad(instant.getUTCDate())}` +
    `T${pad(instant.getUTCHours())}:${pad(instant.getUTCMinutes())}:${pad(instant.getUTCSeconds())}Z`
  );
}
