import { describe, expect, test } from "vitest";
import type { Court } from "./courts.ts";
import { findSlot, formatLocalIso, isClosedOn, isPast, type Slot, slotsForDate } from "./slots.ts";

function court(overrides: Partial<Court> = {}): Court {
  return {
    id: "test-court",
    name: "Test Court",
    city: "Highlands Ranch",
    timeZone: "America/Denver",
    lights: true,
    parking: true,
    opens: "07:00",
    closes: "22:00",
    closures: [],
    ...overrides,
  };
}

const allDayDenver = court({ id: "allday-denver", opens: "00:00", closes: "24:00" });
const halfHourDenver = court({ id: "halfhour-denver", opens: "07:30", closes: "21:30" });
const memorial = court({
  id: "memorial-park",
  timeZone: "America/Los_Angeles",
  closures: ["2026-11-21"],
});

const starts = (slots: Slot[]) => slots.map((slot) => slot.startLocal);
const utc = (slots: Slot[]) => slots.map((slot) => slot.startUtc.toISOString());

describe("formatLocalIso", () => {
  test("writes the local time with seconds and a signed offset", () => {
    expect(formatLocalIso(new Date("2026-03-08T13:00:00Z"), "America/Denver")).toBe(
      "2026-03-08T07:00:00-06:00",
    );
  });

  test("writes a zero offset as +00:00, never Z", () => {
    expect(formatLocalIso(new Date("2026-03-08T13:05:09Z"), "UTC")).toBe(
      "2026-03-08T13:05:09+00:00",
    );
  });
});

describe("isClosedOn", () => {
  test("is true only on a listed local date", () => {
    expect(isClosedOn(memorial, "2026-11-21")).toBe(true);
    expect(isClosedOn(memorial, "2026-11-22")).toBe(false);
  });
});

