import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "../app.ts";
import { realClock } from "../clock.ts";
import { makeTempDir, type TempDir } from "../test-support/temp-db.ts";

const COURTS_PATH = resolve(import.meta.dirname, "../../../../data/courts.json");
const TOKEN = "report-admin-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };

let temp: TempDir;
let app: FastifyInstance;

function start(courtsPath = COURTS_PATH): FastifyInstance {
  app = buildApp({ dbPath: temp.dbPath, courtsPath, now: realClock, adminToken: TOKEN });
  return app;
}

/** Seeds one row exactly as the storage contract describes it. */
function seed(
  courtId: string,
  slotStartUtc: string,
  status: "active" | "cancelled" = "active",
): string {
  const id = randomUUID();
  app.db
    .prepare(
      `INSERT INTO bookings (id, court_id, slot_start_utc, name, email, status, created_at, cancelled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      courtId,
      slotStartUtc,
      "Sam Lee",
      "sam@example.com",
      status,
      "2026-03-01T12:00:00Z",
      status === "cancelled" ? "2026-03-02T12:00:00Z" : null,
    );
  return id;
}

function rowCount(): number {
  return (app.db.prepare("SELECT count(*) AS n FROM bookings").get() as { n: number }).n;
}

function report(date: string | undefined, headers: Record<string, string> = AUTH) {
  const url = date === undefined ? "/reports/daily" : `/reports/daily?date=${date}`;
  return app.inject({ method: "GET", url, headers });
}

/** A courts file holding one court per [id, city, timeZone]. */
function courtsFixture(courts: Array<[string, string, string]>): string {
  const path = join(temp.dir, "courts.json");
  const entries = courts.map(([id, city, timeZone]) => ({
    id,
    name: `Court ${id}`,
    city,
    timeZone,
    lights: true,
    parking: true,
    opens: "07:00",
    closes: "22:00",
    closures: [],
  }));
  writeFileSync(path, JSON.stringify({ courts: entries }));
  return path;
}

function seedAc1(): void {
  seed("northridge-park", "2026-03-09T03:00:00Z", "active");
  seed("northridge-park", "2026-03-08T15:00:00Z", "cancelled");
  seed("ocean-park", "2026-03-08T17:00:00Z", "active");
  seed("pier-a-park", "2026-03-09T01:00:00Z", "active");
  seed("memorial-park", "2026-03-09T04:00:00Z", "active");
}

const ZEROS = [
  { city: "Highlands Ranch", active: 0, cancelled: 0 },
  { city: "Hoboken", active: 0, cancelled: 0 },
  { city: "Santa Monica", active: 0, cancelled: 0 },
];

beforeEach(() => {
  temp = makeTempDir();
});

afterEach(async () => {
  await app?.close();
  app = undefined as unknown as FastifyInstance;
  temp.cleanup();
});

describe("GET /reports/daily counts", () => {
  test("counts each booking on its court's local date (AC-1)", async () => {
    start();
    seedAc1();

    const response = await report("2026-03-08");
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(
      JSON.stringify({
        date: "2026-03-08",
        cities: [
          { city: "Highlands Ranch", active: 1, cancelled: 1 },
          { city: "Hoboken", active: 1, cancelled: 0 },
          { city: "Santa Monica", active: 2, cancelled: 0 },
        ],
      }),
    );

    const nextDay = await report("2026-03-09");
    expect(nextDay.statusCode).toBe(200);
    expect(nextDay.json()).toEqual({ date: "2026-03-09", cities: ZEROS });
  });

  test("reflects a status change and a replacement booking (AC-2)", async () => {
    start();
    seedAc1();
    app.db
      .prepare(
        "UPDATE bookings SET status = 'cancelled', cancelled_at = ? WHERE court_id = ? AND slot_start_utc = ? AND status = 'active'",
      )
      .run("2026-03-05T12:00:00Z", "northridge-park", "2026-03-09T03:00:00Z");
    seed("northridge-park", "2026-03-09T03:00:00Z", "active");

    const response = await report("2026-03-08");
    expect(response.statusCode).toBe(200);
    expect(response.json().cities[0]).toEqual({
      city: "Highlands Ranch",
      active: 1,
      cancelled: 2,
    });
  });

  test("returns every city with zeros on an empty date (AC-4)", async () => {
    start();
    const response = await report("2026-07-04");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ date: "2026-07-04", cities: ZEROS });
  });

  test("uses only the configured courts file's cities (AC-4)", async () => {
    start(
      courtsFixture([
        ["zeta-court", "Zeta", "America/Chicago"],
        ["alpha-court", "Alpha", "Europe/Paris"],
      ]),
    );
    seed("alpha-court", "2026-03-08T22:30:00Z"); // 23:30 in Paris
    seed("ocean-park", "2026-03-08T17:00:00Z"); // not in this catalog

    const response = await report("2026-03-08");
    expect(response.json()).toEqual({
      date: "2026-03-08",
      cities: [
        { city: "Alpha", active: 1, cancelled: 0 },
        { city: "Zeta", active: 0, cancelled: 0 },
      ],
    });
  });

  test("ignores a row for an unknown court id", async () => {
    start();
    seed("gone-park", "2026-03-08T17:00:00Z");
    const response = await report("2026-03-08");
    expect(response.json()).toEqual({ date: "2026-03-08", cities: ZEROS });
  });

  test("orders cities by code unit, not locale", async () => {
    start(
      courtsFixture([
        ["z", "Zeta", "UTC"],
        ["l", "alpha", "UTC"],
        ["a", "Alpha", "UTC"],
      ]),
    );
    const response = await report("2026-03-08");
    expect(response.json().cities.map((c: { city: string }) => c.city)).toEqual([
      "Alpha",
      "Zeta",
      "alpha",
    ]);
  });

  test("counts slots at both edges of the query window in far-offset zones", async () => {
    start(
      courtsFixture([
        ["east", "East", "Etc/GMT-14"], // UTC+14
        ["west", "West", "Etc/GMT+12"], // UTC-12
      ]),
    );
    seed("east", "2026-03-07T10:00:00Z"); // 00:00 on 03-08 at +14
    seed("east", "2026-03-07T09:59:59Z"); // 23:59:59 on 03-07 at +14
    seed("west", "2026-03-09T11:59:59Z"); // 23:59:59 on 03-08 at -12
    seed("west", "2026-03-09T12:00:00Z"); // 00:00 on 03-09 at -12

    const response = await report("2026-03-08");
    expect(response.json().cities).toEqual([
      { city: "East", active: 1, cancelled: 0 },
      { city: "West", active: 1, cancelled: 0 },
    ]);
  });
});

describe("GET /reports/daily at the ends of the date range", () => {
  function edgeApp(): void {
    start(
      courtsFixture([
        ["utc", "Utc", "UTC"],
        ["east", "East", "Etc/GMT-14"],
        ["west", "West", "Etc/GMT+12"],
      ]),
    );
  }

  test("reports 0000-01-01", async () => {
    edgeApp();
    seed("utc", "0000-01-01T00:00:00Z");
    seed("east", "0000-01-01T09:00:00Z"); // 23:00 on 0000-01-01
    seed("west", "0000-01-01T13:00:00Z"); // 01:00 on 0000-01-01

    const response = await report("0000-01-01");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      date: "0000-01-01",
      cities: [
        { city: "East", active: 1, cancelled: 0 },
        { city: "Utc", active: 1, cancelled: 0 },
        { city: "West", active: 1, cancelled: 0 },
      ],
    });
  });

  test("reports 0099-12-31 without remapping the year to 1999", async () => {
    edgeApp();
    seed("utc", "0099-12-31T12:00:00Z");
    seed("west", "0100-01-01T11:00:00Z"); // 23:00 on 0099-12-31
    seed("utc", "1999-12-31T12:00:00Z"); // must not count

    const response = await report("0099-12-31");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      date: "0099-12-31",
      cities: [
        { city: "East", active: 0, cancelled: 0 },
        { city: "Utc", active: 1, cancelled: 0 },
        { city: "West", active: 1, cancelled: 0 },
      ],
    });
  });

  test("reports 9999-12-31, including its last storable second", async () => {
    edgeApp();
    seed("utc", "9999-12-31T23:59:59Z");
    seed("east", "9999-12-31T09:00:00Z"); // 23:00 on 9999-12-31
    seed("west", "9999-12-31T12:00:00Z"); // 00:00 on 9999-12-31

    const response = await report("9999-12-31");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      date: "9999-12-31",
      cities: [
        { city: "East", active: 1, cancelled: 0 },
        { city: "Utc", active: 1, cancelled: 0 },
        { city: "West", active: 1, cancelled: 0 },
      ],
    });
  });
});

describe("GET /reports/daily auth and date errors (AC-5)", () => {
  test.each([
    ["no header", {}],
    ["a wrong token", { authorization: "Bearer wrong" }],
    ["Basic credentials", { authorization: `Basic ${TOKEN}` }],
  ])("returns 401 with %s", async (_label, headers: Record<string, string>) => {
    start();
    seedAc1();
    const before = rowCount();
    const response = await report("2026-03-08", headers);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
    expect(rowCount()).toBe(before);
  });

  test("returns 401, not 400, for a bad date without auth", async () => {
    start();
    const response = await report("bad", {});
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
  });

  test("returns 401 when no admin token is configured", async () => {
    app = buildApp({ dbPath: temp.dbPath, courtsPath: COURTS_PATH, now: realClock });
    const response = await report("2026-03-08");
    expect(response.statusCode).toBe(401);
  });

  test.each([[undefined], ["2026-3-8"], ["2026-02-30"], [""], ["bad"]])(
    "returns 400 invalid_date for date=%s",
    async (date) => {
      start();
      seedAc1();
      const before = rowCount();
      const response = await report(date);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_date" });
      expect(rowCount()).toBe(before);
    },
  );

  test("returns 400 invalid_date for a repeated date parameter", async () => {
    start();
    const response = await app.inject({
      method: "GET",
      url: "/reports/daily?date=2026-03-08&date=2026-03-09",
      headers: AUTH,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_date" });
  });

  test("leaves the public routes public", async () => {
    start();
    expect((await app.inject({ method: "GET", url: "/courts" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
  });
});
