import type { FastifyError, FastifyInstance, FastifyReply } from "fastify";

/** Sends the shared error envelope `{ "error": code }`. */
export function sendError(reply: FastifyReply, statusCode: number, code: string): FastifyReply {
  return reply.code(statusCode).send({ error: code });
}

const VALIDATION_CODES: Record<string, string> = {
  body: "invalid_body",
  querystring: "invalid_date",
  headers: "missing_idempotency_key",
};

// Fastify 5's JSON parser reports an empty body (with Content-Type
// application/json) and malformed JSON with these codes.
const JSON_PARSE_CODES = new Set(["FST_ERR_CTP_EMPTY_JSON_BODY", "FST_ERR_CTP_INVALID_JSON_BODY"]);

/** Installs the 404 and error handlers on the root instance. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) => sendError(reply, 404, "not_found"));

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (error.validation !== undefined) {
      const context = error.validationContext ?? "";
      return sendError(reply, 400, VALIDATION_CODES[context] ?? "invalid_request");
    }
    if (JSON_PARSE_CODES.has(error.code)) {
      return sendError(reply, 400, "invalid_body");
    }
    return sendError(reply, 500, "internal_error");
  });
}
