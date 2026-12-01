import { resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import { realClock } from "./clock.ts";
import { registerErrorHandling, sendError } from "./errors.ts";
import { makeTempDir, type TempDir } from "./test-support/temp-db.ts";

const COURTS_PATH = resolve(import.meta.dirname, "../../../data/courts.json");

let temp: TempDir | undefined;
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  temp?.cleanup();
  temp = undefined;
});

/** The real app, plus test-only routes registered before it is ready. */
function realApp(): FastifyInstance {
  temp = makeTempDir();
  app = buildApp({ dbPath: temp.dbPath, courtsPath: COURTS_PATH, now: realClock });
  return app;
}

describe("error envelope", () => {
  test("unknown route is 404 not_found", async () => {
    const response = await realApp().inject({ method: "GET", url: "/nope" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "not_found" });
  });

  test("malformed and empty JSON bodies are 400 invalid_body", async () => {
    const instance = realApp();
    instance.post("/echo", async (request) => request.body);
    const malformed = await instance.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: "invalid_body" });

    const empty = await instance.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: "",
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toEqual({ error: "invalid_body" });
  });

  test("a throwing route is 500 internal_error with no error text", async () => {
    const instance = realApp();
    instance.get("/boom", async () => {
      throw new SyntaxError("secret detail");
    });
    const response = await instance.inject({ method: "GET", url: "/boom" });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: "internal_error" });
    expect(response.body).not.toContain("secret");
  });

  test("validation errors map by context, with no type coercion", async () => {
    const instance = realApp();
    instance.post(
      "/validated",
      {
        schema: {
          body: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
          querystring: { type: "object", properties: { date: { type: "string", pattern: "^\\d{4}$" } } },
          headers: { type: "object", required: ["idempotency-key"] },
          params: { type: "object" },
        },
      },
      async () => ({ ok: true }),
    );
    const send = (url: string, headers: Record<string, string>, payload: unknown) =>
      instance.inject({ method: "POST", url, headers, payload: JSON.stringify(payload) });
    const json = { "content-type": "application/json" };
    const keyed = { ...json, "idempotency-key": "k" };

    expect((await send("/validated", keyed, { name: "x" })).json()).toEqual({ ok: true });
    expect((await send("/validated", keyed, { name: 5 })).json()).toEqual({ error: "invalid_body" });
    expect((await send("/validated?date=x", keyed, { name: "x" })).json()).toEqual({
      error: "invalid_date",
    });
    const missingKey = await send("/validated", json, { name: "x" });
    expect(missingKey.statusCode).toBe(400);
    expect(missingKey.json()).toEqual({ error: "missing_idempotency_key" });
  });

  test("GET /health still returns ok", async () => {
    const response = await realApp().inject({ method: "GET", url: "/health" });
    expect(response.json()).toEqual({ status: "ok" });
  });

  test("sendError sends only the code", async () => {
    const bare = Fastify();
    registerErrorHandling(bare);
    bare.get("/teapot", (_request, reply) => sendError(reply, 418, "teapot"));
    const response = await bare.inject({ method: "GET", url: "/teapot" });
    expect(response.statusCode).toBe(418);
    expect(response.json()).toEqual({ error: "teapot" });
    await bare.close();
  });
});
