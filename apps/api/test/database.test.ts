import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, constants } from "node:sqlite";
import { initialize, connect } from "../src/database";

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
    const insert = db.prepare("INSERT INTO bookings VALUES (NULL,?,10,?,?,?,?,1)");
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
