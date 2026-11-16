export const CITIES = ["Highlands Ranch", "Hoboken", "Santa Monica"] as const;

export type City = (typeof CITIES)[number];
