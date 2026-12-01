import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type TempDir = {
  /** The new folder. */
  dir: string;
  /** A database path inside the folder (the file does not exist yet). */
  dbPath: string;
  /** Removes the folder and everything in it. */
  cleanup: () => void;
};

/** Creates a fresh temporary folder for one test's database. */
export function makeTempDir(): TempDir {
  const dir = mkdtempSync(join(tmpdir(), "rally-"));
  return {
    dir,
    dbPath: join(dir, "rally.db"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
