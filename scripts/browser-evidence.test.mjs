import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectEvidence } from "./browser-evidence.mjs";

const sha = "a".repeat(40);
const metadata = {
  pr: "42",
  expectedHeadSha: sha,
  actualHeadSha: sha,
  runId: "1000",
  runAttempt: "2",
  browserOutcome: "success",
};

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "calendar-browser-evidence-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const raw = join(directory, "raw");
  const outputDir = join(raw, "test-results", "scenario");
  mkdirSync(outputDir, { recursive: true });
  const path = join(outputDir, "trace.zip");
  // ZIP with test.trace containing the test runner context and a test step.
  const zip = Buffer.from(
    "UEsDBBQAAAAAAAAAIQAVp+hlYgAAAGIAAAAKAAAAdGVzdC50cmFjZXsidHlwZSI6ImNvbnRleHQtb3B0aW9ucyIsIm9yaWdpbiI6InRlc3RSdW5uZXIiLCJ2ZXJzaW9uIjo4fQp7InR5cGUiOiJiZWZvcmUiLCJjYWxsSWQiOiJmaXh0dXJlIn0KUEsBAhQDFAAAAAAAAAAhABWn6GViAAAAYgAAAAoAAAAAAAAAAAAAAIABAAAAAHRlc3QudHJhY2VQSwUGAAAAAAEAAQA4AAAAigAAAAAA",
    "base64",
  );
  writeFileSync(path, zip);

  const attempt = { status: "passed", retry: 0, attachments: [{ name: "trace", path }] };
  const scenario = {
    status: "expected",
    expectedStatus: "passed",
    projectName: "chromium",
    results: [attempt],
  };
  const spec = { title: "Бронирование", file: "guest.spec.ts", line: 15, tests: [scenario] };
  const report = {
    suites: [{ title: "guest.spec.ts", specs: [], suites: [{ title: "гость", specs: [spec] }] }],
    errors: [],
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
  };
  const reportPath = join(raw, "playwright.json");
  const save = () => writeFileSync(reportPath, JSON.stringify(report));
  save();
  return {
    directory,
    path,
    zip,
    attempt,
    scenario,
    report,
    reportPath,
    save,
    collect: (changes) => collectEvidence(directory, { ...metadata, ...changes }),
  };
}

test("writes a SHA-bound summary and copies the referenced trace for each scenario", (t) => {
  const evidence = fixture(t);
  const summary = evidence.collect();
  assert.equal(summary.status, "passed");
  assert.deepEqual(summary.scenarios, [
    {
      file: "guest.spec.ts",
      line: 15,
      title: "guest.spec.ts › гость › Бронирование",
      project: "chromium",
      outcome: "expected",
      expectedStatus: "passed",
      attempts: [{ status: "passed", retry: 0, trace: "traces/scenario-1-attempt-1.zip" }],
    },
  ]);
  const artifact = join(evidence.directory, "artifact");
  assert.deepEqual(JSON.parse(readFileSync(join(artifact, "browser-evidence.json"), "utf8")), {
    ...metadata,
    status: "passed",
    scenarios: summary.scenarios,
    problems: [],
  });
  assert.deepEqual(
    readFileSync(join(artifact, summary.scenarios[0].attempts[0].trace)),
    evidence.zip,
  );
});

test("fails with a different checkout SHA or missing run metadata despite a passing report", (t) => {
  const evidence = fixture(t);
  const summary = evidence.collect({ actualHeadSha: "b".repeat(40), runAttempt: undefined });
  assert.equal(summary.status, "failed");
  assert.match(summary.problems.join("\n"), /HEAD SHA.*\n.*invalid GitHub run metadata/);
});

test("keeps failed scenario diagnostics and does not mask the failed browser step", (t) => {
  const evidence = fixture(t);
  evidence.report.stats = { expected: 0, unexpected: 1, flaky: 0, skipped: 0 };
  evidence.scenario.status = "unexpected";
  evidence.attempt.status = "failed";
  evidence.save();
  const summary = evidence.collect({ browserOutcome: "failure" });
  assert.equal(summary.status, "failed");
  assert.equal(summary.scenarios[0].attempts[0].status, "failed");
  assert.ok(summary.scenarios[0].attempts[0].trace);
});

test("does not turn a failed browser step into success even with a passing report", (t) => {
  const summary = fixture(t).collect({ browserOutcome: "failure" });
  assert.equal(summary.status, "failed");
  assert.deepEqual(summary.problems, ["The browser step did not succeed"]);
});

test("rejects a lone passing retry when attempt zero is absent", (t) => {
  const evidence = fixture(t);
  evidence.attempt.retry = 1;
  evidence.save();
  const summary = evidence.collect();
  assert.equal(summary.status, "failed");
  assert.match(summary.problems.join("\n"), /did not pass on its first attempt/);
});

