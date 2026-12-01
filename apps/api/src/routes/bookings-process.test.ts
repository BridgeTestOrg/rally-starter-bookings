/**
 * Process-level booking tests: real servers spawned on one SQLite file, for
 * replay across a restart and for races between two processes.
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { type RunningServer, startServer } from "../test-support/server-process.ts";
import { makeTempDir, type TempDir } from "../test-support/temp-db.ts";

const SPAWN_TIMEOUT_MS = 60_000;
const TOKEN = "t0k3n";

let temp: TempDir | undefined;
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.stop();
  temp?.cleanup();
  temp = undefined;
});

async function start(): Promise<RunningServer> {
  temp ??= makeTempDir();
  const server = await startServer({
    RALLY_DB_PATH: temp.dbPath,
    RALLY_COURTS_PATH: undefined,
    RALLY_NOW: "2026-03-01T12:00:00Z",
    RALLY_ADMIN_TOKEN: TOKEN,
  });
  servers.push(server);
  return server;
}

async function stop(server: RunningServer): Promise<void> {
  servers.splice(servers.indexOf(server), 1);
  await server.stop();
}

async function book(server: RunningServer, key: string, body: object) {
  const response = await fetch(`${server.baseUrl}/bookings`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "idempotency-key": key,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

function activeRows(slotStartUtc?: string): number {
  if (temp === undefined) throw new Error("no database");
  const db = new DatabaseSync(temp.dbPath);
  try {
    const row = (
      slotStartUtc === undefined
        ? db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'active'").get()
        : db
            .prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'active' AND slot_start_utc = ?")
            .get(slotStartUtc)
    ) as { n: number };
    return Number(row.n);
  } finally {
    db.close();
  }
}

const body = (slotStartUtc: string, name = "Sam Lee") => ({
  courtId: "northridge-park",
  slotStartUtc,
  name,
  email: "sam@example.com",
});

describe("spawned servers", () => {
  test(
    "AC-4: a real server stopped and started on the same file replays byte-identically",
    async () => {
      const first = await start();
      const original = await book(first, "k1", body("2026-03-10T15:00:00Z"));
      expect(original.status).toBe(201);
      await stop(first);

      const second = await start();
      const replay = await book(second, "k1", body("2026-03-10T15:00:00Z"));
      expect(replay.status).toBe(201);
      expect(replay.text).toBe(original.text);
      expect(activeRows()).toBe(1);
    },
    SPAWN_TIMEOUT_MS,
  );

  test(
    "AC-6: two servers on one file, different keys racing, on five slots: one 201 and one 409 each",
    async () => {
      const [a, b] = await Promise.all([start(), start()]);
      const slots = [
        "2026-03-10T15:00:00Z",
        "2026-03-10T16:00:00Z",
        "2026-03-10T17:00:00Z",
        "2026-03-11T15:00:00Z",
        "2026-03-12T15:00:00Z",
      ];
      for (const [index, slot] of slots.entries()) {
        const results = await Promise.all([
          book(a, `race-a-${index}`, body(slot)),
          book(b, `race-b-${index}`, body(slot, "Alex Kim")),
        ]);
        expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
        const loser = results.find((result) => result.status === 409);
        expect(JSON.parse(loser?.text ?? "")).toEqual({ error: "slot_unavailable" });
        expect(activeRows(slot)).toBe(1);
      }
    },
    SPAWN_TIMEOUT_MS,
  );

  test(
    "AC-6: the same key and body sent to both servers at once give identical 201s and one row",
    async () => {
      const [a, b] = await Promise.all([start(), start()]);
      const request = body("2026-03-10T18:00:00Z");
      const [first, second] = await Promise.all([book(a, "same-key", request), book(b, "same-key", request)]);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.text).toBe(first.text);
      expect(activeRows()).toBe(1);
    },
    SPAWN_TIMEOUT_MS,
  );
});
