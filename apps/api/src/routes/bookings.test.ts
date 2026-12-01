import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "../app.ts";
import { type Clock, fixedClock } from "../clock.ts";
import { makeTempDir, type TempDir } from "../test-support/temp-db.ts";

const COURTS_PATH = resolve(import.meta.dirname, "../../../../data/courts.json");
const DST_COURTS_PATH = resolve(import.meta.dirname, "../test-support/fixtures/courts-dst.json");
const TOKEN = "t0k3n";
const NOW = "2026-03-01T12:00:00Z";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const SAM = {
  courtId: "northridge-park",
  slotStartUtc: "2026-03-10T15:00:00Z",
  name: "Sam Lee",
  email: "sam@example.com",
};

let temp: TempDir | undefined;
const apps: FastifyInstance[] = [];
const readers: DatabaseSync[] = [];

afterEach(async () => {
  while (apps.length > 0) await apps.pop()?.close();
  while (readers.length > 0) readers.pop()?.close();
  temp?.cleanup();
  temp = undefined;
});

type AppSettings = { now?: string | Clock; courtsPath?: string; adminToken?: string | null };

function app(settings: AppSettings = {}): FastifyInstance {
  temp ??= makeTempDir();
  const now = settings.now ?? NOW;
  const instance = buildApp({
    dbPath: temp.dbPath,
    courtsPath: settings.courtsPath ?? COURTS_PATH,
    now: typeof now === "string" ? fixedClock(now) : now,
    adminToken: settings.adminToken === null ? undefined : (settings.adminToken ?? TOKEN),
  });
  apps.push(instance);
  return instance;
}

/** A separate read connection to the test database, for plain SQL checks. */
function sql(): DatabaseSync {
  if (temp === undefined) throw new Error("no database yet");
  const db = new DatabaseSync(temp.dbPath);
  readers.push(db);
  return db;
}

function count(table: "bookings" | "idempotency_keys", where = "1 = 1"): number {
  const row = sql().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number };
  return Number(row.n);
}

function book(
  instance: FastifyInstance,
  key: string | undefined,
  body: unknown,
  extra: Partial<InjectOptions> = {},
) {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
  if (key !== undefined) headers["idempotency-key"] = key;
  return instance.inject({
    method: "POST",
    url: "/bookings",
    headers: { ...headers, ...(extra.headers as Record<string, string> | undefined) },
    payload: body as InjectOptions["payload"],
    ...(extra.payload !== undefined ? { payload: extra.payload } : {}),
  });
}

function cancel(instance: FastifyInstance, id: string, options: Partial<InjectOptions> = {}) {
  return instance.inject({
    method: "POST",
    url: `/bookings/${id}/cancel`,
    headers: { authorization: `Bearer ${TOKEN}`, ...(options.headers as Record<string, string> | undefined) },
    ...(options.payload !== undefined ? { payload: options.payload } : {}),
  });
}

async function availabilityOf(instance: FastifyInstance, courtId: string, date: string, slot: string) {
  const response = await instance.inject({
    method: "GET",
    url: `/courts/${courtId}/availability?date=${date}`,
  });
  expect(response.statusCode).toBe(200);
  const body = response.json() as { slots: Array<{ slotStartUtc: string; available: boolean }> };
  const found = body.slots.find((candidate) => candidate.slotStartUtc === slot);
  if (found === undefined) throw new Error(`no slot ${slot}`);
  return found.available;
}

