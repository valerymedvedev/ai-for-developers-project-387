import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ADMISSION_STEP, AGENT_JOB, LIMIT, MODEL_STEP, budgetFor, commandFromEvent, hasVisibleAdmission, runTitle,
} from "./opencode-pr-budget.mjs";
import {
  commentContext, commitMessage, commitSubject, eligiblePr, formatResult, modelFailure, publishResult,
  pushCommit, sameHead, stagePatch,
} from "./opencode-pr.mjs";

const owner = { type: "User", login: "valerymedvedev" };
const inline = "pull_request_review_comment";
const general = "issue_comment";
const repo = "valerymedvedev/project";
const head = "a".repeat(40);
const updatedHead = "b".repeat(40);
const createdAt = "2026-12-01T00:00:00Z";
const now = Date.parse("2026-12-21T00:00:00Z");
// The pre-commit hook exports repository-local Git variables, which must not
// redirect operations in the temporary fixture repositories.
const fixtureEnv = { ...process.env };
for (const key of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).trim().split("\n"))
  delete fixtureEnv[key];
const pr = {
  number: 14,
  state: "open",
  head: { sha: head, ref: "feat/pr", repo: { full_name: repo } },
  base: { ref: "master", repo: { full_name: repo } },
};

function event(name = general, comment = {}, target = pr.number) {
  return {
    action: "created",
    ...(name === inline ? { pull_request: { ...pr, number: target } } : {
      issue: { number: target, pull_request: {} },
    }),
    comment: { id: 1001, user: owner, body: "/oc проверь PR", ...comment },
  };
}

function run(id, { number = 14, attempt = 1, eventName = general, actor = owner, status = "completed" } = {}) {
  return {
    id,
    display_title: runTitle({ number, id: id + 1000 }),
    actor,
    event: eventName,
    status,
    run_attempt: attempt,
    workflow_id: 27,
    // These GitHub fields cannot identify the PR on issue_comment.
    head_sha: "c".repeat(40),
    pull_requests: [],
  };
}

function agent(runId, attempt, { conclusion = "success", step = "success", status = "completed" } = {}) {
  return {
    id: runId * 100 + attempt,
    name: AGENT_JOB,
    run_id: runId,
    run_attempt: attempt,
    status,
    conclusion,
    steps: [{ name: ADMISSION_STEP, status: "completed", conclusion: step }],
  };
}

function history(runs, jobs = {}, attemptOverrides = {}) {
  const paths = [];
  const api = async (path) => {
    paths.push(path);
    const match = /^actions\/runs\/(\d+)(?:\/attempts\/(\d+)(\/jobs\?per_page=100&page=1)?)?$/u.exec(path);
    if (match) {
      const [, id, attempt, listing] = match;
      const record = runs.find((entry) => entry.id === Number(id));
      if (!record) throw new Error("404");
      if (!attempt) return record;
      if (!listing) return { ...record, run_attempt: Number(attempt), ...attemptOverrides[`${id}/${attempt}`] };
      const entries = jobs[`${id}/${attempt}`] ?? [agent(Number(id), Number(attempt))];
      return { total_count: entries.length, jobs: entries };
    }
    const page = /^actions\/workflows\/27\/runs\?per_page=100&page=(\d+)$/u.exec(path);
    if (!page) throw new Error(`Unexpected API call ${path}`);
    return { total_count: runs.length, workflow_runs: runs.slice((Number(page[1]) - 1) * 100, Number(page[1]) * 100) };
  };
  return { api, paths };
}

function check(api, current, override = {}) {
  const command = commandFromEvent(current.event, event(current.event, { id: current.id + 1000 },
    Number(current.display_title.split(":")[1])));
  return budgetFor(api, command, {
    runId: current.id, runAttempt: current.run_attempt, createdAt, retentionDays: 90, now, ...override,
  });
}

test("first three alternating commands admit a model, the fourth does not", async () => {
  const runs = [];
  const model = [];
  for (let id = 1; id <= 4; id++) {
    const current = run(id, { eventName: id % 2 ? general : inline });
    runs.unshift(current);
    const { api } = history(runs);
    const decision = await check(api, current);
    assert.equal(decision.attempt, id);
    if (decision.allowed) model.push(id);
    else assert.equal(decision.stop, "limit_exhausted");
  }
  assert.deepEqual(model, [1, 2, 3]);
  assert.equal(LIMIT, 3);
});

