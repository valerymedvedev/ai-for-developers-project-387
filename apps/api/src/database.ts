import { DatabaseSync } from "node:sqlite";

export function connect(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function withDatabase<T>(path: string, action: (db: DatabaseSync) => T) {
  const db = connect(path);
  try {
    return action(db);
  } finally {
    db.close();
  }
}

// SQLite trim defaults to spaces only. Match JavaScript String.trim whitespace.
const whitespace =
  "char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)";

export function initialize(db: DatabaseSync) {
  db.exec("PRAGMA journal_mode=WAL; BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meeting_types'")
      .get();
    db.exec(`CREATE TABLE IF NOT EXISTS meeting_types (
      id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64 AND trim(id, ${whitespace}) <> ''),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100 AND trim(name, ${whitespace}) <> ''),
      description TEXT CHECK(length(description)<=1000),
      duration_minutes INTEGER NOT NULL CHECK(duration_minutes BETWEEN 15 AND 120),
      created_at INTEGER NOT NULL
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY,
      meeting_type_id TEXT NOT NULL REFERENCES meeting_types(id) ON DELETE RESTRICT,
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL CHECK(end_at > start_at),
      guest_name TEXT NOT NULL CHECK(length(guest_name) BETWEEN 1 AND 100 AND trim(guest_name, ${whitespace}) <> ''),
      guest_email TEXT NOT NULL CHECK(length(guest_email) BETWEEN 1 AND 254 AND trim(guest_email, ${whitespace}) <> ''),
      idempotency_key TEXT NOT NULL UNIQUE CHECK(length(idempotency_key)=36 AND trim(idempotency_key, ${whitespace}) <> ''),
      created_at INTEGER NOT NULL,
      guest_phone TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS bookings_start ON bookings(start_at);
    CREATE INDEX IF NOT EXISTS bookings_type ON bookings(meeting_type_id);`);
    const phoneColumn = db
      .prepare("SELECT 1 FROM pragma_table_info('bookings') WHERE name='guest_phone'")
      .get();
    if (!phoneColumn) db.exec("ALTER TABLE bookings ADD COLUMN guest_phone TEXT");
    if (!existing) {
      const insert = db.prepare(
        "INSERT INTO meeting_types(id,name,duration_minutes,created_at) VALUES (?,?,?,?)",
      );
      insert.run("intro", "Знакомство", 30, Date.now());
      insert.run("consultation", "Консультация", 60, Date.now());
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
