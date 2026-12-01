import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { type AppOptions, buildApp } from "./app.ts";
import { realClock } from "./clock.ts";
import { makeTempDir, type TempDir } from "./test-support/temp-db.ts";

const COURTS_PATH = resolve(import.meta.dirname, "../../../data/courts.json");

let temp: TempDir;
const closers: Array<() => Promise<unknown>> = [];

function options(overrides: Partial<AppOptions> = {}): AppOptions {
  temp ??= makeTempDir();
  return { dbPath: temp.dbPath, courtsPath: COURTS_PATH, now: realClock, ...overrides };
}

function app(overrides: Partial<AppOptions> = {}) {
  const instance = buildApp(options(overrides));
  closers.push(() => instance.close());
  return instance;
}

afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.();
  temp?.cleanup();
  temp = undefined as unknown as TempDir;
});

test("GET /health returns ok", async () => {
  const response = await app().inject({ method: "GET", url: "/health" });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: "ok" });
});

describe("GET /courts", () => {
  test("returns the six courts, public fields only, ordered by id", async () => {
    const response = await app().inject({ method: "GET", url: "/courts" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Array<Record<string, unknown>>;
    expect(body.map((court) => court.id)).toEqual([
      "church-square-park",
      "memorial-park",
      "northridge-park",
      "ocean-park",
      "pier-a-park",
      "redstone-park",
    ]);
    for (const court of body) {
      expect(Object.keys(court).sort()).toEqual(
        ["city", "id", "lights", "name", "parking", "timeZone"],
      );
    }
    expect(body[0]).toEqual({
      id: "church-square-park",
      name: "Church Square Park",
      city: "Hoboken",
      timeZone: "America/New_York",
      lights: false,
      parking: false,
    });
  });

  test("serves a two-court fixture in id order", async () => {
    temp = makeTempDir();
    const fixture = join(temp.dir, "courts.json");
    const court = (id: string) => ({
      id,
      name: `Court ${id}`,
      city: "Hoboken",
      timeZone: "America/New_York",
      lights: true,
      parking: true,
      opens: "08:00",
      closes: "20:00",
      closures: [],
      extra: "ignored",
    });
    writeFileSync(fixture, JSON.stringify({ courts: [court("zeta"), court("alpha")] }));
    const response = await app({ courtsPath: fixture }).inject({ method: "GET", url: "/courts" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      { id: "alpha", name: "Court alpha", city: "Hoboken", timeZone: "America/New_York", lights: true, parking: true },
      { id: "zeta", name: "Court zeta", city: "Hoboken", timeZone: "America/New_York", lights: true, parking: true },
    ]);
  });

  test("returns [] for an empty catalog", async () => {
    temp = makeTempDir();
    const fixture = join(temp.dir, "courts.json");
    writeFileSync(fixture, JSON.stringify({ courts: [] }));
    const response = await app({ courtsPath: fixture }).inject({ method: "GET", url: "/courts" });
    expect(response.json()).toEqual([]);
  });
});

describe("startup failures", () => {
  test("throws on a bad courts file, naming the court", () => {
    temp = makeTempDir();
    const fixture = join(temp.dir, "courts.json");
    writeFileSync(
      fixture,
      JSON.stringify({ courts: [{ id: "x", name: "X", city: "Hoboken", timeZone: "Mars/Base", lights: true, parking: true, opens: "07:00", closes: "19:00", closures: [] }] }),
    );
    expect(() => buildApp(options({ courtsPath: fixture }))).toThrow(/"x".*timeZone/);
  });

  test("throws on a missing courts file", () => {
    expect(() => buildApp(options({ courtsPath: "/nonexistent/courts.json" }))).toThrow(
      /\/nonexistent\/courts\.json/,
    );
  });

  test("throws on a database path whose folder does not exist, naming the path", () => {
    temp = makeTempDir();
    const dbPath = join(temp.dir, "missing", "rally.db");
    expect(() => buildApp(options({ dbPath }))).toThrow(dbPath);
  });
});

describe("storage", () => {
  test("data is kept when the app is rebuilt on the same file", async () => {
    const first = buildApp(options());
    first.db
      .prepare(
        "INSERT INTO bookings (id, court_id, slot_start_utc, name, email, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)",
      )
      .run("b-1", "memorial-park", "2026-03-08T15:00:00Z", "Sam Lee", "sam@example.com", "2026-03-01T00:00:00Z");
    await first.close();

    const second = app();
    const row = second.db.prepare("SELECT id, court_id FROM bookings").get();
    expect(row).toEqual({ id: "b-1", court_id: "memorial-park" });
  });

  test("closing the app closes the database", async () => {
    const instance = buildApp(options());
    await instance.close();
    expect(instance.db.isOpen).toBe(false);
    const reopened = new DatabaseSync(options().dbPath);
    reopened.close();
  });
});
