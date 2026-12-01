# RBK-2: Court list and storage

## What changed

The starter API (only `GET /health`) now reads its five settings, loads and validates the courts file, opens or creates the SQLite database, and serves `GET /courts`. It also publishes the shared pieces the later Rally Bookings features (availability RBK-3, bookings RBK-4, daily report RBK-5) build on, and runs CI under two machine time zones.

## Why

The later features need a fixed storage contract, one clock, time-zone-independent local-date helpers, a shared error envelope and an admin-auth hook. Shipping these first, with placeholder lines for each later feature, lets those features be built in parallel without editing each other's code.

## How it works

- **Settings** (`apps/api/src/config.ts`): `loadConfig(env)` reads `PORT`, `RALLY_DB_PATH`, `RALLY_COURTS_PATH`, `RALLY_NOW` and `RALLY_ADMIN_TOKEN` once and throws an error naming any invalid setting. `DATABASE_URL` is never read.
- **Clock** (`apps/api/src/clock.ts`): `realClock` is the only place that reads the machine clock; `fixedClock(iso)` validates an exact RFC 3339 instant (calendar and time fields checked first) and returns a fresh `Date` per call.
- **Domain** (`packages/domain/src`): `parseCourtsFile` validates every court and names the court id and field on failure; `sortCourtsById` orders by code unit; `parseLocalDate`, `localParts` and `localDateOf` do calendar math with UTC methods and `Intl.DateTimeFormat` with an explicit time zone only.
- **Database** (`apps/api/src/db.ts`): `openDatabase` sets `busy_timeout` before WAL, creates the version-1 schema inside `BEGIN IMMEDIATE` (re-reading the version under the lock so concurrent openers both succeed), refuses newer versions and unversioned files holding Rally objects, and closes the connection on any failure. `toUtcText` gives the canonical stored instant text.
- **HTTP** (`apps/api/src/{app,errors,auth,courts}.ts`, `routes/courts.ts`): `buildApp(options)` loads courts once, opens the database once, decorates the instance, registers the error handlers, `/health` and `/courts`, and closes the database on shutdown or a failed setup. `makeRequireAdmin` is an `onRequest` hook comparing SHA-256 digests in constant time.
- **Source scan** (`packages/domain/src/time-guard.test.ts`): fails on local-time `Date` calls in any non-test source file, naming the file and line.
- **CI** (`.github/workflows/ci.yml`): the `test` job runs under `TZ=UTC` and `TZ=Pacific/Kiritimati` on every pull request.

## Key files

`apps/api/src/{app,server,config,clock,db,errors,auth,courts}.ts`, `apps/api/src/routes/courts.ts`, `apps/api/src/test-support/{temp-db,server-process}.ts`, `packages/domain/src/{courts,time,index}.ts`, `README.md` (Settings and Storage contract sections), `.github/workflows/ci.yml`.

## API, configuration and database impact

- New route: `GET /courts` (public), a bare array of `{ id, name, city, timeZone, lights, parking }` ordered by `id`.
- `buildApp()` now takes `{ dbPath, courtsPath, now, adminToken? }`.
- `RALLY_DB_PATH` is now required. The database schema is version 1, documented in `README.md` and in the `db.ts` doc comment.

## Usage

```bash
mkdir -p /tmp/rally
RALLY_DB_PATH=/tmp/rally/rally.db PORT=3000 pnpm start
curl http://localhost:3000/courts
```

Validate with `pnpm typecheck` and `pnpm test`; set `TZ=Pacific/Kiritimati` to repeat CI's second time-zone job locally.
