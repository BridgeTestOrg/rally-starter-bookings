import { createHash, timingSafeEqual } from "node:crypto";
import type { onRequestHookHandler } from "fastify";
import { sendError } from "./errors.ts";

const BEARER = /^bearer ([^\s]+)$/i;

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * An `onRequest` hook that admits only `Authorization: Bearer <adminToken>`.
 * Because it runs in `onRequest`, a rejected request is never parsed,
 * validated or handled. With no token configured, every request is rejected.
 * The header and token are never logged.
 */
export function makeRequireAdmin(adminToken: string | undefined): onRequestHookHandler {
  const expected = adminToken === undefined || adminToken === "" ? undefined : digest(adminToken);

  return async (request, reply) => {
    const header = request.headers.authorization;
    const match = typeof header === "string" ? BEARER.exec(header) : null;
    const allowed =
      expected !== undefined && match !== null && timingSafeEqual(digest(match[1]), expected);
    if (!allowed) {
      reply.header("WWW-Authenticate", "Bearer");
      return sendError(reply, 401, "unauthorized");
    }
  };
}
