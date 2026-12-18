import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import config from "../openapitools.json" with { type: "json" };

const { version } = config["generator-cli"];
const sha256 = "5790e99b92fb0d3c423aebe524222fbb7b835e7088bafcc4f241f93f73845b00";
const directory = "node_modules/@openapitools/openapi-generator-cli/versions";
const jar = `${directory}/${version}.jar`;
const artifact = `org/openapitools/openapi-generator-cli/${version}/openapi-generator-cli-${version}.jar`;

function verified(bytes) {
  return createHash("sha256").update(bytes).digest("hex") === sha256;
}

async function download() {
  for (const base of [
    "https://repo.maven.apache.org/maven2",
    "https://maven-central.storage-download.googleapis.com/maven2",
    "https://repo1.maven.org/maven2",
  ]) {
    try {
      const response = await fetch(`${base}/${artifact}`, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!verified(bytes)) throw new Error("SHA-256 mismatch");
      return bytes;
    } catch (error) {
      console.warn(base, error.message);
    }
  }
  throw new Error(`Could not download verified OpenAPI Generator ${version}`);
}

if (!existsSync(jar) || !verified(readFileSync(jar))) {
  const bytes = await download();
  mkdirSync(directory, { recursive: true });
  const temporary = `${jar}.${process.pid}.tmp`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, jar);
}