test("a missing display_title on a previous admission cannot allow a fourth command", async () => {
  const current = run(4);
  const previous = run(2);
  const complete = history([current, run(3), previous, run(1)]);
  assert.deepEqual(await check(complete.api, current), {
    allowed: false, attempt: 4, stop: "limit_exhausted",
  });
  delete previous.display_title;
  const incomplete = history([current, run(3), previous, run(1)]);
  await assert.rejects(check(incomplete.api, current), /missing or invalid run title.*2/u);
  previous.display_title = "A human-readable title on a new PR job";
  await assert.rejects(check(incomplete.api, current), /unrecognized legacy run 2/u);
});

test("ignores a verified legacy job and an ordinary Issue with intact identity", async () => {
  const current = run(3);
  const legacy = { ...run(1), display_title: "Older PR without machine title" };
  const issue = { ...run(2), display_title: "opencode-issue:14:1002" };
  const { api, paths } = history([current, issue, legacy], {
    "1/1": [{ ...agent(1, 1), name: "agent", steps: [] }],
  });
  assert.deepEqual(await check(api, current), { allowed: true, attempt: 1 });
  assert.ok(!paths.some((path) => path.includes("runs/2/attempts/")));
  issue.event = inline;
  await assert.rejects(check(api, current), /invalid issue run 2/u);
});

test("re-runs charge only the exact attempts that admitted the agent", async () => {
  const current = run(5, { attempt: 4 });
  const publisherOnly = { ...agent(5, 2), name: "opencode-pr-publish-v1" };
  const { api, paths } = history([current], {
    "5/1": [agent(5, 1, { conclusion: "failure" })],
    "5/2": [publisherOnly],
    "5/3": [agent(5, 3, { step: "skipped" })],
  });
  assert.deepEqual(await check(api, current), { allowed: true, attempt: 2 });
  assert.ok(paths.some((path) => path.includes("/attempts/3/jobs")));
  assert.ok(!paths.some((path) => path.includes("/attempts/4/jobs")));
  assert.equal(await hasVisibleAdmission(api, 5, 4), true);
});

test("cancellation and timeout after admission still cost attempts; queued cancellation does not", async () => {
  const current = run(4);
  const { api } = history([current, run(3), run(2), run(1)], {
    "1/1": [agent(1, 1, { conclusion: "cancelled" })],
    "2/1": [agent(2, 1, { conclusion: "timed_out" })],
    "3/1": [],
  }, { "3/1": { conclusion: "cancelled" } });
  assert.deepEqual(await check(api, current), { allowed: true, attempt: 3 });
});

test("the owner and created command are required; issues are outside PR admission", async () => {
  const natural = event();
  for (const payload of [
    { ...natural, action: "edited" },
    event(general, { body: "/oc    " }),
    event(general, { user: { ...owner, type: "Bot" } }),
    event(general, { user: { ...owner, login: "someone-else" } }),
  ]) assert.equal(commandFromEvent(general, payload), null);
  assert.equal(commandFromEvent(general, {
    ...natural, issue: { number: 8 },
  }).issue, true);
  const current = run(4);
  const issue = { ...run(3), display_title: "opencode-issue:14:1003" };
  const { api, paths } = history([
    current, issue, run(2, { actor: { ...owner, type: "Bot" } }),
    run(1, { actor: { ...owner, login: "someone-else" } }),
  ]);
  assert.deepEqual(await check(api, current), { allowed: true, attempt: 1 });
  assert.ok(!paths.some((path) => path.includes("/attempts/")));
});

test("budget belongs to the PR number across push and reopen, not the head or the branch", async () => {
  const old = { ...run(1), head_sha: head };
  const reopened = { ...run(2, { eventName: inline }), head_sha: updatedHead };
  const separate = { ...run(3, { number: 15 }), head_sha: updatedHead };
  const { api } = history([separate, reopened, old]);
  assert.deepEqual(await check(api, reopened), { allowed: true, attempt: 2 });
  assert.deepEqual(await check(api, separate), { allowed: true, attempt: 1 });
});

