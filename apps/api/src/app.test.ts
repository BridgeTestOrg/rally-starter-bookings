import { afterAll, expect, test } from "vitest";
import { buildApp } from "./app.ts";

const app = buildApp();
afterAll(() => app.close());

test("GET /health returns ok", async () => {
  const response = await app.inject({ method: "GET", url: "/health" });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: "ok" });
});
