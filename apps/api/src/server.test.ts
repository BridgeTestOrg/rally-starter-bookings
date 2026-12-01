import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { runServerExpectingExit, startServer } from "./test-support/server-process.ts";
import { makeTempDir, type TempDir } from "./test-support/temp-db.ts";

const SPAWN_TIMEOUT_MS = 20_000;

let temp: TempDir | undefined;
afterEach(() => {
  temp?.cleanup();
  temp = undefined;
});

const court = (id: string, timeZone = "America/New_York") => ({
  id,
  name: id,
  city: "Hoboken",
  timeZone,
  lights: true,
  parking: true,
  opens: "07:00",
  closes: "19:00",
  closures: [],
});

test(
  "a server started in apps/api with RALLY_COURTS_PATH unset serves six courts",
  async () => {
    temp = makeTempDir();
    const server = await startServer({
      RALLY_DB_PATH: temp.dbPath,
      RALLY_COURTS_PATH: undefined,
      DATABASE_URL: "postgres://should-be-removed",
    });
    try {
      const response = await fetch(`${server.baseUrl}/courts`);
      expect(response.status).toBe(200);
      expect(((await response.json()) as unknown[]).length).toBe(6);
    } finally {
      await server.stop();
    }
  },
  SPAWN_TIMEOUT_MS,
);

test.each([
  ["a duplicate id", { courts: [court("dup-court"), court("dup-court")] }, "dup-court"],
  ["an unknown time zone", { courts: [court("mars-court", "Mars/Base")] }, "mars-court"],
])(
  "a courts file with %s stops startup and names the court",
  async (_label, file, id) => {
    temp = makeTempDir();
    const courtsPath = join(temp.dir, "courts.json");
    writeFileSync(courtsPath, JSON.stringify(file));
    const result = await runServerExpectingExit({
      RALLY_DB_PATH: temp.dbPath,
      RALLY_COURTS_PATH: courtsPath,
    });
    expect(result.code).not.toBe(0);
    expect(result.code).not.toBeNull();
    expect(result.stderr).toContain(id);
  },
  SPAWN_TIMEOUT_MS,
);

test.each([
  ["RALLY_DB_PATH", { RALLY_DB_PATH: undefined }],
  ["RALLY_NOW", { RALLY_NOW: "not-a-date" }],
  ["PORT", { PORT: "abc" }],
])(
  "a bad %s stops startup and names it",
  async (name, settings) => {
    temp = makeTempDir();
    const result = await runServerExpectingExit({ RALLY_DB_PATH: temp.dbPath, ...settings });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(name);
  },
  SPAWN_TIMEOUT_MS,
);