test("paginates Actions history and fails closed on API failure, truncation and expired history", async () => {
  const current = run(103);
  const ignored = Array.from({ length: 101 }, (_, index) => run(index + 2, { number: 900 }));
  const { api, paths } = history([current, ...ignored, run(1)]);
  assert.deepEqual(await check(api, current), { allowed: true, attempt: 2 });
  assert.ok(paths.some((path) => path.endsWith("page=2")));
  await assert.rejects(check(async (path) => {
    if (path.endsWith("page=2")) throw new Error("Actions unavailable");
    return api(path);
  }, current), /Actions unavailable/u);
  await assert.rejects(check(async (path) => {
    if (path.endsWith("page=2")) return { total_count: 103, workflow_runs: [] };
    return api(path);
  }, current), /incomplete page/u);
  await assert.rejects(check(api, current, { retentionDays: 10 }), /retention window/u);
});

test("the next serialized job sees completed admission; an overlapping active job is ambiguous", async () => {
  const a = run(3);
  const b = run(4, { eventName: inline, status: "queued" });
  const queued = history([b, a, run(2), run(1)], {
    "4/1": [],
  });
  assert.deepEqual(await check(queued.api, a), { allowed: true, attempt: 3 });
  const overlapping = history([b, a, run(2), run(1)], {
    "3/1": [agent(3, 1, { status: "in_progress" })],
  });
  await assert.rejects(check(overlapping.api, b), /not finalized/u);
  assert.equal((await check(queued.api, b)).stop, "limit_exhausted");
});

test("inline context preserves original metadata and marks an old comment against a new head", () => {
  const payload = event(inline, {
    path: "apps/api/src/meeting-types.service.ts",
    line: null,
    start_line: 42,
    side: "RIGHT",
    original_line: 44,
    commit_id: head,
    original_commit_id: "d".repeat(40),
    diff_hunk: "@@ -42 +42 @@\n-старое\n+новое",
    in_reply_to_id: 999,
    body: "/opencode Исправь",
    html_url: "https://github.com/owner/repo/pull/14#discussion_r1001",
  });
  const { user, html_url, ...original } = payload.comment;
  const context = commentContext(commandFromEvent(inline, payload), payload, {
    ...pr, head: { ...pr.head, sha: updatedHead },
  });
  assert.deepEqual(context.comment, { ...original, permalink: html_url });
  assert.equal(context.head_at_event, head);
  assert.equal(context.head_for_analysis, updatedHead);
  assert.equal(context.outdated, true);
  const common = event();
  assert.equal(commentContext(commandFromEvent(general, common), common, pr).outdated, false);
});

test("outdated multiline comment keeps original_start_line and start_side without start_line", () => {
  const payload = event(inline, {
    path: "apps/api/src/bookings.service.ts",
    line: null,
    original_start_line: 41,
    original_line: 44,
    start_side: "LEFT",
    side: "LEFT",
    commit_id: head,
  });
  const context = commentContext(commandFromEvent(inline, payload), payload, {
    ...pr, head: { ...pr.head, sha: updatedHead },
  });
  assert.equal(context.outdated, true);
  assert.equal(context.comment.original_start_line, 41);
  assert.equal(context.comment.start_side, "LEFT");
  assert.ok(!Object.hasOwn(context.comment, "start_line"));
});

test("only a current same-repository PR branch may receive changes", () => {
  assert.equal(eligiblePr(pr, repo, 14, "master"), true);
  const bumped = { ...pr, head: { ...pr.head, sha: updatedHead } };
  assert.equal(sameHead(bumped, { head, branch: "feat/pr" }), false);
  assert.equal(sameHead(pr, { head, branch: "feat/pr" }), true);
  assert.equal(eligiblePr({ ...pr, state: "closed" }, repo, 14, "master"), false);
  for (const change of [{ ref: "master" }, { repo: { full_name: "fork/project" } }]) {
    assert.equal(eligiblePr({ ...pr, head: { ...pr.head, ...change } }, repo, 14, "master"), false);
  }
});