test("rejects an empty report and a report with a skipped scenario", (t) => {
  const evidence = fixture(t);
  evidence.report.suites = [];
  evidence.report.stats.expected = 0;
  evidence.save();
  assert.match(evidence.collect().problems.join("\n"), /no browser scenarios/);

  const skipped = fixture(t);
  skipped.scenario.status = "skipped";
  skipped.scenario.results = [];
  skipped.report.stats.expected = 0;
  skipped.report.stats.skipped = 1;
  skipped.save();
  assert.equal(skipped.collect().status, "failed");
});

test("rejects a missing, corrupt or inconsistent report", (t) => {
  const evidence = fixture(t);
  rmSync(evidence.reportPath);
  assert.match(evidence.collect().problems.join("\n"), /report is missing/);
  writeFileSync(evidence.reportPath, "{not JSON");
  assert.match(evidence.collect().problems.join("\n"), /report is invalid/);
  evidence.report.stats.expected = 2;
  evidence.save();
  assert.match(evidence.collect().problems.join("\n"), /report is invalid/);
});

test("rejects a missing or non-ZIP trace for a passing scenario", (t) => {
  const evidence = fixture(t);
  rmSync(evidence.path);
  assert.match(evidence.collect().problems.join("\n"), /trace ZIP is missing or invalid/);
  writeFileSync(evidence.path, "not a zip archive".repeat(3));
  assert.match(evidence.collect().problems.join("\n"), /trace ZIP is missing or invalid/);
});

test("rejects a truncated ZIP with a valid opening signature", (t) => {
  const evidence = fixture(t);
  writeFileSync(evidence.path, evidence.zip.subarray(0, 30));
  const summary = evidence.collect();
  assert.equal(summary.status, "failed");
  assert.equal(summary.scenarios[0].attempts[0].trace, null);
});

test("rejects a ZIP with corrupted trace data and an intact directory", (t) => {
  const evidence = fixture(t);
  const damaged = Buffer.from(evidence.zip);
  damaged[40] ^= 1; // First byte of the stored test.trace entry, without updating its CRC.
  writeFileSync(evidence.path, damaged);
  assert.equal(evidence.collect().status, "failed");
});

test("rejects valid ZIPs without a non-empty Playwright test trace", (t) => {
  const evidence = fixture(t);
  // Valid ZIPs with only README.txt, an empty test.trace, or a non-Playwright test.trace.
  for (const base64 of [
    "UEsDBBQAAAAAAAAAIQBmdmgtCAAAAAgAAAAKAAAAUkVBRE1FLnR4dG5vIHRyYWNlUEsBAhQDFAAAAAAAAAAhAGZ2aC0IAAAACAAAAAoAAAAAAAAAAAAAAIABAAAAAFJFQURNRS50eHRQSwUGAAAAAAEAAQA4AAAAMAAAAAAA",
    "UEsDBBQAAAAAAAAAIQAAAAAAAAAAAAAAAAAKAAAAdGVzdC50cmFjZVBLAQIUAxQAAAAAAAAAIQAAAAAAAAAAAAAAAAAKAAAAAAAAAAAAAACAAQAAAAB0ZXN0LnRyYWNlUEsFBgAAAAABAAEAOAAAACgAAAAAAA==",
    "UEsDBBQAAAAAAAAAIQAGsKHdAwAAAAMAAAAKAAAAdGVzdC50cmFjZXt9ClBLAQIUAxQAAAAAAAAAIQAGsKHdAwAAAAMAAAAKAAAAAAAAAAAAAACAAQAAAAB0ZXN0LnRyYWNlUEsFBgAAAAABAAEAOAAAACsAAAAAAA==",
  ]) {
    writeFileSync(evidence.path, Buffer.from(base64, "base64"));
    assert.equal(evidence.collect().status, "failed");
  }
});

test("does not collect a trace path outside Playwright output", (t) => {
  const evidence = fixture(t);
  const outside = join(evidence.directory, "outside.zip");
  writeFileSync(outside, evidence.zip);
  evidence.attempt.attachments[0].path = outside;
  evidence.save();
  const summary = evidence.collect();
  assert.equal(summary.status, "failed");
  assert.equal(summary.scenarios[0].attempts[0].trace, null);
});

test("does not follow a trace symlink outside Playwright output", (t) => {
  const evidence = fixture(t);
  const outside = join(evidence.directory, "outside.zip");
  writeFileSync(outside, evidence.zip);
  rmSync(evidence.path);
  symlinkSync(outside, evidence.path);
  const summary = evidence.collect();
  assert.equal(summary.status, "failed");
  assert.equal(summary.scenarios[0].attempts[0].trace, null);
});
