import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, constants } from "node:sqlite";
import { initialize, connect, withDatabase } from "../src/database";

test("a populated legacy database gains a nullable phone without losing any booking data", () => {
  const dir = mkdtempSync(join(tmpdir(), "legacy-bookings-"));
  const path = join(dir, "test.db");
  try {
    withDatabase(path, (db) => {
      db.exec(readFileSync(join(__dirname, "fixtures/legacy-bookings.sql"), "utf8"));
      db.exec(`
        INSERT INTO meeting_types VALUES ('legacy', 'Разбор', 'Описание', 30, 100);
        INSERT INTO bookings VALUES (
          37, 'legacy', 1800000, 3600000, 'Гость', 'guest@example.org',
          '00000000-0000-4000-8000-000000000037', 200
        );
      `);
    });
    for (let restart = 0; restart < 2; restart++) {
      withDatabase(path, (db) => {
        initialize(db);
        expect(db.prepare("SELECT * FROM meeting_types").all()).toEqual([
          {
            id: "legacy",
            name: "Разбор",
            description: "Описание",
            duration_minutes: 30,
            created_at: 100,
          },
        ]);
        expect(db.prepare("SELECT * FROM bookings").all()).toEqual([
          {
            id: 37,
            meeting_type_id: "legacy",
            start_at: 1800000,
            end_at: 3600000,
            guest_name: "Гость",
            guest_email: "guest@example.org",
            idempotency_key: "00000000-0000-4000-8000-000000000037",
            created_at: 200,
            guest_phone: null,
          },
        ]);
      });
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("initialization creates the two meeting types once, even with an empty existing catalog", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initialize(db);
    const rows = db.prepare(
      "SELECT id,name,description,duration_minutes FROM meeting_types ORDER BY created_at,rowid",
    );
    expect(rows.all()).toEqual([
      { id: "intro", name: "Знакомство", duration_minutes: 30, description: null },
      { id: "consultation", name: "Консультация", duration_minutes: 60, description: null },
    ]);
    db.exec("DELETE FROM meeting_types");
    initialize(db);
    expect(rows.all()).toEqual([]);
  } finally {
    db.close();
  }
});

test("a failed initialization rolls back and propagates the error", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.setAuthorizer((action, table) =>
      action === constants.SQLITE_INSERT && table === "meeting_types"
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK,
    );
    expect(() => initialize(db)).toThrow();
    expect(db.isTransaction).toBe(false);
    db.setAuthorizer(null);
    initialize(db);
    expect(db.prepare("SELECT id FROM meeting_types").all()).toHaveLength(2);
  } finally {
    db.close();
  }
});

test("reopening preserves changes, constraints and connection settings", () => {
  const dir = mkdtempSync(join(tmpdir(), "catalog-"));
  try {
    const path = join(dir, "test.db");
    const db = connect(path);
    try {
      initialize(db);
      db.exec("UPDATE meeting_types SET name='Первый' WHERE id='intro'");
      expect(() => db.exec("UPDATE meeting_types SET duration_minutes=121")).toThrow(/CHECK/);
      expect(() => db.exec("UPDATE meeting_types SET id='same'")).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
    const reopened = connect(path);
    try {
      initialize(reopened);
      expect(reopened.prepare("SELECT name FROM meeting_types WHERE id='intro'").get()).toEqual({
        name: "Первый",
      });
      expect(reopened.prepare("SELECT id FROM meeting_types").all()).toHaveLength(2);
      for (const [setting, value] of Object.entries({
        journal_mode: "wal",
        synchronous: 2,
        foreign_keys: 1,
        busy_timeout: 1000,
      })) {
        expect(Object.values(reopened.prepare("PRAGMA " + setting).get()!)).toEqual([value]);
      }
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test.each(["id", "name"])("meeting types reject whitespace-only %s", (field) => {
  const db = new DatabaseSync(":memory:");
  try {
    initialize(db);
    const update = db.prepare(`UPDATE meeting_types SET ${field}=? WHERE id='intro'`);
    expect(() => update.run(" \t\n\u00a0")).toThrow(/CHECK/);
  } finally {
    db.close();
  }
});

test("adding bookings preserves existing types and enforces constraints", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initialize(db);
    db.exec("DROP TABLE bookings; DELETE FROM meeting_types WHERE id='intro'");
    initialize(db);
    expect(db.prepare("SELECT id FROM meeting_types").all()).toEqual([{ id: "consultation" }]);
    const insert = db.prepare(`INSERT INTO bookings
      (meeting_type_id,start_at,end_at,guest_name,guest_email,idempotency_key,created_at)
      VALUES (?,10,?,?,?,?,1)`);
    const key = "0".repeat(36);
    for (const [type, end, name, email] of [
      ["intro", 20, "A", "a"],
      ["consultation", 10, "A", "a"],
      ["consultation", 20, " ", "a"],
      ["consultation", 20, "A", "\t"],
    ]) {
      expect(() => insert.run(type, end, name, email, key)).toThrow(/FOREIGN KEY|CHECK/);
    }
    insert.run("consultation", 20, "A", "a", key);
    expect(() => insert.run("consultation", 30, "A", "a", key)).toThrow(/UNIQUE/);
    expect(() => db.exec("DELETE FROM meeting_types")).toThrow(/FOREIGN KEY/);
  } finally {
    db.close();
  }
});