test("classifies stops and publishes the actual SHA, ordinal, limit and exact run attempt", async () => {
  const cases = [[124, "timeout"], [137, "timeout"], [1, "agent_failed"], [127, "infra"], [null, "infra"]];
  const runUrl = "https://github.com/valerymedvedev/project/actions/runs/27/attempts/2";
  const posted = [];
  const api = async (path, { body }) => {
    assert.equal(path, "issues/14/comments");
    posted.push(body);
    return { id: 1002, body };
  };
  for (const [status, reason] of cases) {
    assert.equal(modelFailure(status), reason);
    await publishResult(api, 14, formatResult({ reason, attempt: 2, head, runUrl }));
  }
  const limited = formatResult({ reason: "limit_exhausted", attempt: 4, head: updatedHead, analyzedHead: head, runUrl });
  await publishResult(api, 14, limited);
  assert.match(limited, /4.*предел: \*\*3\*\*.*Модель не запускалась/u);
  for (const body of posted) {
    assert.match(body, /нужен человек/u);
    assert.ok(body.includes(runUrl));
    assert.ok(body.includes(head));
  }
  await assert.rejects(publishResult(async () => ({}), 14, limited), /did not confirm/u);
});

test("workflow CLI reports timeout and rejects a generated DB and forced .env before packaging", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-pr-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./opencode-pr.mjs", import.meta.url));
  const eventFile = join(dir, "event.json");
  const output = join(dir, "output.txt");
  const published = join(dir, "published.txt");
  writeFileSync(eventFile, JSON.stringify({ ...event(), repository: { default_branch: "master" } }));
  const env = {
    ...fixtureEnv, PATH: `${dir}:${process.env.PATH}`, HOME: dir,
    GH_TOKEN: "read-fixture", AGENT_GITHUB_TOKEN: "pat-fixture",
    GITHUB_EVENT_PATH: eventFile, GITHUB_EVENT_NAME: general, GITHUB_OUTPUT: output,
    GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "2",
    GITHUB_SERVER_URL: "https://github.com", GITHUB_WORKSPACE: dir, RUNNER_TEMP: dir,
    MODEL: "openai/test", OPENAI_API_KEY: "model-fixture", OPENCODE_API_KEY: "another-provider",
    EXPECTED_HEAD: head, EXPECTED_BRANCH: "feat/pr", BUDGET_ATTEMPT: "2",
  };
  const execute = (step, extra = {}) => spawnSync(process.execPath, [script, step], {
    env: { ...env, ...extra }, encoding: "utf8",
  });
  mkdirSync(join(dir, "pr-work"));
  writeFileSync(join(dir, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const [, , cmd, route, ...args] = process.argv;
if (cmd !== "api" || process.env.GH_TOKEN !== "read-fixture" || process.env.AGENT_GITHUB_TOKEN) process.exit(1);
if (route === "repos/${repo}/pulls/14") console.log(${JSON.stringify(JSON.stringify({ ...pr, head: { ...pr.head, sha: updatedHead } }))});
else if (route === "repos/${repo}/issues/14/comments" && args[1] === "POST") {
  const body = args.at(-1).slice(5);
  fs.writeFileSync(${JSON.stringify(published)}, body);
  console.log(JSON.stringify({ id: 1002, body }));
} else process.exit(1);
`, { mode: 0o700 });
  writeFileSync(join(dir, "timeout"), `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (process.env.GH_TOKEN || process.env.AGENT_GITHUB_TOKEN || process.env.OPENCODE_API_KEY
    || process.env.OPENAI_API_KEY !== "model-fixture" || args[2] !== "480s" || args[3] !== "opencode") process.exit(99);
if (!fs.existsSync(path.join(process.env.HOME, "model-success"))) process.exit(124);
fs.writeFileSync(path.join(process.env.HOME, "opencode-pr/context/answer.md"), "Mock answer\\n");
fs.writeFileSync(path.join(process.env.HOME, "opencode-pr/context/commit-subject.txt"), "fix: preserve test output\\n");
fs.writeFileSync("sample.txt", "change\\n");
fs.writeFileSync(".env.example", "PUBLIC_BASE_URL=http://localhost\\n");
`, { mode: 0o700 });
  const checked = join(dir, "mise-checked");
  writeFileSync(join(dir, "mise"), `#!${process.execPath}
const fs = require("node:fs");
if (process.env.GH_TOKEN || process.env.AGENT_GITHUB_TOKEN || process.env.OPENAI_API_KEY ||
    process.env.OPENCODE_API_KEY || process.argv.slice(2).join(" ") !== "run check") process.exit(99);
fs.writeFileSync(${JSON.stringify(checked)}, process.cwd());
if (!fs.existsSync(${JSON.stringify(join(dir, "check-success"))})) process.exit(1);
`, { mode: 0o700 });
  const admission = execute("admit");
  assert.equal(admission.status, 1, admission.stderr);
  assert.match(admission.stderr, /head changed before admission/u);
  const model = execute("model");
  assert.equal(model.status, 1, model.stderr);
  assert.equal(readFileSync(output, "utf8"), "stop=timeout\n");
  assert.ok(!existsSync(join(dir, "opencode-pr-result")));
  const report = execute("publish", { STOP: "timeout", PUSH_OUTCOME: "skipped" });
  assert.equal(report.status, 0, report.stderr);
  const body = readFileSync(published, "utf8");
  assert.match(body, /нужен человек[\s\S]*`timeout`/u);
  assert.ok(body.includes(updatedHead));
  assert.ok(body.includes("/runs/42/attempts/2"));

  const git = (args) => execFileSync("git", args, {
    cwd: join(dir, "pr-work"), env: fixtureEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git(["init"]);
  git(["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-m", "fixture"]);
  const fixtureHead = git(["rev-parse", "HEAD"]);
  const result = join(dir, "opencode-pr-result");
  mkdirSync(result);
  writeFileSync(join(result, "changes.patch"), "");
  const readOnly = execute("check", { EXPECTED_HEAD: fixtureHead });
  assert.equal(readOnly.status, 0, readOnly.stderr);
  assert.ok(!existsSync(checked));
  rmSync(result, { recursive: true });

  mkdirSync(join(dir, "opencode-pr", "context"), { recursive: true });
  writeFileSync(join(dir, "model-success"), "");
  const work = join(dir, "pr-work");
  const db = join(work, "test.db");
  writeFileSync(db, Buffer.from("SQLite format 3\0fixture"));
  let blocked = execute("model", { EXPECTED_HEAD: fixtureHead });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /sensitive path/u);
  assert.ok(!existsSync(join(dir, "opencode-pr-result")));
  rmSync(db);
  writeFileSync(join(work, ".gitignore"), ".env\n");
  writeFileSync(join(work, ".env"), "TEST_PLACEHOLDER=fixture-only\n");
  git(["add", "-f", ".env"]);
  blocked = execute("model", { EXPECTED_HEAD: fixtureHead });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /sensitive path/u);
  assert.ok(!existsSync(join(dir, "opencode-pr-result")));
  rmSync(join(work, ".env"));

  const success = execute("model", { EXPECTED_HEAD: fixtureHead });
  assert.equal(success.status, 0, success.stderr);
  assert.equal(readFileSync(join(dir, "opencode-pr-result", "answer.md"), "utf8"), "Mock answer\n");
  const patch = readFileSync(join(dir, "opencode-pr-result", "changes.patch"), "utf8");
  assert.match(patch, /^\+change$/mu);
  assert.match(patch, /\+\+\+ b\/\.env\.example/u);
  assert.equal(readFileSync(join(dir, "opencode-pr-result", "commit-subject.txt"), "utf8"), "fix: preserve test output\n");
  const failedCheck = execute("check", { EXPECTED_HEAD: fixtureHead });
  assert.equal(failedCheck.status, 1, failedCheck.stderr);
  assert.match(failedCheck.stderr, /mise run check failed/u);
  assert.equal(readFileSync(checked, "utf8"), realpathSync(work));
  assert.match(readFileSync(output, "utf8"), /stop=agent_failed\n$/u);
  writeFileSync(join(dir, "check-success"), "");
  const successfulCheck = execute("check", { EXPECTED_HEAD: fixtureHead });
  assert.equal(successfulCheck.status, 0, successfulCheck.stderr);

  writeFileSync(eventFile, JSON.stringify({
    ...event(general, { body: "/oc Исправь; closes #7" }), repository: { default_branch: "master" },
  }));
  const failedPush = execute("push", { EXPECTED_HEAD: updatedHead });
  assert.equal(failedPush.status, 1);
  assert.match(failedPush.stderr, /GitHub API request failed: issues\/7/u);
  assert.doesNotMatch(readFileSync(output, "utf8"), /^sha=/mu);
  const infra = execute("publish", { EXPECTED_HEAD: updatedHead, PUSH_OUTCOME: "failure" });
  assert.equal(infra.status, 0, infra.stderr);
  assert.match(readFileSync(published, "utf8"), /нужен человек[\s\S]*`infra`/u);
});

test("publisher validates Conventional Commits and appends only a verified repository Issue", async () => {
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    const number = Number(path.split("/").at(-1));
    return {
      number, repository_url: `https://api.github.com/repos/${repo}`,
      state: "open", ...(number === 8 ? { pull_request: {} } : {}),
    };
  };
  const subject = "fix(booking): preserve retry after reload";
  const ownerPr = { ...pr, user: owner };
  assert.equal(await commitMessage(subject, ownerPr, "/oc Исправь; closes #7", repo, api), `${subject} (#7)`);
  assert.equal(await commitMessage(subject, { ...ownerPr, body: "- Связанные тикеты: #7" }, "/oc Исправь", repo, api), `${subject} (#7)`);
  const projectPr = { ...ownerPr, title: "COL-5: Booking", body: `- Закрывающие ссылки: Fixes https://github.com/${repo}/issues/7` };
  assert.equal(await commitMessage(subject, projectPr, "/oc Исправь", repo, api), `COL-5: ${subject} (#7)\n\n${subject} (#7)`);
  assert.equal(await commitMessage(subject, ownerPr, "/oc Fixes #8", repo, api), subject);
  assert.deepEqual(calls, ["issues/7", "issues/7", "issues/7", "issues/8"]);
  for (const command of ["/oc Closes #14", "/oc Fixes #7 and #9", "/oc Closes other/repo#7", "/oc Исправь, см. #7"]) {
    assert.equal(await commitMessage(subject, ownerPr, command, repo, api), subject);
  }
  assert.equal(calls.length, 4);
  await assert.rejects(commitMessage(subject, ownerPr, "/oc closes #7", repo,
    async () => { throw new Error("GitHub API unavailable"); }), /GitHub API unavailable/u);
  await assert.rejects(commitMessage(subject, ownerPr, "/oc closes #7", repo,
    async () => ({})), /did not confirm the identity/u);
  for (const rejected of [
    "fix: address OpenCode command on PR",
    "arbitrary title",
    "fix: preserve retries (#14)",
    "fix: preserve retries\n\nCloses #7",
    "fix: preserve re\u202etries",
    "fix: preserve retries\x00",
  ]) assert.throws(() => commitSubject(rejected), /Conventional Commit/u);
});

