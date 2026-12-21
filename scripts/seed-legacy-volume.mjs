import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const { type, input, key, booking } = JSON.parse(process.argv[1]);
const schema = readFileSync(0, "utf8");
const db = new DatabaseSync(process.env.DATABASE_PATH);
try {
  db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  db.exec(schema);
  const insertType = db.prepare("INSERT INTO meeting_types VALUES (?, ?, ?, ?, ?)");
  insertType.run("intro", "Знакомство", null, 30, 1);
  insertType.run("consultation", "Консультация", null, 60, 2);
  insertType.run(type.id, type.name, type.description ?? null, type.durationMinutes, 3);
  db.prepare("INSERT INTO bookings VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    booking.id,
    type.id,
    Date.parse(booking.startAt),
    Date.parse(booking.endAt),
    input.guestName,
    input.guestEmail,
    key,
    4,
  );
  db.exec("COMMIT");
} finally {
  db.close();
}
