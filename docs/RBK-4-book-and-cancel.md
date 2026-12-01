# RBK-4: Book and cancel

## What changed

Rally's two write endpoints:

- `POST /bookings` books one real, not-past, free slot. It is idempotent per `Idempotency-Key`.
- `POST /bookings/{bookingId}/cancel` cancels a booking; cancelling again changes nothing.

Both require `Authorization: Bearer <RALLY_ADMIN_TOKEN>`. `GET /health`, `GET /courts` and availability stay public.

## Why

Partners and Rally's apps need to book and cancel courts reliably: retrying after a timeout must never create a second booking, a reused key must replay the original answer even after a restart, and two requests racing for one slot (even in two processes on one database file) must produce exactly one booking. The Daily report (RBK-5) reads the rows written here against the RBK-2 storage contract alone, so every column must match that contract.

## How it works

1. **Auth** — the bookings plugin adds `makeRequireAdmin(app.adminToken)` as an `onRequest` hook, so a request without the token is rejected before parsing, validation or any database work.
2. **Key check** — a route-level `onRequest` hook on `POST /bookings` counts `Idempotency-Key` occurrences in `request.raw.rawHeaders`. Exactly one value of 1–200 visible ASCII characters is accepted (a comma inside one value is fine); anything else is `400 missing_idempotency_key`.
3. **Body validation** — a JSON schema (strings only, field lengths and patterns from the ticket, unknown fields stripped by Fastify's default `removeAdditional`), then a calendar check that `new Date(slotStartUtc)`, shifted by the written offset, has exactly the written date and clock fields (`2026-02-30` is rejected without using the machine's time zone).
4. **Decision** (`apps/api/src/bookings.ts`, `decideBooking`) — one synchronous `BEGIN IMMEDIATE … COMMIT` transaction:
   - hash `JSON.stringify([courtId, instant.toISOString(), name, email])` with SHA-256;
   - a known key with the same hash replays the stored status and body text; a different hash is `409 idempotency_key_conflict` (nothing stored);
   - a new key is decided in order: unknown court or `findSlot` miss → `422 invalid_slot`; `isPast` → `422 slot_in_past`; an active booking → `409 slot_unavailable`; else insert with `ON CONFLICT(court_id, slot_start_utc) WHERE status = 'active' DO NOTHING` (zero changes → `409 slot_unavailable`) and return `201`;
   - the outcome's status and exact JSON text are stored in `idempotency_keys` in the same transaction.
   - Any other error (including the 5-second busy timeout) rolls back and surfaces as `500 internal_error`, leaving the key unused. `ROLLBACK` runs only after a successful `BEGIN`; a rollback failure is ignored and the original error rethrown.
5. **Sending** — the route sends `bodyText` verbatim with `type("application/json")`, so a replay is byte-identical.
6. **Cancel** — an encapsulated child plugin replaces the `application/json` parser only in its scope: a zero-length body means no body, and anything else goes to Fastify's default JSON parser (`getDefaultJsonParser`), so malformed JSON keeps the parse error codes `errors.ts` maps to `400 invalid_body`. `cancelBooking` runs the conditional `UPDATE … WHERE id = ? AND status = 'active'` and, only if nothing changed, the existence lookup, in one write transaction.
7. **Content-type errors** — a scoped error handler on the bookings plugin maps `FST_ERR_CTP_INVALID_MEDIA_TYPE` and `FST_ERR_CTP_BODY_TOO_LARGE` to `400 invalid_body` and rethrows everything else to the root handler.

## Key files

| File | Role |
|---|---|
| `apps/api/src/bookings.ts` | `decideBooking`, `cancelBooking`, the shared write-transaction helper. |
| `apps/api/src/bookings-store.ts` | Prepared statements: `getIdempotencyKey`, `hasActiveBooking`, `insertActiveBooking`, `insertIdempotencyKey`, `cancelActiveBooking`, `bookingExists` (`activeSlotStarts` unchanged). |
| `apps/api/src/routes/bookings.ts` | The bookings plugin (auth, key check, schema, instant parsing, scoped error handler) and the cancel child plugin. |
| `apps/api/src/app.ts` | One line: `app.register(import("./routes/bookings.ts"));` replaces the RBK-4 placeholder. |
| `apps/api/src/routes/bookings.test.ts` | `inject()` tests: every status code, closures and fall-back slots, replay and rebuild, key conflict, cancel bodies, write-then-read with availability, auth, and the storage contract read back with plain SQL. |
| `apps/api/src/routes/bookings-process.test.ts` | Spawned-server tests: replay across a restart, and races between two processes on one file. |
| `README.md` | The `## Bookings` section. |

## API, configuration and database impact

- New endpoints as above; no new error codes in `errors.ts`, no change to `auth.ts`, `db.ts` or the Fastify constructor.
- No new settings, dependencies or schema changes. Rows follow schema version 1 exactly: `slot_start_utc`, `created_at` and `cancelled_at` are `toUtcText` text, `request_hash` is lowercase hex, `response_body` is the exact text sent.

## Usage

```sh
curl -X POST http://localhost:3000/bookings \
  -H "Authorization: Bearer $RALLY_ADMIN_TOKEN" \
  -H "Idempotency-Key: k1" -H "Content-Type: application/json" \
  -d '{"courtId":"northridge-park","slotStartUtc":"2026-03-10T15:00:00Z","name":"Sam Lee","email":"sam@example.com"}'

curl -X POST http://localhost:3000/bookings/<bookingId>/cancel \
  -H "Authorization: Bearer $RALLY_ADMIN_TOKEN"
```

Validate with `pnpm test` (both CI time-zone jobs run the same suite) and `pnpm typecheck`.
