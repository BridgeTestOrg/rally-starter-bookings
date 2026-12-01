import { expect, test } from "vitest";
import { startServer } from "../test-support/server-process.ts";
import { makeTempDir } from "../test-support/temp-db.ts";

const MACHINE_ZONES = ["UTC", "Pacific/Kiritimati", "America/St_Johns"];
const DATES = ["2026-03-08", "2026-11-01"];

test(
  "AC-9: availability bodies are byte-identical whatever the machine time zone",
  async () => {
    const temps = MACHINE_ZONES.map(() => makeTempDir());
    const servers: Array<Awaited<ReturnType<typeof startServer>>> = [];
    try {
      for (const [index, zone] of MACHINE_ZONES.entries()) {
        servers.push(
          await startServer({
            TZ: zone,
            RALLY_DB_PATH: temps[index]?.dbPath,
            RALLY_NOW: "2026-01-01T00:00:00Z",
            RALLY_COURTS_PATH: undefined,
          }),
        );
      }
      for (const date of DATES) {
        const bodies = await Promise.all(
          servers.map(async (server) => {
            const response = await fetch(
              `${server.baseUrl}/courts/northridge-park/availability?date=${date}`,
            );
            expect(response.status).toBe(200);
            return response.text();
          }),
        );
        expect(bodies[0]).toContain('"startLocal"');
        expect(bodies[1]).toBe(bodies[0]);
        expect(bodies[2]).toBe(bodies[0]);
      }
    } finally {
      await Promise.all(servers.map((server) => server.stop()));
      for (const temp of temps) temp.cleanup();
    }
  },
  60_000,
);