describe("POST /bookings", () => {
  test("AC-1: books a slot and returns exactly the four fields", async () => {
    const instance = app();
    const response = await book(instance, "k1", SAM);
    expect(response.statusCode).toBe(201);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    const body = response.json() as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(["bookingId", "courtId", "slotStartUtc", "status"]);
    expect(body.bookingId).toMatch(UUID);
    expect(body).toMatchObject({
      courtId: "northridge-park",
      slotStartUtc: "2026-03-10T15:00:00Z",
      status: "active",
    });
    expect(count("bookings", "status = 'active'")).toBe(1);
  });

  test("AC-1: an offset instant is normalized to canonical UTC text", async () => {
    const response = await book(app(), "k2", {
      ...SAM,
      courtId: "ocean-park",
      slotStartUtc: "2026-03-10T09:00:00-06:00",
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ courtId: "ocean-park", slotStartUtc: "2026-03-10T15:00:00Z" });
  });

  test("AC-2: a second key for a booked slot gets 409 slot_unavailable", async () => {
    const instance = app();
    expect((await book(instance, "k1", SAM)).statusCode).toBe(201);
    const second = await book(instance, "k2", { ...SAM, name: "Alex Kim" });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "slot_unavailable" });
    expect(count("bookings")).toBe(1);
  });

  test.each([
    ["off the hour", { slotStartUtc: "2026-03-10T15:30:00Z" }],
    ["a fractional second", { slotStartUtc: "2026-03-10T15:00:00.500Z" }],
    ["22:00 local, at closing", { slotStartUtc: "2026-03-10T04:00:00Z" }],
    ["an unknown court", { courtId: "nope" }],
  ])("AC-2: %s gives 422 invalid_slot", async (_label, change) => {
    const response = await book(app(), "k-invalid", { ...SAM, ...change });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ error: "invalid_slot" });
    expect(count("bookings")).toBe(0);
  });

  test("AC-2: a real slot before the clock gives 422 slot_in_past", async () => {
    const response = await book(app(), "k-past", { ...SAM, slotStartUtc: "2026-02-27T15:00:00Z" });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ error: "slot_in_past" });
  });

  test("a slot starting exactly at the clock instant is bookable", async () => {
    const response = await book(app({ now: "2026-03-10T15:00:00Z" }), "k-now", SAM);
    expect(response.statusCode).toBe(201);
  });

  test("AC-2: a missing Idempotency-Key gives 400 missing_idempotency_key and stores nothing", async () => {
    const response = await book(app(), undefined, SAM);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "missing_idempotency_key" });
    expect(count("idempotency_keys")).toBe(0);
    expect(count("bookings")).toBe(0);
  });

  test.each([
    ["empty", ""],
    ["201 characters", "k".repeat(201)],
    ["a space", "has space"],
    ["non-ASCII", "clé"],
  ])("an Idempotency-Key that is %s gives 400 missing_idempotency_key", async (_label, key) => {
    const instance = app();
    const response = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { authorization: `Bearer ${TOKEN}`, "idempotency-key": key },
      payload: SAM,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "missing_idempotency_key" });
    expect(count("idempotency_keys")).toBe(0);
  });

  test("a repeated Idempotency-Key header gives 400; a single key with a comma is accepted", async () => {
    const instance = app();
    const repeated = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { authorization: `Bearer ${TOKEN}`, "idempotency-key": ["a", "b"] },
      payload: SAM,
    });
    expect(repeated.statusCode).toBe(400);
    expect(repeated.json()).toEqual({ error: "missing_idempotency_key" });

    const comma = await book(instance, "a,b", SAM);
    expect(comma.statusCode).toBe(201);
    const stored = sql().prepare("SELECT key FROM idempotency_keys").all() as Array<{ key: string }>;
    expect(stored.map((row) => row.key)).toEqual(["a,b"]);
  });

  test("a 200-character key is accepted", async () => {
    expect((await book(app(), "k".repeat(200), SAM)).statusCode).toBe(201);
  });

  test.each([
    ["a missing email", { courtId: SAM.courtId, slotStartUtc: SAM.slotStartUtc, name: SAM.name }],
    ["a numeric name", { ...SAM, name: 123 }],
    ["an invalid email", { ...SAM, email: "not-an-email" }],
    ["an impossible date", { ...SAM, slotStartUtc: "2026-02-30T10:00:00Z" }],
    ["a blank name", { ...SAM, name: "   " }],
    ["a 201-character name", { ...SAM, name: "n".repeat(201) }],
    ["an empty court id", { ...SAM, courtId: "" }],
    ["no offset", { ...SAM, slotStartUtc: "2026-03-10T15:00:00" }],
    ["hour 24", { ...SAM, slotStartUtc: "2026-03-10T24:00:00Z" }],
    ["an out-of-range offset", { ...SAM, slotStartUtc: "2026-03-10T15:00:00+24:00" }],
    ["an array body", [SAM]],
  ])("AC-2: %s gives 400 invalid_body without using the key", async (_label, body) => {
    const instance = app();
    const response = await book(instance, "k-bad", body);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_body" });
    expect(count("idempotency_keys")).toBe(0);
    // The key is still free.
    expect((await book(instance, "k-bad", SAM)).statusCode).toBe(201);
  });

  test("malformed JSON, a non-JSON content type and an empty JSON body give 400 invalid_body", async () => {
    const instance = app();
    const base = { authorization: `Bearer ${TOKEN}`, "idempotency-key": "k-raw" };
    const malformed = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { ...base, "content-type": "application/json" },
      payload: "{not json",
    });
    const text = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { ...base, "content-type": "application/xml" },
      payload: "<booking/>",
    });
    const empty = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { ...base, "content-type": "application/json" },
      payload: "",
    });
    for (const response of [malformed, text, empty]) {
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_body" });
    }
    expect(count("idempotency_keys")).toBe(0);
  });

  test("AC-3: closure date by local date and the two fall-back slots", async () => {
    const instance = app();
    const closed = await book(instance, "k-closed", {
      ...SAM,
      courtId: "memorial-park",
      slotStartUtc: "2026-11-22T05:00:00Z",
    });
    expect(closed.statusCode).toBe(422);
    expect(closed.json()).toEqual({ error: "invalid_slot" });
    const open = await book(instance, "k-open", {
      ...SAM,
      courtId: "memorial-park",
      slotStartUtc: "2026-11-22T15:00:00Z",
    });
    expect(open.statusCode).toBe(201);
  });

  test("AC-3: allday-denver's repeated 01:00 hour books as two separate slots", async () => {
    const instance = app({ courtsPath: DST_COURTS_PATH });
    const first = await book(instance, "k-fb1", {
      ...SAM,
      courtId: "allday-denver",
      slotStartUtc: "2026-11-01T07:00:00Z",
    });
    const second = await book(instance, "k-fb2", {
      ...SAM,
      courtId: "allday-denver",
      slotStartUtc: "2026-11-01T08:00:00Z",
    });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ slotStartUtc: "2026-11-01T07:00:00Z" });
    expect(second.json()).toMatchObject({ slotStartUtc: "2026-11-01T08:00:00Z" });
    expect(count("bookings", "status = 'active'")).toBe(2);
  });
});

