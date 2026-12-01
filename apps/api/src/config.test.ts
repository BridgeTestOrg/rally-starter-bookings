import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { fixedClock } from "./clock.ts";
import { loadConfig } from "./config.ts";

const base = { RALLY_DB_PATH: "/tmp/rally/rally.db" };

describe("loadConfig", () => {
  test("applies defaults", () => {
    const config = loadConfig({ ...base });
    expect(config.port).toBe(3000);
    expect(config.dbPath).toBe("/tmp/rally/rally.db");
    expect(config.courtsPath).toBe(resolve(import.meta.dirname, "../../../data/courts.json"));
    expect(config.adminToken).toBeUndefined();
  });

  test("resolves a relative courts path against the working directory", () => {
    expect(loadConfig({ ...base, RALLY_COURTS_PATH: "fixtures/courts.json" }).courtsPath).toBe(
      resolve(process.cwd(), "fixtures/courts.json"),
    );
    expect(loadConfig({ ...base, RALLY_COURTS_PATH: "/abs/courts.json" }).courtsPath).toBe(
      "/abs/courts.json",
    );
  });

  test.each([["0", 0], ["8080", 8080], ["65535", 65535]])("accepts PORT=%s", (value, port) => {
    expect(loadConfig({ ...base, PORT: value }).port).toBe(port);
  });

  test.each([["abc"], [""], ["65536"], ["-1"], ["80.5"], [" 80"], ["1e3"]])(
    "rejects PORT=%j naming PORT",
    (value) => {
      expect(() => loadConfig({ ...base, PORT: value })).toThrow(/PORT/);
    },
  );

  test("requires RALLY_DB_PATH", () => {
    expect(() => loadConfig({})).toThrow(new Error("RALLY_DB_PATH is required"));
    expect(() => loadConfig({ RALLY_DB_PATH: "" })).toThrow(new Error("RALLY_DB_PATH is required"));
  });

  test("keeps the admin token exactly, and treats empty as unset", () => {
    expect(loadConfig({ ...base, RALLY_ADMIN_TOKEN: " t0k3n " }).adminToken).toBe(" t0k3n ");
    expect(loadConfig({ ...base, RALLY_ADMIN_TOKEN: "" }).adminToken).toBeUndefined();
  });

  test.each([
    ["2026-03-08 10:00"],
    ["not-a-date"],
    ["2026-03-08T10:00:00"],
    ["2026-03-08t10:00:00Z"],
    ["2026-03-08T10:00Z"],
    ["2026-03-08T10:00:00.5Z"],
    ["2026-03-08T10:00:00z"],
    ["2026-02-30T10:00:00Z"],
    ["2026-03-08T24:00:00Z"],
    ["2026-03-08T10:60:00Z"],
    ["2026-12-31T23:59:60Z"],
    ["2026-03-08T10:00:00+24:00"],
    ["2026-03-08T10:00:00+05:60"],
    [""],
  ])("rejects RALLY_NOW=%j naming RALLY_NOW without echoing it", (value) => {
    let message = "";
    try {
      loadConfig({ ...base, RALLY_NOW: value });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/RALLY_NOW/);
    if (value !== "") expect(message).not.toContain(value);
  });

  test("RALLY_NOW fixes the clock", async () => {
    const { now } = loadConfig({ ...base, RALLY_NOW: "2026-03-08T10:00:00-06:00" });
    const first = now();
    await delay(50);
    const second = now();
    expect(first.toISOString()).toBe("2026-03-08T16:00:00.000Z");
    expect(second.toISOString()).toBe("2026-03-08T16:00:00.000Z");
    expect(second).not.toBe(first);
  });

  test("without RALLY_NOW the clock moves", async () => {
    const { now } = loadConfig({ ...base });
    const first = now().getTime();
    await delay(50);
    expect(now().getTime()).toBeGreaterThan(first);
  });

  test("reads exactly the five settings and nothing else", () => {
    const read = new Set<string | symbol>();
    const env = new Proxy({ ...base } as NodeJS.ProcessEnv, {
      get(target, name) {
        read.add(name);
        return Reflect.get(target, name);
      },
    });
    loadConfig(env);
    expect([...read].sort()).toEqual(
      ["PORT", "RALLY_ADMIN_TOKEN", "RALLY_COURTS_PATH", "RALLY_DB_PATH", "RALLY_NOW"],
    );
  });
});

describe("fixedClock", () => {
  test.each([
    ["2026-03-08T16:00:00Z", "2026-03-08T16:00:00.000Z"],
    ["2026-03-08T16:00:00.123Z", "2026-03-08T16:00:00.123Z"],
    ["2026-03-08T21:30:00+05:30", "2026-03-08T16:00:00.000Z"],
    ["2024-02-29T00:00:00Z", "2024-02-29T00:00:00.000Z"],
  ])("accepts %s", (input, iso) => {
    expect(fixedClock(input)().toISOString()).toBe(iso);
  });

  test("returns a fresh Date each call", () => {
    const clock = fixedClock("2026-03-08T16:00:00Z");
    const first = clock();
    first.setTime(0);
    expect(clock().toISOString()).toBe("2026-03-08T16:00:00.000Z");
  });
});
