import { describe, expect, test } from "vitest";
import type { Court } from "./courts.ts";
import { type ReportBooking, dailyCityCounts } from "./report.ts";
import { localDateOf } from "./time.ts";

function court(id: string, city: string, timeZone: string): Court {
  return {
    id,
    name: `Court ${id}`,
    city,
    timeZone,
    lights: true,
    parking: true,
    opens: "07:00",
    closes: "22:00",
    closures: [],
  };
}

const COURTS: Court[] = [
  court("church-square-park", "Hoboken", "America/New_York"),
  court("memorial-park", "Santa Monica", "America/Los_Angeles"),
  court("northridge-park", "Highlands Ranch", "America/Denver"),
  court("ocean-park", "Santa Monica", "America/Los_Angeles"),
  court("pier-a-park", "Hoboken", "America/New_York"),
  court("redstone-park", "Highlands Ranch", "America/Denver"),
];

function booking(
  courtId: string,
  slotStartUtc: string,
  status: ReportBooking["status"] = "active",
): ReportBooking {
  return { courtId, slotStartUtc, status };
}

const ZEROS = [
  { city: "Highlands Ranch", active: 0, cancelled: 0 },
  { city: "Hoboken", active: 0, cancelled: 0 },
  { city: "Santa Monica", active: 0, cancelled: 0 },
];

describe("dailyCityCounts", () => {
  test("counts a Denver evening slot on its local date, not its UTC date (AC-3)", () => {
    const rows = [booking("northridge-park", "2026-03-09T03:00:00Z")];
    expect(dailyCityCounts(COURTS, rows, "2026-03-08")).toEqual([
      { city: "Highlands Ranch", active: 1, cancelled: 0 },
      { city: "Hoboken", active: 0, cancelled: 0 },
      { city: "Santa Monica", active: 0, cancelled: 0 },
    ]);
    expect(dailyCityCounts(COURTS, rows, "2026-03-09")).toEqual(ZEROS);
  });

  test("ignores a booking for an unknown court (AC-3)", () => {
    const rows = [booking("gone-park", "2026-03-08T17:00:00Z")];
    expect(dailyCityCounts(COURTS, rows, "2026-03-08")).toEqual(ZEROS);
  });

  test("orders cities by code unit: Alpha, Zeta, alpha (AC-3)", () => {
    const courts = [
      court("z", "Zeta", "UTC"),
      court("a", "Alpha", "UTC"),
      court("l", "alpha", "UTC"),
    ];
    expect(dailyCityCounts(courts, [], "2026-03-08").map((c) => c.city)).toEqual([
      "Alpha",
      "Zeta",
      "alpha",
    ]);
  });

  test("counts the AC-1 rows by current status and local date", () => {
    const rows = [
      booking("northridge-park", "2026-03-09T03:00:00Z", "active"),
      booking("northridge-park", "2026-03-08T15:00:00Z", "cancelled"),
      booking("ocean-park", "2026-03-08T17:00:00Z", "active"),
      booking("pier-a-park", "2026-03-09T01:00:00Z", "active"),
      booking("memorial-park", "2026-03-09T04:00:00Z", "active"),
    ];
    expect(dailyCityCounts(COURTS, rows, "2026-03-08")).toEqual([
      { city: "Highlands Ranch", active: 1, cancelled: 1 },
      { city: "Hoboken", active: 1, cancelled: 0 },
      { city: "Santa Monica", active: 2, cancelled: 0 },
    ]);
    expect(dailyCityCounts(COURTS, rows, "2026-03-09")).toEqual(ZEROS);
  });

  test("counts a cancelled row and its replacement active row separately", () => {
    const rows = [
      booking("northridge-park", "2026-03-09T03:00:00Z", "cancelled"),
      booking("northridge-park", "2026-03-09T03:00:00Z", "active"),
    ];
    expect(dailyCityCounts(COURTS, rows, "2026-03-08")[0]).toEqual({
      city: "Highlands Ranch",
      active: 1,
      cancelled: 1,
    });
  });

  test("counts both edges of a local day and nothing outside it", () => {
    const rows = [
      booking("pier-a-park", "2026-03-08T04:59:59Z"), // 23:59:59 on 03-07 in New York
      booking("pier-a-park", "2026-03-08T05:00:00Z"), // 00:00 on 03-08
      booking("pier-a-park", "2026-03-09T03:59:59Z"), // 23:59:59 on 03-08 (EDT from 03-08)
      booking("pier-a-park", "2026-03-09T04:00:00Z"), // 00:00 on 03-09
    ];
    expect(dailyCityCounts(COURTS, rows, "2026-03-08")[1]).toEqual({
      city: "Hoboken",
      active: 2,
      cancelled: 0,
    });
  });

  test("returns an empty list for an empty catalog, and does not change its inputs", () => {
    expect(dailyCityCounts([], [booking("ocean-park", "2026-03-08T17:00:00Z")], "2026-03-08"))
      .toEqual([]);
    const courts = [court("b", "B", "UTC"), court("a", "A", "UTC")];
    const rows = [booking("a", "2026-03-08T12:00:00Z")];
    const courtsCopy = structuredClone(courts);
    const rowsCopy = structuredClone(rows);
    dailyCityCounts(courts, rows, "2026-03-08");
    expect(courts).toEqual(courtsCopy);
    expect(rows).toEqual(rowsCopy);
  });

  test("reads a one-pass iterable of rows", () => {
    function* rows(): Generator<ReportBooking> {
      yield booking("ocean-park", "2026-03-08T17:00:00Z");
      yield booking("memorial-park", "2026-03-08T18:00:00Z", "cancelled");
    }
    expect(dailyCityCounts(COURTS, rows(), "2026-03-08")[2]).toEqual({
      city: "Santa Monica",
      active: 1,
      cancelled: 1,
    });
  });

  test("dates a slot whose zone used a seconds-level historical offset", () => {
    // Denver used local mean time (-06:59:56) before 1883.
    const instant = "1800-01-01T12:00:00Z";
    expect(() => localDateOf(new Date(instant), "America/Denver")).toThrow(RangeError);
    const rows = [booking("northridge-park", instant)];
    expect(dailyCityCounts(COURTS, rows, "1800-01-01")[0].active).toBe(1);
    expect(dailyCityCounts(COURTS, rows, "1799-12-31")[0].active).toBe(0);
  });

  test("treats a slot whose local date is before year 0000 as no match", () => {
    const rows = [booking("z", "0000-01-01T00:00:00Z")];
    const courts = [court("z", "Zone", "Etc/GMT+5")];
    expect(dailyCityCounts(courts, rows, "0000-01-01")).toEqual([
      { city: "Zone", active: 0, cancelled: 0 },
    ]);
    expect(dailyCityCounts([court("u", "U", "UTC")], [booking("u", "0000-01-01T00:00:00Z")], "0000-01-01"))
      .toEqual([{ city: "U", active: 1, cancelled: 0 }]);
  });
});