describe("slotsForDate", () => {
  test("an ordinary day has hourly slots from opening to the last that ends by closing", () => {
    const slots = slotsForDate(court(), "2026-03-10");
    expect(slots).toHaveLength(15);
    expect(slots[0]?.startLocal).toBe("2026-03-10T07:00:00-06:00");
    expect(slots[14]?.startLocal).toBe("2026-03-10T21:00:00-06:00");
    for (const slot of slots) {
      expect(slot.endUtc.getTime() - slot.startUtc.getTime()).toBe(3_600_000);
    }
  });

  test("half-hour hours: first slot 08:00, last 20:00, none ends after 21:30", () => {
    const slots = slotsForDate(halfHourDenver, "2026-03-10");
    expect(slots[0]?.startLocal).toBe("2026-03-10T08:00:00-06:00");
    expect(slots[slots.length - 1]?.startLocal).toBe("2026-03-10T20:00:00-06:00");
    expect(slots).toHaveLength(13);
  });

  test("spring forward: 23 slots, no local 02:00, 01:00 is followed by 03:00", () => {
    const slots = slotsForDate(allDayDenver, "2026-03-08");
    expect(slots).toHaveLength(23);
    expect(starts(slots).some((local) => local.slice(11, 13) === "02")).toBe(false);
    const oneAm = slots.findIndex((slot) => slot.startLocal === "2026-03-08T01:00:00-07:00");
    expect(slots[oneAm]?.startUtc.toISOString()).toBe("2026-03-08T08:00:00.000Z");
    expect(slots[oneAm + 1]?.startLocal).toBe("2026-03-08T03:00:00-06:00");
    expect(slots[oneAm + 1]?.startUtc.toISOString()).toBe("2026-03-08T09:00:00.000Z");
  });

  test("fall back: 25 slots with two distinct 01:00 starts", () => {
    const slots = slotsForDate(allDayDenver, "2026-11-01");
    expect(slots).toHaveLength(25);
    const oneAm = slots.filter((slot) => slot.startLocal.slice(11, 16) === "01:00");
    expect(oneAm.map((slot) => [slot.startUtc.toISOString(), slot.startLocal])).toEqual([
      ["2026-11-01T07:00:00.000Z", "2026-11-01T01:00:00-06:00"],
      ["2026-11-01T08:00:00.000Z", "2026-11-01T01:00:00-07:00"],
    ]);
  });

  test("24:00 closing: the last slot ends at the next local midnight", () => {
    const slots = slotsForDate(allDayDenver, "2026-03-10");
    expect(slots).toHaveLength(24);
    expect(slots[23]?.startLocal).toBe("2026-03-10T23:00:00-06:00");
    expect(slots[23]?.endUtc.toISOString()).toBe("2026-03-11T06:00:00.000Z");
  });

  test("slots are in ascending UTC order", () => {
    for (const date of ["2026-03-08", "2026-11-01", "2026-03-10"]) {
      const times = slotsForDate(allDayDenver, date).map((slot) => slot.startUtc.getTime());
      expect(times).toEqual([...times].sort((a, b) => a - b));
    }
  });

  test("fall back: a start at closing never qualifies even when its end's wall time does", () => {
    // Closing at 01:00: the second 01:00 (MST) would end at 02:00 MST, but the
    // first 01:00 (MDT) ends at 01:00 MST, wall time equal to closing.
    const slots = slotsForDate(court({ opens: "00:00", closes: "01:00" }), "2026-11-01");
    expect(starts(slots)).toEqual(["2026-11-01T00:00:00-06:00"]);
  });

  test("fall back: both repeated starts qualify when they end by closing", () => {
    const slots = slotsForDate(court({ opens: "01:00", closes: "02:00" }), "2026-11-01");
    expect(starts(slots)).toEqual(["2026-11-01T01:00:00-06:00", "2026-11-01T01:00:00-07:00"]);
  });

  test("a closure date returns no slots; the next day has slots", () => {
    expect(slotsForDate(memorial, "2026-11-21")).toEqual([]);
    expect(slotsForDate(memorial, "2026-11-22").length).toBeGreaterThan(0);
  });

  test("New York and Los Angeles spring forward in their own zones", () => {
    const pierA = court({ timeZone: "America/New_York" });
    expect(utc(slotsForDate(pierA, "2026-03-08"))[0]).toBe("2026-03-08T11:00:00.000Z");
    expect(utc(slotsForDate(memorial, "2026-03-08"))[0]).toBe("2026-03-08T14:00:00.000Z");
  });

  test("years 0000-0099 are not read as 1900-1999", () => {
    const slots = slotsForDate(court({ timeZone: "UTC" }), "0050-06-15");
    expect(slots[0]?.startLocal).toBe("0050-06-15T07:00:00+00:00");
  });
});

describe("findSlot", () => {
  test("finds the slot with exactly the same instant", () => {
    const slot = findSlot(court(), new Date("2026-03-08T13:00:00Z"));
    expect(slot?.startLocal).toBe("2026-03-08T07:00:00-06:00");
  });

  test("returns undefined for an instant that is not a slot start", () => {
    expect(findSlot(court(), new Date("2026-03-08T13:00:00.001Z"))).toBeUndefined();
    expect(findSlot(court(), new Date("2026-03-08T13:30:00Z"))).toBeUndefined();
    expect(findSlot(court(), new Date(Number.NaN))).toBeUndefined();
  });

  test("uses the court's local date: 21:00 on a closure day is not a slot", () => {
    expect(findSlot(memorial, new Date("2026-11-22T05:00:00Z"))).toBeUndefined();
    expect(findSlot(memorial, new Date("2026-11-23T05:00:00Z"))?.startLocal).toBe(
      "2026-11-22T21:00:00-08:00",
    );
  });
});

describe("isPast", () => {
  const [slot] = slotsForDate(court(), "2026-03-10") as [Slot];

  test("a slot starting before now is past", () => {
    expect(isPast(slot, new Date(slot.startUtc.getTime() + 1))).toBe(true);
  });

  test("a slot starting exactly at now, or later, is not past", () => {
    expect(isPast(slot, new Date(slot.startUtc.getTime()))).toBe(false);
    expect(isPast(slot, new Date(slot.startUtc.getTime() - 1))).toBe(false);
  });
});
