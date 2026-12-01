import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, toUtcText } from "./db.ts";
import { makeTempDir, type TempDir } from "./test-support/temp-db.ts";

let temp: TempDir;
beforeEach(() => {
  temp = makeTempDir();
});
afterEach(() => temp.cleanup());

type Column = { cid: number; name: string; type: string; notnull: number; pk: number };

function columns(db: DatabaseSync, table: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Column[]).map(
    ({ name, type, notnull, pk }) => ({ name, type, notnull, pk }),
  );
}

const insertBooking =
  "INSERT INTO bookings (id, court_id, slot_start_utc, name, email, status, created_at) VALUES (?, 'memorial-park', '2026-03-08T15:00:00Z', 'Sam', 'sam@example.com', ?, '2026-03-01T00:00:00Z')";

describe("openDatabase schema", () => {
  test("creates the storage contract on a new file", () => {
    const db = openDatabase(temp.dbPath);
    try {
      expect(columns(db, "bookings")).toEqual([
        { name: "id", type: "TEXT", notnull: 0, pk: 1 },
        { name: "court_id", type: "TEXT", notnull: 1, pk: 0 },
        { name: "slot_start_utc", type: "TEXT", notnull: 1, pk: 0 },
        { name: "name", type: "TEXT", notnull: 1, pk: 0 },
        { name: "email", type: "TEXT", notnull: 1, pk: 0 },
        { name: "status", type: "TEXT", notnull: 1, pk: 0 },
        { name: "created_at", type: "TEXT", notnull: 1, pk: 0 },
        { name: "cancelled_at", type: "TEXT", notnull: 0, pk: 0 },
      ]);
      expect(columns(db, "idempotency_keys")).toEqual([
        { name: "key", type: "TEXT", notnull: 0, pk: 1 },
        { name: "request_hash", type: "TEXT", notnull: 1, pk: 0 },
        { name: "status_code", type: "INTEGER", notnull: 1, pk: 0 },
        { name: "response_body", type: "TEXT", notnull: 1, pk: 0 },
        { name: "created_at", type: "TEXT", notnull: 1, pk: 0 },
      ]);

      const indexes = db.prepare("PRAGMA index_list(bookings)").all() as Array<{
        name: string;
        unique: number;
        partial: number;
      }>;
      const byName = new Map(indexes.map((index) => [index.name, index]));
      expect(byName.get("bookings_court_slot")).toMatchObject({ unique: 0, partial: 0 });
      expect(byName.get("bookings_one_active_per_slot")).toMatchObject({ unique: 1, partial: 1 });
      for (const name of ["bookings_court_slot", "bookings_one_active_per_slot"]) {
        const cols = (db.prepare(`PRAGMA index_info(${name})`).all() as Array<{ name: string }>).map(
          (col) => col.name,
        );
        expect(cols).toEqual(["court_id", "slot_start_utc"]);
      }
      const partialSql = db
        .prepare("SELECT sql FROM sqlite_master WHERE name = 'bookings_one_active_per_slot'")
        .get() as { sql: string };
      expect(partialSql.sql).toMatch(/WHERE status = 'active'/);

      expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
      expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    } finally {
      db.close();
    }
  });

  test("keeps data and changes nothing on reopen", () => {
    const first = openDatabase(temp.dbPath);
    first.prepare(insertBooking).run("b-1", "active");
    const schema = first.prepare("SELECT sql FROM sqlite_master ORDER BY name").all();
    first.close();

    const second = openDatabase(temp.dbPath);
    try {
      expect(second.prepare("SELECT id, status FROM bookings").all()).toEqual([
        { id: "b-1", status: "active" },
      ]);
      expect(second.prepare("SELECT sql FROM sqlite_master ORDER BY name").all()).toEqual(schema);
    } finally {
      second.close();
    }
  });

  test("two connections opening a new file both succeed", () => {
    const a = openDatabase(temp.dbPath);
    const b = openDatabase(temp.dbPath);
    expect(b.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    a.close();
    b.close();
  });
});

describe("constraints", () => {
  test("one active booking per slot, cancelled rows allowed, status checked", () => {
    const db = openDatabase(temp.dbPath);
    try {
      db.prepare(insertBooking).run("b-1", "active");
      expect(() => db.prepare(insertBooking).run("b-2", "active")).toThrow(/UNIQUE constraint failed/);
      db.prepare(insertBooking).run("b-3", "cancelled");
      db.prepare(insertBooking).run("b-4", "cancelled");
      expect(() => db.prepare(insertBooking).run("b-5", "pending")).toThrow(/CHECK constraint failed/);
      expect(db.prepare("SELECT count(*) AS n FROM bookings").get()).toEqual({ n: 3 });
    } finally {
      db.close();
    }
  });
});

describe("openDatabase failures", () => {
  test("does not create a missing folder and names the path", () => {
    const dbPath = join(temp.dir, "missing", "rally.db");
    expect(() => openDatabase(dbPath)).toThrow(dbPath);
    expect(existsSync(join(temp.dir, "missing"))).toBe(false);
  });

  test("rejects a newer schema version and leaves no open handle", () => {
    const raw = new DatabaseSync(temp.dbPath);
    raw.exec("PRAGMA user_version = 2");
    raw.close();

    expect(() => openDatabase(temp.dbPath)).toThrow(/version 2/);

    // An exclusive lock succeeds only when no other connection holds the file.
    const check = new DatabaseSync(temp.dbPath);
    check.exec("PRAGMA locking_mode = EXCLUSIVE");
    check.exec("BEGIN EXCLUSIVE");
    check.exec("COMMIT");
    check.close();
    rmSync(temp.dbPath);
    expect(existsSync(temp.dbPath)).toBe(false);
  });

  test.each([["bookings"], ["IDEMPOTENCY_KEYS"]])(
    "refuses an unversioned file that already has %s",
    (table) => {
      const raw = new DatabaseSync(temp.dbPath);
      raw.exec(`CREATE TABLE ${table} (x TEXT)`);
      raw.exec(`INSERT INTO ${table} VALUES ('kept')`);
      raw.close();

      expect(() => openDatabase(temp.dbPath)).toThrow(new RegExp(`${temp.dbPath}.*${table}`));

      const check = new DatabaseSync(temp.dbPath);
      expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 0 });
      expect(check.prepare(`SELECT x FROM ${table}`).all()).toEqual([{ x: "kept" }]);
      expect(
        check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'index'").get(),
      ).toEqual({ n: 0 });
      check.close();
    },
  );

  test("refuses an unversioned file that already has a Rally index name", () => {
    const raw = new DatabaseSync(temp.dbPath);
    raw.exec("CREATE TABLE other (a TEXT, b TEXT)");
    raw.exec("CREATE INDEX bookings_court_slot ON other(a, b)");
    raw.close();
    expect(() => openDatabase(temp.dbPath)).toThrow(/bookings_court_slot/);
  });
});

describe("toUtcText", () => {
  test("keeps seconds and drops milliseconds without rounding", () => {
    expect(toUtcText(new Date("2026-03-08T13:00:00Z"))).toBe("2026-03-08T13:00:00Z");
    expect(toUtcText(new Date("2026-03-08T07:05:09.999-06:00"))).toBe("2026-03-08T13:05:09Z");
    expect(toUtcText(new Date("0042-01-02T03:04:05Z"))).toBe("0042-01-02T03:04:05Z");
  });

  test("rejects instants it cannot represent", () => {
    expect(() => toUtcText(new Date(Number.NaN))).toThrow(RangeError);
    expect(() => toUtcText(new Date(Date.UTC(10000, 0, 1)))).toThrow(RangeError);
  });
});