describe("idempotency", () => {
  test("AC-4: a replay with reordered keys and an extra field is byte-identical", async () => {
    const instance = app();
    const first = await book(instance, "k1", SAM);
    expect(first.statusCode).toBe(201);
    const replay = await book(instance, "k1", undefined, {
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({
        email: SAM.email,
        extra: "ignored",
        name: SAM.name,
        slotStartUtc: SAM.slotStartUtc,
        courtId: SAM.courtId,
      }),
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toBe(first.body);
    expect(count("bookings")).toBe(1);
  });

  test("AC-4: the same instant written with an offset replays", async () => {
    const instance = app();
    const first = await book(instance, "k1", SAM);
    const replay = await book(instance, "k1", { ...SAM, slotStartUtc: "2026-03-10T09:00:00-06:00" });
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toBe(first.body);
  });

  test("AC-4: a replay after closing and rebuilding the app is byte-identical", async () => {
    const before = app();
    const first = await book(before, "k1", SAM);
    await before.close();
    apps.splice(apps.indexOf(before), 1);

    const after = app();
    const replay = await book(after, "k1", SAM);
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toBe(first.body);
    expect(count("bookings")).toBe(1);
  });

  test("AC-5: reusing a key with a different body gives 409 idempotency_key_conflict", async () => {
    const instance = app();
    await book(instance, "k1", SAM);
    const conflict = await book(instance, "k1", { ...SAM, name: "Alex Kim" });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: "idempotency_key_conflict" });
    expect(count("bookings")).toBe(1);
    expect(count("idempotency_keys")).toBe(1);
  });

  test("AC-5: a key that got slot_in_past replays slot_in_past", async () => {
    const instance = app();
    const body = { ...SAM, slotStartUtc: "2026-02-27T15:00:00Z" };
    const first = await book(instance, "k-past", body);
    expect(first.statusCode).toBe(422);
    const replay = await book(instance, "k-past", body);
    expect(replay.statusCode).toBe(422);
    expect(replay.body).toBe(first.body);
    expect(replay.json()).toEqual({ error: "slot_in_past" });
  });

  test("a stored outcome replays even when the slot's state has changed since", async () => {
    // slot_unavailable is stored; after the blocker cancels, the key still replays 409.
    const instance = app();
    const winner = (await book(instance, "k1", SAM)).json() as { bookingId: string };
    const loser = await book(instance, "k2", { ...SAM, name: "Alex Kim" });
    expect(loser.statusCode).toBe(409);
    expect((await cancel(instance, winner.bookingId)).statusCode).toBe(200);
    const replay = await book(instance, "k2", { ...SAM, name: "Alex Kim" });
    expect(replay.statusCode).toBe(409);
    expect(replay.body).toBe(loser.body);
    expect(count("bookings", "status = 'active'")).toBe(0);
  });

  test("AC-6: two inject() calls with different keys race for one slot", async () => {
    const instance = app();
    const [a, b] = await Promise.all([
      book(instance, "race-a", SAM),
      book(instance, "race-b", { ...SAM, name: "Alex Kim" }),
    ]);
    const statuses = [a.statusCode, b.statusCode].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = a.statusCode === 409 ? a : b;
    expect(loser.json()).toEqual({ error: "slot_unavailable" });
    expect(count("bookings", "status = 'active'")).toBe(1);
  });
});

