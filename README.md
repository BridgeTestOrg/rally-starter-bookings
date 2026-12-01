# Rally Bookings API

Rally's court booking API. A pnpm workspace:

- `apps/api`: the Fastify HTTP service.
- `packages/domain`: plain TypeScript domain code, imported as `@rally/domain`.

TypeScript runs directly on Node 24 (built-in type stripping), so there is no build step.
Court data lives in `data/courts.json`.

## Requirements

Node 24 (see `.nvmrc`) and pnpm (version pinned in `package.json`).

## Run

```bash
pnpm install
mkdir -p /tmp/rally
RALLY_DB_PATH=/tmp/rally/rally.db PORT=3000 pnpm start
```

Routes available now:

- `GET /health` returns `{ "status": "ok" }`.
- `GET /courts` (no authentication) returns every court as `{ id, name, city, timeZone, lights, parking }`, ordered by `id`.

Errors use the body `{ "error": "<code>" }`.

## Test

```bash
pnpm test        # Vitest in every package
pnpm typecheck
```

## Settings

All settings are read once, at startup. An invalid setting or an invalid courts file stops startup with a message naming the setting (or the court id and field) and exit code 1.

| Name | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the API listens on. An integer from 0 to 65535. |
| `RALLY_DB_PATH` | none (required) | Path to the SQLite database file. The app creates its tables when the file is new. The file's folder must already exist; the app does not create it. |
| `RALLY_COURTS_PATH` | the repository's `data/courts.json` | Path to the courts JSON file. A relative path is resolved against the working directory. The default is found from the app's own location, so it works from `apps/api` (where `pnpm start` runs). |
| `RALLY_NOW` | unset (real clock) | A fixed current time, exactly `YYYY-MM-DDTHH:MM:SS[.fff](Z\|±HH:MM)`: uppercase `T` and `Z`, seconds required, no fraction or exactly three digits, and an explicit offset. Impossible dates and leap seconds are rejected. |
| `RALLY_ADMIN_TOKEN` | unset | Bearer token required for every write and for the report. It is used exactly as given (not trimmed) and must be a single value with no whitespace, sent as `Authorization: Bearer <token>`. An empty value means unset, and then every protected request returns `401`. |

The courts file is loaded once at startup. Changes to the courts file, and to `RALLY_NOW`, take effect only after a restart. `DATABASE_URL` is never read.

## Storage contract

One SQLite file (`node:sqlite`) at `RALLY_DB_PATH`, schema version 1 recorded in `PRAGMA user_version`. On open the app sets `busy_timeout = 5000`, `journal_mode = WAL` and `foreign_keys = ON`. A new file (version 0) gets the whole schema in one `BEGIN IMMEDIATE` transaction; a version-1 file is left unchanged; a newer version, or an unversioned file that already holds a Rally table or index, stops startup. Later features use this schema exactly and never change it.

Table `bookings`, columns in this order:

| Column | Definition | Meaning |
|---|---|---|
| `id` | `TEXT PRIMARY KEY` | A UUID from `crypto.randomUUID()`. |
| `court_id` | `TEXT NOT NULL` | A court `id` from the courts file (no foreign key). |
| `slot_start_utc` | `TEXT NOT NULL` | Always `YYYY-MM-DDTHH:MM:SSZ` from `toUtcText`, so text order is time order. |
| `name` | `TEXT NOT NULL` | |
| `email` | `TEXT NOT NULL` | |
| `status` | `TEXT NOT NULL CHECK (status IN ('active','cancelled'))` | The only two values. |
| `created_at` | `TEXT NOT NULL` | `toUtcText` of the clock when the booking was made. |
| `cancelled_at` | `TEXT` | `NULL` while active, then `toUtcText` of the clock at the first cancel, never changed after that. |

Indexes:

- `CREATE INDEX bookings_court_slot ON bookings(court_id, slot_start_utc)`
- `CREATE UNIQUE INDEX bookings_one_active_per_slot ON bookings(court_id, slot_start_utc) WHERE status = 'active'`: the database-level guarantee against double booking.

Table `idempotency_keys`, columns in this order:

| Column | Definition | Meaning |
|---|---|---|
| `key` | `TEXT PRIMARY KEY` | The `Idempotency-Key` header value. |
| `request_hash` | `TEXT NOT NULL` | Lowercase SHA-256 hex. |
| `status_code` | `INTEGER NOT NULL` | |
| `response_body` | `TEXT NOT NULL` | The exact JSON text that was sent. |
| `created_at` | `TEXT NOT NULL` | `toUtcText` format. |

