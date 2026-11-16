import { expect, test } from "vitest";
import { CITIES } from "./index.ts";

test("lists Rally's three cities in name order", () => {
  expect(CITIES).toEqual([...CITIES].sort());
  expect(CITIES).toHaveLength(3);
});
