export const CITIES = ["Highlands Ranch", "Hoboken", "Santa Monica"] as const;

export type City = (typeof CITIES)[number];

export * from "./courts.ts";
export * from "./time.ts";

export * from "./slots.ts";

export * from "./report.ts";

