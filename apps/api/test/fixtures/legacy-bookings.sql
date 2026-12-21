-- Schema before optional guest phones.
CREATE TABLE meeting_types (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64 AND trim(id) <> ''),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100 AND trim(name) <> ''),
  description TEXT CHECK(length(description)<=1000),
  duration_minutes INTEGER NOT NULL CHECK(duration_minutes BETWEEN 15 AND 120),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  meeting_type_id TEXT NOT NULL REFERENCES meeting_types(id) ON DELETE RESTRICT,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL CHECK(end_at > start_at),
  guest_name TEXT NOT NULL CHECK(length(guest_name) BETWEEN 1 AND 100 AND trim(guest_name) <> ''),
  guest_email TEXT NOT NULL CHECK(length(guest_email) BETWEEN 1 AND 254 AND trim(guest_email) <> ''),
  idempotency_key TEXT NOT NULL UNIQUE CHECK(length(idempotency_key)=36 AND trim(idempotency_key) <> ''),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX bookings_start ON bookings(start_at);
CREATE INDEX bookings_type ON bookings(meeting_type_id);
