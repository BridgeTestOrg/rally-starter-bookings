import { resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import { makeRequireAdmin } from "./auth.ts";
import { realClock } from "./clock.ts";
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

describe("makeRequireAdmin", () => {
  function guarded(token: string | undefined) {
    const instance = realApp();
    let calls = 0;
    instance.post(
      "/admin",
      {
        onRequest: makeRequireAdmin(token),
        schema: { body: { type: "object", required: ["a"] } },
      },
      async () => {
        calls += 1;
        return { ok: true };
      },
    );
    return { instance, calls: () => calls };
  }

  const body = JSON.stringify({ a: 1 });

  test.each([
    ["no header", undefined],
    ["wrong token", "Bearer wrong"],
    ["wrong scheme", "Basic t0k3n"],
    ["two spaces", "Bearer  t0k3n"],
    ["trailing space", "Bearer t0k3n "],
    ["token prefix", "Bearer t0k3"],
    ["empty token", "Bearer "],
  ])("rejects %s with 401 before the handler", async (_label, authorization) => {
    const { instance, calls } = guarded("t0k3n");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (authorization !== undefined) headers.authorization = authorization;
    const response = await instance.inject({ method: "POST", url: "/admin", headers, payload: body });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
    expect(response.headers["www-authenticate"]).toBe("Bearer");
    expect(calls()).toBe(0);
  });

  test("a malformed body without a header is 401, not 400", async () => {
    const { instance, calls } = guarded("t0k3n");
    const response = await instance.inject({
      method: "POST",
      url: "/admin",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
    expect(calls()).toBe(0);
  });

  test("an invalid body without a header is 401, not a validation error", async () => {
    const { instance, calls } = guarded("t0k3n");
    const response = await instance.inject({
      method: "POST",
      url: "/admin",
      headers: { "content-type": "application/json" },
      payload: "{}",
    });
    expect(response.statusCode).toBe(401);
    expect(calls()).toBe(0);
  });

  test.each([["Bearer t0k3n"], ["bearer t0k3n"], ["BEARER t0k3n"]])(
    "%s reaches the handler",
    async (authorization) => {
      const { instance, calls } = guarded("t0k3n");
      const response = await instance.inject({
        method: "POST",
        url: "/admin",
        headers: { "content-type": "application/json", authorization },
        payload: body,
      });
      expect(response.statusCode).toBe(200);
      expect(calls()).toBe(1);
    },
  );

  test.each([[undefined], [""]])("with no configured token (%j) every request is 401", async (token) => {
    const { instance, calls } = guarded(token);
    for (const authorization of ["Bearer t0k3n", "Bearer ", "Bearer undefined"]) {
      const response = await instance.inject({
        method: "POST",
        url: "/admin",
        headers: { "content-type": "application/json", authorization },
        payload: body,
      });
      expect(response.statusCode).toBe(401);
    }
    expect(calls()).toBe(0);
  });
});
