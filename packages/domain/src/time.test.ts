import { describe, expect, test } from "vitest";
import { localDateOf, localParts, parseLocalDate } from "./time.ts";

describe("parseLocalDate", () => {
  test("accepts a real YYYY-MM-DD date", () => {
    expect(parseLocalDate("2026-03-08")).toBe("2026-03-08");
    expect(parseLocalDate("2024-02-29")).toBe("2024-02-29");
    expect(parseLocalDate("2000-02-29")).toBe("2000-02-29");
  });

  test.each([
    ["2026-02-30"],
    ["2026-3-8"],
    ["03/08/2026"],
    ["2026-13-01"],
    ["2026-00-10"],
    ["2026-01-00"],
    ["1900-02-29"],
    ["2026-03-08T00:00:00Z"],
    [" 2026-03-08"],
    [""],
  ])("rejects %j", (text) => {
    expect(parseLocalDate(text)).toBeNull();
  });

  test.each([[undefined], [null], [20260308], [{}]])("rejects non-string %j", (value) => {
    expect(parseLocalDate(value)).toBeNull();
  });

  test("handles years 0000-0099 without Date.UTC's 1900 remapping", () => {
    expect(parseLocalDate("0001-01-01")).toBe("0001-01-01");
    expect(parseLocalDate("0099-12-31")).toBe("0099-12-31");
    expect(parseLocalDate("0000-02-29")).toBe("0000-02-29"); // year 0 is a leap year
    expect(parseLocalDate("0004-02-29")).toBe("0004-02-29");
    expect(parseLocalDate("0001-02-29")).toBeNull();
    expect(parseLocalDate("0100-02-29")).toBeNull();
    expect(parseLocalDate("9999-12-31")).toBe("9999-12-31");
  });
});

describe("localDateOf", () => {
  test("uses the court's local date across local midnight", () => {
    const instant = new Date("2026-03-09T03:00:00Z");
    expect(localDateOf(instant, "America/Denver")).toBe("2026-03-08");
    expect(localDateOf(instant, "America/New_York")).toBe("2026-03-08");
    expect(localDateOf(new Date("2026-11-22T05:00:00Z"), "America/Los_Angeles")).toBe("2026-11-21");
  });

  test("moves to the next local day after local midnight", () => {
    expect(localDateOf(new Date("2026-03-09T07:00:00Z"), "America/Denver")).toBe("2026-03-09");
    expect(localDateOf(new Date("2026-03-09T05:00:00Z"), "America/New_York")).toBe("2026-03-09");
  });
});

describe("localParts", () => {
  test("returns wall-clock fields and the offset", () => {
    // 2026-03-08 is Denver's spring-forward day: 02:00 MST becomes 03:00 MDT at 09:00Z.
    expect(localParts(new Date("2026-03-08T08:00:00Z"), "America/Denver")).toEqual({
      date: "2026-03-08",
      hour: 1,
      minute: 0,
      second: 0,
      offset: "-07:00",
    });
    expect(localParts(new Date("2026-03-08T13:00:00Z"), "America/Denver")).toEqual({
      date: "2026-03-08",
      hour: 7,
      minute: 0,
      second: 0,
      offset: "-06:00",
    });
    expect(localParts(new Date("2026-03-08T16:30:15Z"), "America/Denver")).toEqual({
      date: "2026-03-08",
      hour: 10,
      minute: 30,
      second: 15,
      offset: "-06:00",
    });
  });

  test("reports midnight as hour 0 and a bare GMT as +00:00", () => {
    expect(localParts(new Date("2026-06-01T00:00:00Z"), "UTC")).toEqual({
      date: "2026-06-01",
      hour: 0,
      minute: 0,
      second: 0,
      offset: "+00:00",
    });
  });

  test("handles positive offsets", () => {
    expect(localParts(new Date("2026-06-01T00:00:00Z"), "Pacific/Kiritimati").offset).toBe("+14:00");
    expect(localParts(new Date("2026-06-01T00:00:00Z"), "Asia/Kolkata")).toMatchObject({
      date: "2026-06-01",
      hour: 5,
      minute: 30,
      offset: "+05:30",
    });
  });

  test("recovers ISO year 0000", () => {
    expect(localDateOf(new Date("0000-06-01T12:00:00Z"), "UTC")).toBe("0000-06-01");
    expect(localDateOf(new Date("0050-06-01T12:00:00Z"), "UTC")).toBe("0050-06-01");
  });

  test("throws on an offset with seconds instead of truncating it", () => {
    // Denver used local mean time (UTC-06:59:56) before 1883.
    expect(() => localParts(new Date("1850-06-01T12:00:00Z"), "America/Denver")).toThrow(/offset/);
  });
});
