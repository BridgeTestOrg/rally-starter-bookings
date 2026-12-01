import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { type Court, parseCourtsFile, sortCourtsById } from "./courts.ts";

const good = {
  id: "alpha",
  name: "Alpha Park",
  city: "Hoboken",
  timeZone: "America/New_York",
  lights: true,
  parking: false,
  opens: "07:00",
  closes: "22:00",
  closures: ["2026-11-26"],
};

function courtsWith(overrides: Record<string, unknown>): unknown {
  return { courts: [{ ...good, ...overrides }] };
}

describe("parseCourtsFile", () => {
  test("parses the repository's courts file", () => {
    const file = resolve(import.meta.dirname, "../../../data/courts.json");
    const courts = parseCourtsFile(JSON.parse(readFileSync(file, "utf8")));
    expect(courts).toHaveLength(6);
    expect(courts.map((court) => court.id).sort()).toEqual([
      "church-square-park",
      "memorial-park",
      "northridge-park",
      "ocean-park",
      "pier-a-park",
      "redstone-park",
    ]);
  });

  test("returns fresh courts with only the declared fields", () => {
    const [court] = parseCourtsFile(courtsWith({ surface: "concrete" }));
    expect(court).toEqual(good);
    expect(Object.keys(court as Court)).not.toContain("surface");
  });

  test("accepts 00:00 and 24:00 boundaries", () => {
    expect(parseCourtsFile(courtsWith({ opens: "00:00", closes: "24:00" }))[0]).toMatchObject({
      opens: "00:00",
      closes: "24:00",
    });
  });

  test.each([
    [{ courts: "nope" }, /courts/],
    [[], /courts/],
    [null, /courts/],
  ])("rejects a file without a courts array: %j", (json, message) => {
    expect(() => parseCourtsFile(json)).toThrow(message);
  });

  test("names the position when the id is missing", () => {
    expect(() => parseCourtsFile({ courts: [good, { ...good, id: undefined }] })).toThrow(
      /index 1.*"id"/,
    );
  });

  test.each([
    ["name", { name: 7 }],
    ["city", { city: undefined }],
    ["timeZone", { timeZone: "Mars/Base" }],
    ["lights", { lights: "yes" }],
    ["parking", { parking: 1 }],
    ["opens", { opens: "7:00" }],
    ["opens", { opens: "24:30" }],
    ["closes", { closes: "22:60" }],
    ["closes", { closes: "25:00" }],
    ["opens", { opens: "22:00", closes: "22:00" }],
    ["opens", { opens: "23:00", closes: "07:00" }],
    ["closures", { closures: "2026-11-26" }],
    ["closures[1]", { closures: ["2026-11-26", "2026-02-30"] }],
  ])("names the court and field %s", (field, overrides) => {
    expect(() => parseCourtsFile(courtsWith(overrides))).toThrow(
      new RegExp(`"alpha".*"${field.replace(/[[\]]/g, "\\$&")}"`),
    );
  });

  test("rejects a duplicate id", () => {
    expect(() => parseCourtsFile({ courts: [good, { ...good }] })).toThrow(/"alpha".*duplicate/);
  });
});

describe("sortCourtsById", () => {
  test("returns a copy ordered by code unit", () => {
    const input = [{ id: "b" }, { id: "a-2" }, { id: "B" }, { id: "a" }, { id: "é" }];
    const sorted = sortCourtsById(input);
    expect(sorted.map((court) => court.id)).toEqual(["B", "a", "a-2", "b", "é"]);
    expect(input.map((court) => court.id)).toEqual(["b", "a-2", "B", "a", "é"]);
    expect(sorted).not.toBe(input);
  });
});
