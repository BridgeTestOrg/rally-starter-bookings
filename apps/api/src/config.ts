import { resolve } from "node:path";
import { fixedClock, realClock } from "./clock.ts";

export type AppConfig = {
  port: number;
  dbPath: string;
  courtsPath: string;
  now: () => Date;
  adminToken: string | undefined;
};

const DEFAULT_PORT = 3000;
const DECIMAL = /^\d+$/;

/**
 * Reads all five settings once, at startup. Throws an error naming the
 * setting when one is invalid. No other environment variable is read.
 */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  return {
    port: readPort(env.PORT),
    dbPath: readDbPath(env.RALLY_DB_PATH),
    courtsPath: readCourtsPath(env.RALLY_COURTS_PATH),
    now: readClock(env.RALLY_NOW),
    adminToken: env.RALLY_ADMIN_TOKEN === "" ? undefined : env.RALLY_ADMIN_TOKEN,
  };
}

function readPort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  if (!DECIMAL.test(value) || Number(value) > 65535) {
    throw new Error("PORT must be an integer from 0 to 65535");
  }
  return Number(value);
}

function readDbPath(value: string | undefined): string {
  if (value === undefined || value === "") throw new Error("RALLY_DB_PATH is required");
  return value;
}

function readCourtsPath(value: string | undefined): string {
  if (value === undefined) {
    // `pnpm start` runs inside apps/api, so find the repository's data folder
    // from this module's own location rather than from the working directory.
    return resolve(import.meta.dirname, "../../../data/courts.json");
  }
  if (value === "") throw new Error("RALLY_COURTS_PATH must not be empty");
  return resolve(process.cwd(), value);
}

function readClock(value: string | undefined): () => Date {
  if (value === undefined) return realClock;
  try {
    return fixedClock(value);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "is invalid";
    throw new Error(`RALLY_NOW ${reason}`);
  }
}
