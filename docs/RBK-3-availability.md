# RBK-3: Availability (local-time slot rules and `GET /courts/{courtId}/availability`)

## What changed

- **`packages/domain/src/slots.ts`** (new, exported from `@rally/domain`): the slot rules.
  - `formatLocalIso(instant, timeZone)`: `YYYY-MM-DDTHH:MM:SS±HH:MM`, never `Z`.
  - `type Slot = { startUtc: Date; endUtc: Date; startLocal: string }`.
  - `isClosedOn(court, localDate)`: exact membership in `court.closures`.
  - `slotsForDate(court, localDate)`: the single definition of a court's real slots. RBK-4 (book and cancel) must call it rather than re-implement it.
  - `findSlot(court, instant)`: the slot whose start has exactly the same epoch milliseconds, on the instant's local date, or `undefined`.
  - `isPast(slot, now)`: strictly before `now`; a slot starting at `now` is not past.
- **`apps/api/src/bookings-store.ts`** (new): `activeSlotStarts(db, courtId, fromUtcText, toUtcText)`, one prepared, index-backed `SELECT` of active booking starts in an inclusive range. RBK-4 adds its write functions to this file.
- **`apps/api/src/routes/availability.ts`** (new): the public `GET /courts/:courtId/availability` plugin (named export `availabilityRoutes`, also the default export).
- **`apps/api/src/app.ts`**: the RBK-3 placeholder line became `app.register(import("./routes/availability.ts"));`. The promise form keeps the shared-file edit to that one line (no extra import line next to RBK-5's seam); Fastify 5 registers the module's default export.
- **`packages/domain/src/index.ts`**: the RBK-3 placeholder became `export * from "./slots.ts";`.
- **`README.md`**: the body under `## Availability`.
- Tests: `packages/domain/src/slots.test.ts`, `apps/api/src/routes/availability.test.ts` (`inject()`), `apps/api/src/routes/availability-tz.test.ts` (three spawned servers under `TZ=UTC`, `Pacific/Kiritimati`, `America/St_Johns`), and the fixture courts file `apps/api/src/test-support/fixtures/courts-dst.json`.

## Why

Partners and Rally's apps need to see which court slots are free, in each court's own local time, with daylight-saving days handled correctly and no dependence on the machine's time zone. The booking feature validates slots with the same functions.

## How it works

`slotsForDate` walks UTC instants in 15-minute steps from 15 hours before to 39 hours after UTC midnight of the requested date (built with RBK-2's 400-year shift so years 0000-0099 are not read as 1900-1999). It reads each instant's local fields with RBK-2's `localParts` and keeps an instant when:

1. its local date is the requested date and its local minute and second are 0;
2. its local `HH:MM` is `>= opens` and `< closes` (the strict bound stops a fall-back rollback from producing a slot that starts at closing);
3. the instant 60 elapsed minutes later is at or before `closes` on the same local date, or `closes` is `24:00` and the end is local 00:00:00 on the next date (computed with UTC calendar arithmetic).

Nonexistent spring-forward times never match; a repeated fall-back hour matches twice with two offsets. The scan assumes every UTC offset of the zone on that date is a multiple of 15 minutes. Instants outside the years 0000-9999, or with a historical offset that has seconds, are never slots.

The handler reads `app.now()` once, looks up the court (`404 court_not_found`), validates `date` with `parseLocalDate` (`400 invalid_date`; a repeated `date` arrives as an array and is rejected), computes `closed` and the slots, and, only when there are slots, runs one `activeSlotStarts` query for the first-to-last start range. A slot is unavailable when its `toUtcText` start is booked or `isPast(slot, now)`. Successful responses send `Cache-Control: no-store`.

## Impacts

- API: new public route; no authentication; no other route changed.
- Database: read-only use of the RBK-2 schema; no schema change.
- Configuration: none new. `RALLY_NOW` fixes "now" for the past check.

## Validation

```bash
pnpm typecheck
pnpm test
curl 'http://localhost:3000/courts/northridge-park/availability?date=2026-03-08'
```