describe("POST /bookings/:bookingId/cancel", () => {
  async function booked(instance: FastifyInstance): Promise<string> {
    const response = await book(instance, "k1", SAM);
    expect(response.statusCode).toBe(201);
    return (response.json() as { bookingId: string }).bookingId;
  }

  function row(id: string) {
    return sql().prepare("SELECT status, cancelled_at FROM bookings WHERE id = ?").get(id) as {
      status: string;
      cancelled_at: string | null;
    };
  }

  test.each([
    ["no body", {}],
    ["{}", { headers: { "content-type": "application/json" }, payload: "{}" }],
    ["an empty application/json body", { headers: { "content-type": "application/json" }, payload: "" }],
    ["a JSON body with fields", { headers: { "content-type": "application/json" }, payload: '{"x":1}' }],
  ])("AC-7: cancels with %s", async (_label, options) => {
    const instance = app();
    const id = await booked(instance);
    const response = await cancel(instance, id, options as Partial<InjectOptions>);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ bookingId: id, status: "cancelled" });
    expect(row(id)).toEqual({ status: "cancelled", cancelled_at: NOW });
  });

  test("AC-7: a second cancel returns the same body and keeps cancelled_at", async () => {
    let clock = "2026-03-02T08:00:00Z";
    const instance = app({ now: () => new Date(clock) });
    const id = await booked(instance);
    const first = await cancel(instance, id);
    clock = "2026-03-03T09:30:00Z";
    const second = await cancel(instance, id);
    expect(second.statusCode).toBe(200);
    expect(second.body).toBe(first.body);
    expect(row(id)).toEqual({ status: "cancelled", cancelled_at: "2026-03-02T08:00:00Z" });
  });

  test("AC-7: an unknown id gives 404 booking_not_found", async () => {
    const instance = app();
    for (const id of ["00000000-0000-4000-8000-000000000000", "not-a-uuid"]) {
      const response = await cancel(instance, id);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "booking_not_found" });
    }
  });

  test("malformed JSON gives 400 invalid_body and leaves the booking active", async () => {
    const instance = app();
    const id = await booked(instance);
    const response = await cancel(instance, id, {
      headers: { "content-type": "application/json" },
      payload: "{oops",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_body" });
    expect(row(id).status).toBe("active");
  });

  test("an unsupported content type gives 400 invalid_body and leaves the booking active", async () => {
    const instance = app();
    const id = await booked(instance);
    const response = await cancel(instance, id, {
      headers: { "content-type": "application/xml" },
      payload: "<x/>",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_body" });
    expect(row(id).status).toBe("active");
  });
});

describe("AC-8: write-then-read with availability", () => {
  test("book, cancel, rebook with a new key, then replay the first key", async () => {
    const instance = app();
    const date = "2026-03-10";
    expect(await availabilityOf(instance, SAM.courtId, date, SAM.slotStartUtc)).toBe(true);

    const first = await book(instance, "k1", SAM);
    expect(first.statusCode).toBe(201);
    const firstId = (first.json() as { bookingId: string }).bookingId;
    expect(await availabilityOf(instance, SAM.courtId, date, SAM.slotStartUtc)).toBe(false);

    expect((await cancel(instance, firstId)).statusCode).toBe(200);
    expect(await availabilityOf(instance, SAM.courtId, date, SAM.slotStartUtc)).toBe(true);

    const again = await book(instance, "k3", SAM);
    expect(again.statusCode).toBe(201);
    const againId = (again.json() as { bookingId: string }).bookingId;
    expect(againId).not.toBe(firstId);
    expect(await availabilityOf(instance, SAM.courtId, date, SAM.slotStartUtc)).toBe(false);

    const replay = await book(instance, "k1", SAM);
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toBe(first.body);
    expect(replay.json()).toMatchObject({ bookingId: firstId, status: "active" });
    expect(
      count("bookings", `court_id = 'northridge-park' AND slot_start_utc = '2026-03-10T15:00:00Z' AND status = 'active'`),
    ).toBe(1);
    expect(count("bookings")).toBe(2);
  });
});

describe("AC-9: authorization", () => {
  const badHeaders: Array<[string, Record<string, string>]> = [
    ["no header", {}],
    ["Bearer wrong", { authorization: "Bearer wrong" }],
    ["Basic t0k3n", { authorization: `Basic ${TOKEN}` }],
  ];

  test.each(badHeaders)("%s gets 401 on both writes and changes nothing", async (_label, headers) => {
    const instance = app();
    const booking = await book(instance, "k1", SAM);
    const id = (booking.json() as { bookingId: string }).bookingId;
    const before = { bookings: count("bookings"), keys: count("idempotency_keys") };

    const write = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { ...headers, "idempotency-key": "k-unauth" },
      payload: { ...SAM, slotStartUtc: "2026-03-10T16:00:00Z" },
    });
    const invalid = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { ...headers, "idempotency-key": "k-unauth2", "content-type": "application/json" },
      payload: "{broken",
    });
    const cancelled = await instance.inject({ method: "POST", url: `/bookings/${id}/cancel`, headers });

    for (const response of [write, invalid, cancelled]) {
      expect(response.statusCode).toBe(401);
      expect(response.headers["www-authenticate"]).toBe("Bearer");
      expect(response.json()).toEqual({ error: "unauthorized" });
    }
    expect({ bookings: count("bookings"), keys: count("idempotency_keys") }).toEqual(before);
    const status = sql().prepare("SELECT status FROM bookings WHERE id = ?").get(id) as { status: string };
    expect(status.status).toBe("active");
  });

  test("an app built with no token rejects every bearer value", async () => {
    const instance = app({ adminToken: null });
    for (const authorization of ["Bearer ", "Bearer anything", `Bearer ${TOKEN}`]) {
      const response = await instance.inject({
        method: "POST",
        url: "/bookings",
        headers: { authorization, "idempotency-key": "k1" },
        payload: SAM,
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers["www-authenticate"]).toBe("Bearer");
      const cancelled = await instance.inject({
        method: "POST",
        url: "/bookings/anything/cancel",
        headers: { authorization },
      });
      expect(cancelled.statusCode).toBe(401);
    }
    expect(count("bookings")).toBe(0);
    expect(count("idempotency_keys")).toBe(0);
  });

  test("a key first sent without auth then books normally", async () => {
    const instance = app();
    const unauth = await instance.inject({
      method: "POST",
      url: "/bookings",
      headers: { "idempotency-key": "k1" },
      payload: SAM,
    });
    expect(unauth.statusCode).toBe(401);
    expect((await book(instance, "k1", SAM)).statusCode).toBe(201);
  });

  test("public routes still answer without a header", async () => {
    const instance = app();
    expect((await instance.inject({ method: "GET", url: "/courts" })).statusCode).toBe(200);
    expect((await instance.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    const availability = await instance.inject({
      method: "GET",
      url: "/courts/northridge-park/availability?date=2026-03-10",
    });
    expect(availability.statusCode).toBe(200);
  });
});

describe("AC-11: storage contract", () => {
  test("book then cancel: every column read back with plain SQL", async () => {
    let clock = NOW;
    const instance = app({ now: () => new Date(clock) });
    const response = await book(instance, "k1", SAM);
    expect(response.statusCode).toBe(201);
    const { bookingId } = response.json() as { bookingId: string };

    const bookingSql =
      "SELECT id, court_id, slot_start_utc, name, email, status, created_at, cancelled_at FROM bookings";
    const booked = sql().prepare(bookingSql).all();
    expect(booked).toEqual([
      {
        id: bookingId,
        court_id: "northridge-park",
        slot_start_utc: "2026-03-10T15:00:00Z",
        name: "Sam Lee",
        email: "sam@example.com",
        status: "active",
        created_at: "2026-03-01T12:00:00Z",
        cancelled_at: null,
      },
    ]);
    expect(bookingId).toMatch(UUID);

    const keys = sql()
      .prepare("SELECT key, request_hash, status_code, response_body, created_at FROM idempotency_keys")
      .all() as Array<Record<string, unknown>>;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({
      key: "k1",
      status_code: 201,
      response_body: response.body,
      created_at: "2026-03-01T12:00:00Z",
    });
    expect(keys[0].request_hash).toMatch(/^[0-9a-f]{64}$/);

    clock = "2026-03-05T18:45:30.750Z";
    expect((await cancel(instance, bookingId)).statusCode).toBe(200);
    const after = sql().prepare(bookingSql).all();
    expect(after).toEqual([
      {
        ...(booked[0] as object),
        status: "cancelled",
        cancelled_at: "2026-03-05T18:45:30Z",
      },
    ]);
    // The idempotency row is untouched by the cancel.
    const keysAfter = sql()
      .prepare("SELECT key, request_hash, status_code, response_body, created_at FROM idempotency_keys")
      .all();
    expect(keysAfter).toEqual(keys);
  });

  test("names and emails are stored exactly as sent", async () => {
    const instance = app();
    const body = { ...SAM, name: "  Zoë  O'Brien ", email: "Sam.Lee+Rally@Example.COM" };
    expect((await book(instance, "k1", body)).statusCode).toBe(201);
    const row = sql().prepare("SELECT name, email FROM bookings").get();
    expect(row).toEqual({ name: body.name, email: body.email });
  });
});

describe("transport edges", () => {
  /** Sends raw header pairs over real HTTP, so repeated headers stay separate lines. */
  async function rawPost(instance: FastifyInstance, headerPairs: string[], body: string) {
    const address =
      instance.server.listening
        ? `http://127.0.0.1:${(instance.server.address() as { port: number }).port}`
        : await instance.listen({ port: 0, host: "127.0.0.1" });
    const { request } = await import("node:http");
    // Raw header arrays get no automatic Host or framing header, so send both.
    const host = new URL(address).host;
    const headers = ["Host", host, ...headerPairs, "Content-Length", String(Buffer.byteLength(body))];
    return new Promise<{ status: number; text: string }>((resolvePromise, reject) => {
      const req = request(`${address}/bookings`, { method: "POST", headers }, (res) => {
        let text = "";
        res.on("data", (chunk) => (text += String(chunk)));
        res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, text }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }

  test("two separate Idempotency-Key header lines give 400 even when each is valid", async () => {
    const instance = app();
    const body = JSON.stringify(SAM);
    const response = await rawPost(
      instance,
      [
        "Authorization", `Bearer ${TOKEN}`,
        "Content-Type", "application/json",
        "Idempotency-Key", "a",
        "idempotency-key", "b",
      ],
      body,
    );
    expect(response.status).toBe(400);
    expect(JSON.parse(response.text)).toEqual({ error: "missing_idempotency_key" });
    expect(count("idempotency_keys")).toBe(0);

    // Control: the same raw transport with one key line books normally.
    const single = await rawPost(
      instance,
      ["Authorization", `Bearer ${TOKEN}`, "Content-Type", "application/json", "Idempotency-Key", "a"],
      body,
    );
    expect(single.status).toBe(201);
  });

  test("an oversized body gives 400 invalid_body on both routes", async () => {
    const instance = app();
    const id = ((await book(instance, "k1", SAM)).json() as { bookingId: string }).bookingId;
    const huge = JSON.stringify({ ...SAM, name: "x".repeat(1_100_000) });
    const tooBig = await book(instance, "k-big", undefined, {
      headers: { "content-type": "application/json" },
      payload: huge,
    });
    expect(tooBig.statusCode).toBe(400);
    expect(tooBig.json()).toEqual({ error: "invalid_body" });
    const cancelBig = await cancel(instance, id, {
      headers: { "content-type": "application/json" },
      payload: huge,
    });
    expect(cancelBig.statusCode).toBe(400);
    expect(cancelBig.json()).toEqual({ error: "invalid_body" });
    expect(count("idempotency_keys")).toBe(1);
    const status = sql().prepare("SELECT status FROM bookings WHERE id = ?").get(id) as { status: string };
    expect(status.status).toBe("active");
  });

  test(
    "a lock held past the busy timeout gives 500 internal_error and leaves the key unused",
    async () => {
      const instance = app();
      await instance.ready();
      const blocker = sql();
      blocker.exec("PRAGMA busy_timeout = 0");
      blocker.exec("BEGIN IMMEDIATE");
      let blocked;
      try {
        blocked = await book(instance, "k-lock", SAM);
      } finally {
        blocker.exec("ROLLBACK");
      }
      expect(blocked.statusCode).toBe(500);
      expect(blocked.json()).toEqual({ error: "internal_error" });
      expect(count("idempotency_keys")).toBe(0);
      expect(count("bookings")).toBe(0);

      const retry = await book(instance, "k-lock", SAM);
      expect(retry.statusCode).toBe(201);
    },
    20_000,
  );
});
