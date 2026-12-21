import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const maxPartBytes = 30 * 1024;
const maxPartLines = 400;
const maxLineBytes = 1100;
const continuation = "↪ ";

// Insert only marked presentation breaks; removing "\n↪ " restores the original JSON.
function wrapJsonLine(line) {
  const pieces = [];
  let part = "";
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > maxLineBytes) {
      pieces.push(part);
      part = continuation;
      bytes = Buffer.byteLength(part);
    }
    part += character;
    bytes += size;
  }
  return [...pieces, part];
}

function* chunks(value) {
  const lines = JSON.stringify(value, null, 2).split("\n").flatMap(wrapJsonLine);
  let batch = [];
  let bytes = 0;
  for (const line of lines) {
    const size = Buffer.byteLength(line) + 1;
    if (bytes + size > maxPartBytes || batch.length === maxPartLines) {
      yield batch.join("\n");
      batch = [];
      bytes = 0;
    }
    batch.push(line);
    bytes += size;
  }
  yield batch.join("\n");
}

export function writeMaterialSections(directory, sections) {
  mkdirSync(directory);
  const parts = [];
  const receipts = [];
  for (const [section, value] of sections) {
    let index = 0;
    for (const chunk of chunks(value)) {
      const file = `${section}-${String(++index).padStart(2, "0")}.txt`;
      const receipt = randomUUID();
      const content = `${section} ${index}\n${chunk}\nReceipt: ${receipt}\n`;
      writeFileSync(join(directory, file), content);
      parts.push({ file, section, bytes: Buffer.byteLength(content) });
      receipts.push({ file, receipt });
    }
  }
  const manifest = JSON.stringify({ parts }, null, 2);
  if (Buffer.byteLength(manifest) > maxPartBytes || manifest.split("\n").length > maxPartLines) {
    throw new Error("Review manifest exceeds the OpenCode read budget");
  }
  writeFileSync(join(directory, "manifest.json"), manifest);
  return receipts;
}

export function writeReviewMaterials(work, context) {
  const receipts = writeMaterialSections(join(work, "materials"), [
    ["pr", context.pr],
    ["changes", context.files],
    ["discussion", context.discussion],
    ["domain", context.domain],
    ["omissions", context.omissions],
    ["requirements", context.requirements],
    ["ci", context.ci],
  ]);
  // The publisher's snapshot and expected receipts are outside the model's read allowlist.
  writeFileSync(
    join(work, "snapshot.json"),
    JSON.stringify({
      pr: context.pr,
      files: context.files.map(({ path, previousPath }) => ({ path, previousPath })),
      ci: context.ci,
      omissions: context.omissions,
      receipts,
    }),
  );
}