test("validates a patch in a bare repository and rejects a normal push after a branch advance or rewind", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-pr-push-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runGit = (...args) => execFileSync("git", args, {
    cwd: dir, env: fixtureEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const git = (args) => runGit(...args).trim();
  const commit = (...args) => git(["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", ...args]);
  git(["init", "-b", "feature"]);
  writeFileSync(join(dir, "file.txt"), "before\n");
  git(["add", "file.txt"]);
  commit("initial");
  const previous = git(["rev-parse", "HEAD"]);
  writeFileSync(join(dir, "file.txt"), "at head\n");
  git(["add", "file.txt"]);
  commit("PR head");
  const pinned = git(["rev-parse", "HEAD"]);
  const bare = join(dir, "target.git");
  git(["clone", "--bare", dir, bare]);
  git(["clone", "--bare", dir, join(dir, "publish.git")]);
  writeFileSync(join(dir, "file.txt"), "after\n");
  const patchPath = join(dir, "result.patch");
  writeFileSync(patchPath, runGit("diff", "--binary"));
  const publisher = join(dir, "publish.git");
  const tree = stagePatch(publisher, pinned, patchPath, fixtureEnv);
  const sha = git(["-C", publisher, "-c", "user.name=Test", "-c", "user.email=test@example.org",
    "commit-tree", tree, "-p", pinned, "-m", "trusted commit"]);
  const args = { sha, head: pinned, branch: "feature", env: fixtureEnv };
  git(["-C", bare, "update-ref", "refs/heads/feature", previous]);
  assert.throws(() => pushCommit(publisher, bare, args));
  assert.equal(git(["-C", bare, "rev-parse", "feature"]), previous);
  git(["-C", bare, "update-ref", "refs/heads/feature", pinned]);
  pushCommit(publisher, bare, args);
  assert.equal(git(["-C", bare, "show", "feature:file.txt"]), "after");
  assert.throws(() => pushCommit(publisher, bare, args));
  assert.equal(git(["-C", bare, "rev-parse", "feature"]), sha);
  writeFileSync(patchPath, "diff --git a/.github/workflows/test.yml b/.github/workflows/test.yml\nnew file mode 100644\n--- /dev/null\n+++ b/.github/workflows/test.yml\n@@ -0,0 +1 @@\n+name: test\n");
  assert.throws(() => stagePatch(publisher, pinned, patchPath, fixtureEnv), /Workflow edits/u);
  for (const file of ["test.db", "calendar.sqlite3-wal", ".env", ".env.production", "deploy.key"]) {
    writeFileSync(join(dir, file), "non-secret fixture\n");
    git(["add", "-f", file]);
    writeFileSync(patchPath, runGit("diff", "--cached", "--binary", pinned));
    assert.throws(() => stagePatch(publisher, pinned, patchPath, fixtureEnv), /sensitive path/u);
    git(["rm", "--cached", "--", file]);
  }
  writeFileSync(join(dir, "database.dat"), Buffer.from("SQLite format 3\0fixture"));
  git(["add", "database.dat"]);
  writeFileSync(patchPath, runGit("diff", "--cached", "--binary", pinned));
  assert.throws(() => stagePatch(publisher, pinned, patchPath, fixtureEnv), /database or a credential/u);
  git(["rm", "--cached", "--", "database.dat"]);
  writeFileSync(join(dir, ".env.example"), `TOKEN=ghp_${"x".repeat(36)}\n`);
  git(["add", "-f", ".env.example"]);
  writeFileSync(patchPath, runGit("diff", "--cached", "--binary", pinned));
  assert.throws(() => stagePatch(publisher, pinned, patchPath, fixtureEnv), /database or a credential/u);
});

test("workflow shares the PR lock and only exposes a model step after an Actions admission", () => {
  const workflow = readFileSync(new URL("../.github/workflows/opencode.yml", import.meta.url), "utf8");
  assert.match(workflow, /group: [^\n]*(?:\n[ \t]+)?[^\n]*format\('opencode-pr-budget-\{0\}', github\.event\.issue\.number \|\| github\.event\.pull_request\.number\)/u);
  assert.match(workflow, /cancel-in-progress: false/u);
  assert.match(workflow, /github\.event_name == 'issue_comment' && !github\.event\.issue\.pull_request/u);
  assert.ok(workflow.includes(`name: ${ADMISSION_STEP}`));
  assert.ok(workflow.includes(`name: ${MODEL_STEP}`));
  const prWorkflow = workflow.split("\n  pr-agent:\n")[1];
  const [agent, publisher] = prWorkflow.split("\n  pr-publish:\n");
  assert.match(agent, /actions: read/u);
  assert.doesNotMatch(agent, /AGENT_GITHUB_TOKEN/u);
  assert.match(agent, /if: steps\.admit\.outcome == 'success'/u);
  assert.match(agent, /if: steps\.confirm\.outcome == 'success'/u);
  assert.match(agent, /run: node trusted\/scripts\/opencode-pr\.mjs check/u);
  assert.match(agent, /name: Transfer validated PR result\n\s+if: steps\.check\.outcome == 'success'/u);
  assert.match(publisher, /AGENT_GITHUB_TOKEN/u);
  assert.doesNotMatch(publisher, /OPENAI_API_KEY|OPENCODE_API_KEY/u);
  assert.doesNotMatch(publisher, /mise run check|opencode-pr\.mjs check/u);
});
