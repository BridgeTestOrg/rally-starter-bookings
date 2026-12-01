import type { DatabaseSync } from "node:sqlite";
import type { Court } from "@rally/domain";
import Fastify, { type FastifyInstance } from "fastify";
import type { Clock } from "./clock.ts";
import { loadCourts } from "./courts.ts";
import { openDatabase } from "./db.ts";
import { registerErrorHandling } from "./errors.ts";
import { courtRoutes } from "./routes/courts.ts";
import { reportRoutes } from "./routes/reports.ts";

export type AppOptions = {
  dbPath: string;
  courtsPath: string;
  now: Clock;
  adminToken?: string;
};

declare module "fastify" {
  interface FastifyInstance {
    courts: Court[];
    db: DatabaseSync;
    now: Clock;
    adminToken: string | undefined;
  }
}

/**
 * Builds the app synchronously: loads the courts once, opens the database
 * once, and registers routes. Throws on a bad courts file or database path;
 * the database is closed if a later setup step fails.
 */
export function buildApp(config: AppOptions): FastifyInstance {
  const courts = loadCourts(config.courtsPath);
  const db = openDatabase(config.dbPath);

  try {
    const app = Fastify({ logger: false, ajv: { customOptions: { coerceTypes: false } } });
    app.decorate("courts", courts);
    app.decorate("db", db);
    app.decorate("now", config.now);
    app.decorate("adminToken", config.adminToken);
    app.addHook("onClose", async () => {
      db.close();
    });

    registerErrorHandling(app);
    app.get("/health", async () => ({ status: "ok" }));
    app.register(courtRoutes);

    // RBK-3 availability: app.register(availabilityRoutes);

    // RBK-4 bookings: app.register(bookingRoutes);

    app.register(reportRoutes);

    return app;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Keep the original failure.
    }
    throw error;
  }
}
