-- Schema from 16f36e6: trim's second argument matches JavaScript String.trim whitespace.
CREATE TABLE IF NOT EXISTS meeting_types (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64 AND trim(id, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> ''),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100 AND trim(name, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> ''),
  description TEXT CHECK(length(description)<=1000),
  duration_minutes INTEGER NOT NULL CHECK(duration_minutes BETWEEN 15 AND 120),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY,
  meeting_type_id TEXT NOT NULL REFERENCES meeting_types(id) ON DELETE RESTRICT,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL CHECK(end_at > start_at),
  guest_name TEXT NOT NULL CHECK(length(guest_name) BETWEEN 1 AND 100 AND trim(guest_name, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> ''),
  guest_email TEXT NOT NULL CHECK(length(guest_email) BETWEEN 1 AND 254 AND trim(guest_email, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> ''),
  idempotency_key TEXT NOT NULL UNIQUE CHECK(length(idempotency_key)=36 AND trim(idempotency_key, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> ''),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS bookings_start ON bookings(start_at);
CREATE INDEX IF NOT EXISTS bookings_type ON bookings(meeting_type_id);
