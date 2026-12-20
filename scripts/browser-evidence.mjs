import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

const outcomes = ["expected", "unexpected", "flaky", "skipped"];
const attemptStatuses = ["passed", "failed", "timedOut", "skipped", "interrupted"];

function readScenarios(suites, parents = []) {
  return suites.flatMap((suite) => {
    const titles = [...parents, suite.title];
    const scenarios = suite.specs.flatMap((spec) =>
      spec.tests.map((test) => {
        if (
          typeof spec.file !== "string" ||
          !Number.isSafeInteger(spec.line) ||
          typeof spec.title !== "string" ||
          typeof test.projectName !== "string" ||
          !outcomes.includes(test.status) ||
          !attemptStatuses.includes(test.expectedStatus) ||
          !Array.isArray(test.results)
        ) {
          throw new Error("Invalid Playwright scenario");
        }
        const attempts = test.results.map(({ status, retry, attachments }) => {
          if (!attemptStatuses.includes(status) || !Number.isSafeInteger(retry) || retry < 0) {
            throw new Error("Invalid Playwright attempt");
          }
          return { status, retry, trace: attachments.find(({ name }) => name === "trace")?.path };
        });
        return {
          file: spec.file,
          line: spec.line,
          title: [...titles, spec.title].join(" › "),
          project: test.projectName,
          outcome: test.status,
          expectedStatus: test.expectedStatus,
          attempts,
        };
      }),
    );
    return [...scenarios, ...readScenarios(suite.suites ?? [], titles)];
  });
}

function readReport(directory) {
  const report = JSON.parse(readFileSync(join(directory, "raw", "playwright.json"), "utf8"));
  const scenarios = readScenarios(report.suites);
  if (
    !Array.isArray(report.errors) ||
    !outcomes.every(
      (outcome) =>
        report.stats?.[outcome] === scenarios.filter((test) => test.outcome === outcome).length,
    )
  ) {
    throw new Error("Invalid Playwright report totals");
  }
  return { scenarios, hasErrors: report.errors.length > 0 };
}

function isPlaywrightTrace(path) {
  const options = {
    env: { PATH: process.env.PATH },
    timeout: 10_000,
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  };
  const tested = spawnSync("unzip", ["-tqq", path], options);
  if (tested.error) throw tested.error;
  if (tested.status !== 0) return false;

  // Playwright Test writes its own JSONL event stream to test.trace at the ZIP root.
  const extracted = spawnSync("unzip", ["-p", path, "test.trace"], options);
  if (extracted.status !== 0 || !extracted.stdout?.trim()) return false;
  try {
    const [context, ...events] = extracted.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    return (
      context?.type === "context-options" &&
      context.origin === "testRunner" &&
      events.some(
        (event) =>
          (event?.type === "before" || event?.type === "after") && typeof event.callId === "string",
      )
    );
  } catch {
    return false;
  }
}

function copyTrace(source, sourceRoot, targetRoot, name) {
  if (typeof source !== "string" || !isAbsolute(source) || !source.endsWith(".zip")) return null;
  let path;
  try {
    path = realpathSync(source);
    const fromRoot = relative(sourceRoot, path);
    if (fromRoot.startsWith(`..${sep}`) || fromRoot === ".." || isAbsolute(fromRoot)) return null;
    if (!lstatSync(source).isFile()) return null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!isPlaywrightTrace(path)) return null;
  mkdirSync(join(targetRoot, "traces"), { recursive: true });
  const trace = `traces/${name}.zip`;
  copyFileSync(path, join(targetRoot, trace));
  return trace;
}

export function collectEvidence(directory, metadata) {
  const artifact = join(directory, "artifact");
  mkdirSync(artifact, { recursive: true });
  const problems = [];
  const shaPattern = /^[0-9a-f]{40}$/u;
  if (
    !shaPattern.test(metadata.expectedHeadSha) ||
    metadata.expectedHeadSha !== metadata.actualHeadSha
  ) {
    problems.push("HEAD SHA does not match the expected PR head");
  }
  if (![metadata.pr, metadata.runId, metadata.runAttempt].every((id) => /^[1-9]\d*$/u.test(id))) {
    problems.push("Missing or invalid GitHub run metadata");
  }
  if (metadata.browserOutcome !== "success") problems.push("The browser step did not succeed");

  let scenarios = [];
  try {
    const report = readReport(directory);
    scenarios = report.scenarios;
    if (report.hasErrors) problems.push("Playwright reported runner errors");
    if (scenarios.length === 0) problems.push("The report contains no browser scenarios");
  } catch (error) {
    problems.push(
      error.code === "ENOENT"
        ? "Playwright JSON report is missing"
        : "Playwright JSON report is invalid",
    );
  }

  const sourceRoot = join(realpathSync(directory), "raw", "test-results");
  for (const [index, scenario] of scenarios.entries()) {
    const { attempts } = scenario;
    if (
      scenario.outcome !== "expected" ||
      scenario.expectedStatus !== "passed" ||
      attempts.length !== 1 ||
      attempts[0].status !== "passed" ||
      attempts[0].retry !== 0
    ) {
      problems.push(`Scenario ${index + 1} did not pass on its first attempt`);
    }
    for (const [attemptIndex, attempt] of attempts.entries()) {
      const label = `Scenario ${index + 1}, attempt ${attemptIndex + 1}`;
      try {
        attempt.trace = copyTrace(
          attempt.trace,
          sourceRoot,
          artifact,
          `scenario-${index + 1}-attempt-${attemptIndex + 1}`,
        );
      } catch {
        attempt.trace = null;
        problems.push(`${label}: could not collect the trace ZIP`);
        continue;
      }
      if (attempt.status === "passed" && !attempt.trace) {
        problems.push(`${label}: trace ZIP is missing or invalid`);
      }
    }
  }

  const summary = {
    ...metadata,
    status: problems.length ? "failed" : "passed",
    scenarios,
    problems,
  };
  writeFileSync(join(artifact, "browser-evidence.json"), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const summary = collectEvidence(env.CALENDAR_BROWSER_EVIDENCE_DIR, {
    pr: env.PR_NUMBER,
    expectedHeadSha: env.EXPECTED_HEAD_SHA,
    actualHeadSha: env.ACTUAL_HEAD_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    browserOutcome: env.BROWSER_OUTCOME || "not-run",
  });
  console.log(`Browser evidence: ${summary.status}, ${summary.scenarios.length} scenarios`);
  for (const problem of summary.problems) console.error(problem);
  if (summary.status !== "passed") process.exitCode = 1;
}