A booking decision and its idempotency record are written in one synchronous `BEGIN IMMEDIATE` transaction with no `await` inside it. `toUtcText` builds the text from UTC fields, keeps seconds and drops milliseconds.

## Availability

`GET /courts/{courtId}/availability?date=YYYY-MM-DD` (no authentication) returns one court's slots on one date. The date is the court's **local** calendar date, in its own `timeZone`.

```json
{
  "courtId": "northridge-park",
  "date": "2026-03-08",
  "timeZone": "America/Denver",
  "closed": false,
  "slots": [
    { "slotStartUtc": "2026-03-08T13:00:00Z", "slotEndUtc": "2026-03-08T14:00:00Z",
      "startLocal": "2026-03-08T07:00:00-06:00", "available": true }
  ]
}
```

The response keys are always in this order: `courtId`, `date`, `timeZone`, `closed`, `slots`; each slot is `{ slotStartUtc, slotEndUtc, startLocal, available }`, in ascending UTC order. `slotStartUtc` and `slotEndUtc` are `YYYY-MM-DDTHH:MM:SSZ`. `startLocal` is the court-local start with its UTC offset (`±HH:MM`, never `Z`), so the example above is 07:00 in Denver on the spring-forward day, at UTC-6.

Slot rules, all in the court's local time:

- A slot starts on the local hour and lasts 60 elapsed minutes.
- It starts at or after `opens` and strictly before `closes`, and it ends at or before `closes` on the same local date. When `closes` is `24:00`, a slot may end at local midnight at the start of the next date. A court open `07:30`–`21:30` therefore has slots from 08:00 to 20:00.
- On a closure date, `closed` is `true` and `slots` is `[]`.
- Spring forward: a local start time that does not exist is skipped (an all-day Denver court has 23 slots on 2026-03-08, and 01:00 is followed by 03:00).
- Fall back: a repeated local hour gives two slots with different UTC times and different offsets (an all-day Denver court has 25 slots on 2026-11-01, including `01:00:00-06:00` at `07:00:00Z` and `01:00:00-07:00` at `08:00:00Z`).
- Slots are found by checking UTC instants in 15-minute steps around the date. This assumes every UTC offset of the court's zone on that date is a whole multiple of 15 minutes, which is true of every current time zone.

A slot is `available: false` when it has an active booking (a cancelled booking does not count) or when it starts strictly before the current time (`RALLY_NOW` when set). A slot that starts exactly at the current time is still available.

Successful responses send `Cache-Control: no-store`. Availability is a **point-in-time view, not a reservation**: a slot shown as available can be booked by someone else before you book it.

Errors:

- `404 { "error": "court_not_found" }` for an unknown court. This is checked first, so an unknown court gives `404` even with a bad date.
- `400 { "error": "invalid_date" }` when `date` is missing, empty, repeated, not exactly `YYYY-MM-DD`, or not a real calendar date (for example `2026-02-30`).

## Bookings

Documented when this endpoint ships.

## Daily report

`GET /reports/daily?date=YYYY-MM-DD` returns active and cancelled booking counts per city for that date. It needs the admin token:

```bash
curl -H "Authorization: Bearer $RALLY_ADMIN_TOKEN" "http://localhost:3000/reports/daily?date=2026-03-08"
```

```json
{ "date": "2026-03-08",
  "cities": [
    { "city": "Highlands Ranch", "active": 1, "cancelled": 1 },
    { "city": "Hoboken", "active": 1, "cancelled": 0 },
    { "city": "Santa Monica", "active": 2, "cancelled": 0 }
  ] }
```

- A booking counts on a date when its slot starts on that date in its own court's time zone, not on its UTC date and not on the machine's date. For example, a Santa Monica slot at `2026-03-09T04:00:00Z` (21:00 on March 8 in Los Angeles) counts on `2026-03-08`.
- Counts use each booking's current status: a cancelled booking counts under `cancelled`, and a new booking for the same slot counts separately under `active`.
- Every city in the courts file appears, with zeros when it has no bookings, ordered by plain code-unit comparison of the city name. Bookings for a court id that is not in the courts file are ignored.
- Without `Authorization: Bearer <RALLY_ADMIN_TOKEN>`: `401` `{ "error": "unauthorized" }`, checked before the date. A missing, malformed or impossible date (anything `YYYY-MM-DD` that is not a real calendar date from `0000-01-01` to `9999-12-31`): `400` `{ "error": "invalid_date" }`.
