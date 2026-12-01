# RBK-5: Daily report

## What changed

The API now serves `GET /reports/daily?date=YYYY-MM-DD`, an admin-only report of active and cancelled booking counts per city. A booking counts on the date its slot starts in its own court's time zone.

## Why

Rally staff need a daily view of bookings per city. Courts sit in three time zones, so counting by UTC date (or by the server's date) would put evening bookings on the wrong day.

## How it works

- **Counting rule** (`packages/domain/src/report.ts`): `dailyCityCounts(courts, bookings, localDate)` starts one `{ city, active: 0, cancelled: 0 }` entry per distinct city in the loaded courts, then, for each booking whose court is known, compares `localDateOf(new Date(slotStartUtc), court.timeZone)` with `localDate` and adds 1 to `active` or `cancelled` by the row's current status. Unknown court ids are skipped. Cities are sorted by plain code-unit comparison. It accepts an array or any one-pass iterable, so database rows are streamed. Two edge cases of the shared `localDateOf` helper are handled here without changing `time.ts`: a local year outside 0000-9999 is a non-match, and a historical local-mean-time offset with seconds (for example Denver before 1883) falls back to reading only the calendar date from `Intl.DateTimeFormat` with the court's time zone.
- **Read** (`apps/api/src/report-store.ts`): `bookingsInUtcWindow(db, fromUtcText, toUtcText)` runs a prepared, read-only `SELECT court_id, slot_start_utc, status FROM bookings WHERE slot_start_utc >= ? AND slot_start_utc < ?` and yields rows through `StatementSync.iterate()`. When the upper bound is the clamped maximum `9999-12-31T23:59:59Z`, it uses `<=` so that last second is included. The `bookings_court_slot` index leads with `court_id`, so this range query on `slot_start_utc` scans the table; that is acceptable at Rally's size, and the schema is not changed.
- **Route** (`apps/api/src/routes/reports.ts`): a Fastify plugin that adds RBK-2's `makeRequireAdmin` as an `onRequest` hook in its own scope (so `/courts` and `/health` stay public), validates `date` with `parseLocalDate` only, builds the UTC window `(date − 1 day) 00:00Z` to `(date + 2 days) 00:00Z` with `setUTCFullYear` (no `Date.UTC` remapping of years 0-99), clamps it to `0000-01-01T00:00:00Z`..`9999-12-31T23:59:59Z`, and returns `{ date, cities }`. The window covers every real UTC offset (−12 to +14); the counting rule does the exact filtering.
- **Wiring** (`apps/api/src/app.ts`): one import line and `app.register(reportRoutes)` in place of the RBK-5 placeholder.

## Key files

`packages/domain/src/report.ts` (+ `report.test.ts`), `packages/domain/src/index.ts` (export line), `apps/api/src/report-store.ts`, `apps/api/src/routes/reports.ts` (+ `reports.test.ts`), `apps/api/src/app.ts`, `README.md` (Daily report section).

## API, configuration and database impact

- New route: `GET /reports/daily?date=YYYY-MM-DD`, requires `Authorization: Bearer <RALLY_ADMIN_TOKEN>`.
  - `200` `{ "date", "cities": [{ "city", "active", "cancelled" }] }`.
  - `401` `{ "error": "unauthorized" }` without valid auth (checked before the date).
  - `400` `{ "error": "invalid_date" }` for a missing, malformed or impossible date.
- No new settings. The database is only read; the schema is unchanged.

## Usage and validation

```bash
mkdir -p /tmp/rally
RALLY_DB_PATH=/tmp/rally/rally.db RALLY_ADMIN_TOKEN=secret PORT=3000 pnpm start
curl -H "Authorization: Bearer secret" "http://localhost:3000/reports/daily?date=2026-03-08"
```

`pnpm typecheck` and `pnpm test` cover the counting rule (`report.test.ts`) and the endpoint (`reports.test.ts`: local-date boundaries in several zones, active and cancelled rows, status changes, empty dates, unknown courts, city order, an alternate courts file, auth, date errors, and the dates 0000-01-01, 0099-12-31 and 9999-12-31). CI runs them under `TZ=UTC` and `TZ=Pacific/Kiritimati`.
