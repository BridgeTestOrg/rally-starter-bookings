import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** apps/api, where `pnpm start` runs. */
const API_DIR = resolve(import.meta.dirname, "../..");
const STARTUP_LIMIT_MS = 10_000;

export type ServerSettings = Record<string, string | undefined>;

export type RunningServer = { baseUrl: string; stop: () => Promise<void> };

export type ExitResult = { code: number | null; stdout: string; stderr: string };

/** Asks the OS for a free port by listening on port 0. */
async function freePort(): Promise<number> {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (address === null || typeof address === "string") throw new Error("No port assigned");
  return address.port;
}

/** Spawns `node src/server.ts` in apps/api, without any Postgres connection URL. */
function spawnServer(settings: ServerSettings): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [name, value] of Object.entries(settings)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  delete env.DATABASE_URL;
  return spawn(process.execPath, ["src/server.ts"], {
    cwd: API_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function collect(child: ChildProcess): { stdout: () => string; stderr: () => string } {
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
  return { stdout: () => stdout, stderr: () => stderr };
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
}

/**
 * Starts the real server on a free port with the given settings (a value of
 * `undefined` removes that setting) and waits up to 10 seconds for
 * `GET /health` to return 200.
 */
export async function startServer(settings: ServerSettings): Promise<RunningServer> {
  const port = await freePort();
  const child = spawnServer({ ...settings, PORT: String(port) });
  const output = collect(child);
  const baseUrl = `http://127.0.0.1:${port}`;

  for (let waited = 0; waited < STARTUP_LIMIT_MS; waited += 100) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited with code ${child.exitCode}: ${output.stderr()}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.status === 200) return { baseUrl, stop: () => stopChild(child) };
    } catch {
      // Not listening yet.
    }
    await delay(100);
  }
  await stopChild(child);
  throw new Error(`Server did not become healthy within 10 s: ${output.stderr()}`);
}

/**
 * Starts the server with settings that should make it fail, and waits up to
 * 10 seconds for it to exit.
 */
export async function runServerExpectingExit(settings: ServerSettings): Promise<ExitResult> {
  const port = await freePort();
  const child = spawnServer({ PORT: String(port), ...settings });
  const output = collect(child);
  const exited = once(child, "close");
  const outcome = await Promise.race([exited.then(() => "exited"), delay(STARTUP_LIMIT_MS, "timeout")]);
  if (outcome === "timeout") {
    await stopChild(child);
    throw new Error("Server did not exit within 10 s");
  }
  return { code: child.exitCode, stdout: output.stdout(), stderr: output.stderr() };
}
