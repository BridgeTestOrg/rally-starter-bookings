import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

let app: FastifyInstance | undefined;

try {
  const config = loadConfig(process.env);
  app = buildApp({
    dbPath: config.dbPath,
    courtsPath: config.courtsPath,
    now: config.now,
    adminToken: config.adminToken,
  });
  await app.listen({ port: config.port, host: "0.0.0.0" });
} catch (error) {
  // Print only our own message: causes can carry raw input.
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`Rally API failed to start: ${message}`);
  if (app !== undefined) {
    try {
      await app.close();
    } catch {
      // Exiting anyway.
    }
  }
  process.exit(1);
}
