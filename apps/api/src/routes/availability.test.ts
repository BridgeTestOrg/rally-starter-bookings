import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "../app.ts";
import { fixedClock } from "../clock.ts";
import { makeTempDir, type TempDir } from "../test-support/temp-db.ts";

const COURTS_PATH = resolve(import.meta.dirname, "../../../../data/courts.json");
const DST_COURTS_PATH = resolve(import.meta.dirname, "../test-support/fixtures/courts-dst.json");

type SlotBody = { slotStartUtc: string; slotEndUtc: string; startLocal: string; available: boolean };
type AvailabilityBody = {
  courtId: string;
  date: string;
  timeZone: string;
  closed: boolean;
  slots: SlotBody[];
};

let temp: TempDir | undefined;
const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) await apps.pop()?.close();
  temp?.cleanup();
  temp = undefined;
});

function app(options: { now?: string; courtsPath?: string } = {}): FastifyInstance {
  temp ??= makeTempDir();
  const instance = buildApp({
    dbPath: temp.dbPath,
    courtsPath: options.courtsPath ?? COURTS_PATH,
    now: fixedClock(options.now ?? "2026-01-01T00:00:00Z"),
  });
  apps.push(instance);
  return instance;
}

async function availability(instance: FastifyInstance, courtId: string, date: string) {
  const response = await instance.inject({
    method: "GET",
    url: `/courts/${courtId}/availability?date=${date}`,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as AvailabilityBody;
}

const locals = (body: AvailabilityBody) => body.slots.map((slot) => slot.startLocal);

describe("GET /courts/:courtId/availability", () => {
  test("AC-1: northridge-park on an ordinary day, no auth", async () => {
    const response = await app().inject({
      method: "GET",
      url: "/courts/northridge-park/availability?date=2026-03-10",
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json() as AvailabilityBody;
    expect(Object.keys(body)).toEqual(["courtId", "date", "timeZone", "closed", "slots"]);
    expect(body).toMatchObject({
      courtId: "northridge-park",
      date: "2026-03-10",
      timeZone: "America/Denver",
      closed: false,
    });
    expect(body.slots).toHaveLength(15);
    expect(body.slots[0]?.startLocal).toBe("2026-03-10T07:00:00-06:00");
    expect(body.slots[14]?.startLocal).toBe("2026-03-10T21:00:00-06:00");
    expect(Object.keys(body.slots[0] ?? {})).toEqual([
      "slotStartUtc",
      "slotEndUtc",
      "startLocal",
      "available",
    ]);
  });

  test("AC-1: redstone-park ends with the 18:00 local slot", async () => {
    const body = await availability(app(), "redstone-park", "2026-03-10");
    expect(body.slots.at(-1)?.startLocal).toBe("2026-03-10T18:00:00-06:00");
  });

  test("AC-2: half-hour opening hours", async () => {
    const body = await availability(app({ courtsPath: DST_COURTS_PATH }), "halfhour-denver", "2026-03-10");
    expect(body.slots[0]?.startLocal).toBe("2026-03-10T08:00:00-06:00");
    expect(body.slots.at(-1)?.startLocal).toBe("2026-03-10T20:00:00-06:00");
    expect(body.slots.at(-1)?.slotEndUtc).toBe("2026-03-11T03:00:00Z");
  });

  test("AC-3: the brief's spring-forward example and neighbouring days", async () => {
    const instance = app();
    const springForward = await availability(instance, "northridge-park", "2026-03-08");
    expect(springForward.slots[0]).toEqual({
      slotStartUtc: "2026-03-08T13:00:00Z",
      slotEndUtc: "2026-03-08T14:00:00Z",
      startLocal: "2026-03-08T07:00:00-06:00",
      available: true,
    });
    const before = await availability(instance, "northridge-park", "2026-03-07");
    expect(before.slots[0]?.slotStartUtc).toBe("2026-03-07T14:00:00Z");
    expect(before.slots[0]?.startLocal).toBe("2026-03-07T07:00:00-07:00");
    const fallBack = await availability(instance, "northridge-park", "2026-11-01");
    expect(fallBack.slots[0]?.slotStartUtc).toBe("2026-11-01T14:00:00Z");
    expect(fallBack.slots[0]?.startLocal).toBe("2026-11-01T07:00:00-07:00");
    const pierA = await availability(instance, "pier-a-park", "2026-03-08");
    expect(pierA.slots[0]?.slotStartUtc).toBe("2026-03-08T11:00:00Z");
  });

  test("AC-4: all-day court on both daylight-saving days", async () => {
    const instance = app({ courtsPath: DST_COURTS_PATH });
    const spring = await availability(instance, "allday-denver", "2026-03-08");
    expect(spring.slots).toHaveLength(23);
    expect(locals(spring).some((local) => local.slice(11, 13) === "02")).toBe(false);
    const oneAm = spring.slots.findIndex((slot) => slot.slotStartUtc === "2026-03-08T08:00:00Z");
    expect(spring.slots[oneAm]?.startLocal).toBe("2026-03-08T01:00:00-07:00");
    expect(spring.slots[oneAm + 1]?.slotStartUtc).toBe("2026-03-08T09:00:00Z");
    expect(spring.slots[oneAm + 1]?.startLocal).toBe("2026-03-08T03:00:00-06:00");

    const fall = await availability(instance, "allday-denver", "2026-11-01");
    expect(fall.slots).toHaveLength(25);
    expect(
      fall.slots
        .filter((slot) => slot.startLocal.slice(11, 16) === "01:00")
        .map((slot) => [slot.slotStartUtc, slot.startLocal]),
    ).toEqual([
      ["2026-11-01T07:00:00Z", "2026-11-01T01:00:00-06:00"],
      ["2026-11-01T08:00:00Z", "2026-11-01T01:00:00-07:00"],
    ]);
  });

  test("AC-5: closure by local date", async () => {
    const instance = app();
    const closed = await availability(instance, "memorial-park", "2026-11-21");
    expect(closed.closed).toBe(true);
    expect(closed.slots).toEqual([]);
    const open = await availability(instance, "memorial-park", "2026-11-22");
    expect(open.closed).toBe(false);
    expect(open.slots.length).toBeGreaterThan(0);
    const fixture = await availability(app({ courtsPath: DST_COURTS_PATH }), "closure-la", "2026-11-21");
    expect(fixture).toMatchObject({ closed: true, slots: [] });
  });

  test("AC-6: slots starting before now are unavailable; a slot starting now is available", async () => {
    const body = await availability(app({ now: "2026-03-10T16:00:00Z" }), "northridge-park", "2026-03-10");
    const byLocal = new Map(body.slots.map((slot) => [slot.startLocal.slice(11, 16), slot.available]));
    expect(byLocal.get("07:00")).toBe(false);
    expect(byLocal.get("08:00")).toBe(false);
    expect(byLocal.get("09:00")).toBe(false);
    expect(byLocal.get("10:00")).toBe(true);
    for (const slot of body.slots.slice(3)) expect(slot.available).toBe(true);
  });

  test("AC-7: an active booking makes a slot unavailable; a cancelled one does not", async () => {
    const instance = app();
    await instance.ready();
    const db = new DatabaseSync((temp as TempDir).dbPath);
    try {
      const insert = db.prepare(
        "INSERT INTO bookings (id, court_id, slot_start_utc, name, email, status, created_at, cancelled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      insert.run(crypto.randomUUID(), "northridge-park", "2026-03-12T18:00:00Z", "Sam Lee", "sam@example.com", "active", "2026-01-01T00:00:00Z", null);
      insert.run(crypto.randomUUID(), "northridge-park", "2026-03-12T19:00:00Z", "Ana Ruiz", "ana@example.com", "cancelled", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
      // Another court's active booking at the same instant does not count.
      insert.run(crypto.randomUUID(), "redstone-park", "2026-03-12T20:00:00Z", "Lee Sam", "lee@example.com", "active", "2026-01-01T00:00:00Z", null);
    } finally {
      db.close();
    }
    const body = await availability(instance, "northridge-park", "2026-03-12");
    const bySlot = new Map(body.slots.map((slot) => [slot.slotStartUtc, slot]));
    expect(bySlot.get("2026-03-12T18:00:00Z")).toMatchObject({
      startLocal: "2026-03-12T12:00:00-06:00",
      available: false,
    });
    expect(bySlot.get("2026-03-12T19:00:00Z")).toMatchObject({
      startLocal: "2026-03-12T13:00:00-06:00",
      available: true,
    });
    expect(bySlot.get("2026-03-12T20:00:00Z")?.available).toBe(true);
    expect(body.slots.filter((slot) => !slot.available)).toHaveLength(1);
  });

  test.each([
    ["/courts/nope/availability?date=2026-03-10"],
    ["/courts/nope/availability?date=bad"],
    ["/courts/nope/availability"],
  ])("AC-8: unknown court gives 404 court_not_found (%s)", async (url) => {
    const response = await app().inject({ method: "GET", url });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "court_not_found" });
  });

  test.each([
    ["missing", ""],
    ["empty", "?date="],
    ["2026-3-8", "?date=2026-3-8"],
    ["2026-02-30", "?date=2026-02-30"],
    ["03/08/2026", "?date=03%2F08%2F2026"],
    ["repeated", "?date=2026-03-10&date=2026-03-10"],
  ])("AC-8: a %s date gives 400 invalid_date", async (_label, query) => {
    const response = await app().inject({
      method: "GET",
      url: `/courts/northridge-park/availability${query}`,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_date" });
  });
});
