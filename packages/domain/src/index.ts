export const CITIES = ["Highlands Ranch", "Hoboken", "Santa Monica"] as const;

export type City = (typeof CITIES)[number];

export * from "./courts.ts";
export * from "./time.ts";

// RBK-3 slots export

export * from "./report.ts";

