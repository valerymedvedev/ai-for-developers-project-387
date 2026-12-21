import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkpointMessage, implementationCommand, prepareImplementation, resumeState } from "./opencode-implement-plan.mjs";
import { applyCheckpoints, checkpoint, implementationModel, seal, verifyCheckpoint } from "./opencode-implement-spec.mjs";
import { pushCommit } from "./opencode-pr.mjs";

const repo = "valerymedvedev/calendar-fixture";
const url = `https://github.com/${repo}`;
const repository = `https://api.github.com/repos/${repo}`;
const owner = { login: "valerymedvedev", type: "User" };
const fixtureSha = "a".repeat(40);
const event = {
  action: "created",
  repository: { full_name: repo, default_branch: "master" },
  issue: { number: 31 },
  comment: { user: owner, body: "/oc implement-spec #32" },
};
const command = implementationCommand("issue_comment", event);

function graph(base = fixtureSha) {
  const issue = (number, body = "Условия приёмки") => ({
    id: 1000 + number, number, title: `Issue ${number}`, body, repository_url: repository, state: "open",
  });
  const data = {
    "git/matching-refs/heads/master": [{ ref: "refs/heads/master", object: { sha: base } }],
    "git/matching-refs/heads/implement-spec/32": [],
    "issues/31": issue(31),
    "issues/32": issue(32, `Исходное обращение: ${url}/issues/31`),
    "issues/41": issue(41, "Спецификация: #32"),
    "issues/42": issue(42, "Спецификация: #32"),
    "issues/43": issue(43, "Спецификация: #32"),
    "issues/32/sub_issues": [issue(41), issue(42), issue(43)],
    "issues/31/comments": [{
      id: 1234, user: owner, author_association: "OWNER", issue_url: `${repository}/issues/31`,
      body: "### Спецификация\n- #32\n\n### Утверждённые тикеты\n- #41\n- #42\n- #43\n",
    }],
    "issues/41/dependencies/blocked_by": [],
    "issues/42/dependencies/blocked_by": [],
    "issues/43/dependencies/blocked_by": [issue(42), issue(41)],
  };
  const api = async (path) => {
    assert.ok(Object.hasOwn(data, path), `Unexpected request: ${path}`);
    return structuredClone(data[path]);
  };
  return { data, prepare: (cmd = command) => prepareImplementation(api, api, repo, "master", base, cmd) };
}

test("only a newly created explicit owner command in an ordinary Issue selects implementation", () => {
  assert.equal(command.spec, 32);
  assert.equal(command.branch, "implement-spec/32");
  const parse = (patch) => implementationCommand("issue_comment", { ...event, ...patch });
  assert.equal(parse({ action: "edited" }), null);
  assert.equal(parse({ issue: { ...event.issue, pull_request: {} } }), null);
  assert.equal(parse({ comment: { ...event.comment, user: { ...owner, type: "Bot" } } }), null);
  assert.equal(parse({ comment: { ...event.comment, user: { ...owner, login: "someone" } } }), null);
  assert.equal(parse({ comment: { ...event.comment, body: "/oc implement-spec #32 extra" } }), null);
  assert.equal(parse({ comment: { ...event.comment, body: `/opencode implement-spec #32 resume ${fixtureSha}` } }).resume, fixtureSha);
});

test("preflight verifies the exact approved graph and fails closed on stale or foreign inputs", async () => {
  const approved = await graph().prepare();
  assert.deepEqual(approved.tickets.map(({ number, blockedBy }) => [number, blockedBy]), [
    [41, []], [42, []], [43, [41, 42]],
  ]);
  assert.equal(approved.approval.url, `${url}/issues/31#issuecomment-1234`);
  for (const [mutate, expected] of [
    [(d) => { d["issues/31/comments"][0].author_association = "MEMBER"; }, /owner approval/u],
    [(d) => { d["issues/31/comments"][0].issue_url = `${repository}/issues/33`; }, /owner approval/u],
    [(d) => { d["issues/31/comments"][0].body = d["issues/31/comments"][0].body.replace("#43", "#44"); }, /owner approval/u],
    [(d) => { d["issues/32"].body = "A different originating Issue #33"; }, /originating Issue/u],
    [(d) => { d["issues/42"].repository_url += "-fork"; }, /Issue #42/u],
    [(d) => { d["issues/43/dependencies/blocked_by"][0].repository_url += "-fork"; }, /unapproved dependency/u],
    [(d) => { d["issues/41/dependencies/blocked_by"] = [d["issues/43"]]; }, /cycle/u],
    [(d) => { d["git/matching-refs/heads/master"][0].object.sha = "b".repeat(40); }, /default branch changed/u],
    [(d) => { d["git/matching-refs/heads/implement-spec/32"] = [{ ref: "refs/heads/implement-spec/32", object: { sha: "b".repeat(40) } }]; }, /explicit resume/u],
  ]) {
    const f = graph();
    mutate(f.data);
    await assert.rejects(f.prepare(), expected);
  }
});

test("resume refuses changed requirements of an already completed ticket", async () => {
  const f = graph();
  const plan = await f.prepare();
  const published = "b".repeat(40);
  f.data["git/matching-refs/heads/implement-spec/32"] = [
    { ref: "refs/heads/implement-spec/32", object: { sha: published } },
  ];
  f.data[`compare/${fixtureSha}...${published}`] = {
    status: "ahead", total_commits: 1, merge_base_commit: { sha: fixtureSha },
    commits: [{
      sha: published, parents: [{ sha: fixtureSha }],
      commit: { message: checkpointMessage("feat: add a fixture ticket", 32, 41, plan.assignment) },
    }],
  };
  const resume = { ...command, resume: published };
  f.data["issues/32/sub_issues"].reverse();
  f.data["issues/43/dependencies/blocked_by"].reverse();
  const continued = await f.prepare(resume);
  assert.deepEqual(continued.completed, [41]);
  assert.equal(continued.start, published);
  assert.equal(continued.assignment, plan.assignment);
  const baseline = structuredClone(f.data);
  for (const [change, mutate] of [
    ["completed ticket", (data) => { data["issues/41"].body += "\nНовый обязательный критерий приёмки."; }],
    ["specification", (data) => { data["issues/32"].body += "\nНовый пункт спецификации."; }],
    ["approval", (data) => { data["issues/31/comments"][0].body += "\nУточнённое согласование."; }],
    ["removed dependency", (data) => { data["issues/43/dependencies/blocked_by"].pop(); }],
    ["source issue", (data) => { data["issues/31"].body += "\nНовый контекст обращения."; }],
  ]) {
    Object.assign(f.data, structuredClone(baseline));
    mutate(f.data);
    await assert.rejects(f.prepare(resume), /approved assignment changed/iu, change);
  }
  Object.assign(f.data, structuredClone(baseline));
  const previousCommit = f.data[`compare/${fixtureSha}...${published}`].commits[0].commit;
  previousCommit.message = previousCommit.message.replace(/^Implement-Assignment: .*\n/mu, "");
  await assert.rejects(f.prepare(resume), /Incompatible checkpoint metadata/u);
});

test("rejects a foreign sub-issue even when a local issue has the same number", async () => {
  const f = graph();
  f.data["issues/32/sub_issues"][0].repository_url = "https://api.github.com/repos/other/fixture";
  await assert.rejects(f.prepare(), /sub-issue #41/iu);
});

test("rejects a sub-issue whose GitHub identity does not match the fetched Issue", async () => {
  const f = graph();
  f.data["issues/32/sub_issues"][0].id += 100;
  await assert.rejects(f.prepare(), /sub-issue #41 does not match/u);
});

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "implement-spec-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, PATH: `${root}:${process.env.PATH}` };
  const local = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" });
  for (const key of local.trim().split("\n")) delete env[key];
  const git = (cwd, ...args) => execFileSync("git", args, {
    cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const repoDir = join(root, "work");
  const directory = join(root, "run");
  mkdirSync(repoDir);
  mkdirSync(directory);
  git(repoDir, "init", "-b", "implement-spec/32");
  const commit = (subject) => git(repoDir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
    "commit", "--allow-empty", "-m", subject);
  commit("fixture base");
  return { root, env, git, directory, repoDir, commit, base: git(repoDir, "rev-parse", "HEAD") };
}

test("only a verified, dependency-ready checkpoint survives failure and can be published and resumed", async (t) => {
  const f = temp(t);
  const { root, git, directory, env, repoDir, commit, base } = f;
  const g = graph(base);
  const plan = await g.prepare();
  writeFileSync(join(directory, "plan.json"), JSON.stringify(plan));
  writeFileSync(join(directory, "checkpoints.json"), "[]");
  for (const ticket of [41, 42, 43]) {
    writeFileSync(join(directory, `ticket-${ticket}.md`), "## Red\nFocused fixture failed on the old behavior.\n\n## Green\nSame test passed after the change.\n");
  }
  writeFileSync(join(root, "mise"), `#!/bin/sh
test -z "\${OPENAI_API_KEY:-}\${AGENT_GITHUB_TOKEN:-}\${GH_TOKEN:-}" || exit 99
case "$*" in
  "exec -- npm ci") exit 0 ;;
  "run check") test ! -e "$HOME/check-fails" ;;
  *) exit 67 ;;
esac
`, { mode: 0o700 });
  const secrets = { ...env, OPENAI_API_KEY: "fake-provider-key", AGENT_GITHUB_TOKEN: "fake-pat", GH_TOKEN: "fake-token" };
  assert.throws(() => checkpoint(directory, repoDir, "43", secrets), /still blocked/u);
  writeFileSync(join(repoDir, "filters.txt"), "by type and email\n");
  git(repoDir, "add", "filters.txt");
  commit("feat: filter calendar fixtures (#41)");
  checkpoint(directory, repoDir, "41", secrets);
  writeFileSync(join(repoDir, "phone.txt"), "optional\n");
  git(repoDir, "add", "phone.txt");
  commit("feat: accept optional phone fixtures (#42)");
  writeFileSync(join(root, "check-fails"), "");
  assert.throws(() => checkpoint(directory, repoDir, "42", secrets), /previous checkpoint/u);
  const saved = seal(directory, repoDir, plan, env);
  assert.deepEqual(saved.completed, [41]);
  assert.throws(() => verifyCheckpoint(repoDir, directory, saved.sha, secrets), /Independent checkpoint verification failed/u);
  const publish = join(root, "publish.git");
  git(root, "clone", "--bare", repoDir, publish);
  const payload = JSON.parse(saved.contents);
  const result = applyCheckpoints(publish, plan, payload, env);
  assert.deepEqual(result.completed, [41]);
  assert.equal(git(publish, "show", `${result.sha}:filters.txt`), "by type and email");
  assert.throws(() => git(publish, "show", `${result.sha}:phone.txt`));
  const remote = join(root, "remote.git");
  git(root, "init", "--bare", remote);
  pushCommit(publish, remote, { sha: result.sha, head: "0".repeat(40), branch: command.branch, env });
  assert.equal(git(remote, "rev-parse", `refs/heads/${command.branch}`), result.sha);
  const message = git(publish, "log", "-1", "--format=%B", result.sha);
  assert.match(message, /^feat: filter calendar fixtures \(#41\)/u);
  const comparison = { status: "ahead", merge_base_commit: { sha: base }, total_commits: 1,
    commits: [{ sha: result.sha, parents: [{ sha: base }], commit: { message } }] };
  assert.deepEqual(resumeState(comparison, { ...plan, start: result.sha }), { completed: [41], reviewed: false });
  g.data["git/matching-refs/heads/implement-spec/32"] = [{ ref: "refs/heads/implement-spec/32", object: { sha: result.sha } }];
  g.data[`compare/${base}...${result.sha}`] = comparison;
  assert.deepEqual((await g.prepare({ ...command, resume: result.sha })).completed, [41]);
  const tampered = structuredClone(payload);
  tampered.steps[0].ticket = 43;
  assert.throws(() => applyCheckpoints(publish, plan, tampered, env), /still blocked/u);
  const wrongTree = structuredClone(payload);
  wrongTree.steps[0].tree = fixtureSha;
  assert.throws(() => applyCheckpoints(publish, plan, wrongTree, env), /does not reproduce/u);

  rmSync(join(root, "check-fails"));
  verifyCheckpoint(repoDir, directory, saved.sha, secrets);
  checkpoint(directory, repoDir, "42", secrets);
  mkdirSync(join(repoDir, ".github", "workflows"), { recursive: true });
  const file = ".github/workflows/fixture.yml";
  writeFileSync(join(repoDir, file), "name: fixture\n");
  git(repoDir, "add", file);
  commit("feat: add forbidden fixture workflow (#43)");
  assert.throws(() => checkpoint(directory, repoDir, "43", secrets), /Workflow edits/u);
  git(repoDir, "rm", file);
  writeFileSync(join(repoDir, "search.txt"), "find phone digits\n");
  git(repoDir, "add", "search.txt");
  commit("feat: find phone fixture digits (#43)");
  checkpoint(directory, repoDir, "43", secrets);
  writeFileSync(join(directory, "review.md"), "## Standards\nConforms.\n\n## Spec\nMatches approved criteria.\n");
  checkpoint(directory, repoDir, "review", secrets);
  const final = seal(directory, repoDir, plan, env);
  assert.equal(final.reviewed, true);
  const finished = applyCheckpoints(publish, plan, JSON.parse(final.contents), env);
  assert.equal(finished.reviewed, true);
  assert.throws(() => pushCommit(publish, remote, {
    sha: finished.sha, head: "0".repeat(40), branch: command.branch, env,
  }));
  assert.equal(git(remote, "rev-parse", `refs/heads/${command.branch}`), result.sha);
});

test("implementation only exposes the selected OpenAI model; Luna remains the default", () => {
  assert.deepEqual(implementationModel(), implementationModel("openai/gpt-6-luna"));
  for (const id of ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"]) {
    const selected = implementationModel(`openai/${id}`);
    assert.equal(selected.model, `implement-spec/${id}`);
    const provider = selected.providers["implement-spec"];
    assert.deepEqual(Object.keys(provider.models), [id]);
    assert.deepEqual(provider.env, ["OPENAI_API_KEY"]);
    assert.equal(provider.settings.baseURL, "https://api.openai.com/v1");
  }
  for (const value of ["openai/gpt-6-sol", "openai/gpt-6.2-sol#high", "opencode/deepseek-v4.1-flash", " openai/gpt-6.2-sol"])
    assert.throws(() => implementationModel(value), /Unsupported IMPLEMENT_SPEC_MODEL/u);
});

test("the workflow-selected model is called once without GitHub credentials and is skipped on Re-run", async (t) => {
  const f = temp(t);
  const plan = await graph(f.base).prepare();
  const body = JSON.stringify(plan);
  // The workflow passes the digest of the verified plan, never a model-provided hash.
  writeFileSync(join(f.directory, "plan.json"), body);
  f.git(f.repoDir, "switch", "-c", "fixture-base");
  f.git(f.repoDir, "branch", "-d", "implement-spec/32");
  writeFileSync(join(f.root, "event.json"), JSON.stringify(event));
  const output = join(f.root, "output");
  writeFileSync(join(f.root, "timeout"), `#!/bin/sh
test "$1 $2 $3 $4" = "-k 10s 2700s opencode" || exit 99
test -z "\${AGENT_GITHUB_TOKEN:-}\${GH_TOKEN:-}" || exit 99
test "$OPENAI_API_KEY" = "fixture" || exit 99
test "$OPENCODE_CONFIG_PROJECT_DISABLE" = "1" || exit 99
while [ "$#" -gt 0 ] && [ "$1" != "--model" ]; do shift; done
printf '%s\\n' "$2" >> "$HOME/calls"
exit 124
`, { mode: 0o700 });
  const env = {
    ...f.env, IMPLEMENT_DIR: f.directory, IMPLEMENT_WORKSPACE: f.repoDir,
    GITHUB_EVENT_PATH: join(f.root, "event.json"), GITHUB_EVENT_NAME: "issue_comment",
    GITHUB_REPOSITORY: repo, GITHUB_SHA: f.base, GITHUB_RUN_ATTEMPT: "1", GITHUB_OUTPUT: output,
    OPENAI_API_KEY: "fixture", GH_TOKEN: "read-fixture", AGENT_GITHUB_TOKEN: "pat-fixture",
    IMPLEMENT_SPEC_MODEL: "openai/gpt-6.2-sol", AGENT_MODEL: "openai/gpt-6.1-terra",
    EXPECTED_PLAN: createHash("sha256").update(body).digest("hex"),
  };
  const script = fileURLToPath(new URL("./opencode-implement-spec.mjs", import.meta.url));
  const run = (attempt, selected = env.IMPLEMENT_SPEC_MODEL) => spawnSync(process.execPath, [script, "model"], {
    env: { ...env, GITHUB_RUN_ATTEMPT: attempt, IMPLEMENT_SPEC_MODEL: selected }, encoding: "utf8",
  });
  const rejected = run("1", "openai/not-approved");
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /Unsupported IMPLEMENT_SPEC_MODEL/u);
  const first = run("1");
  assert.equal(first.status, 1, first.stderr);
  assert.equal(readFileSync(output, "utf8"), "stop=timeout\n");
  assert.equal(run("2").status, 0);
  assert.equal(readFileSync(join(f.root, "calls"), "utf8"), "implement-spec/gpt-6.2-sol\n");
});

test("the trusted publisher uses the PAT only for verified Git and draft operations", async (t) => {
  const f = temp(t);
  const { root, env, git, repoDir, directory, base } = f;
  const remote = join(root, "origin.git");
  git(root, "init", "--bare", remote);
  git(repoDir, "push", remote, "HEAD:refs/heads/master");
  git(root, "config", "--global", `url.${remote}.insteadOf`, `${url}.git`);
  const g = graph(base);
  const plan = await g.prepare();
  writeFileSync(join(directory, "plan.json"), JSON.stringify(plan));
  writeFileSync(join(directory, "checkpoints.json"), "[]");
  writeFileSync(join(directory, "ticket-41.md"), "## Red\nfixture failed\n\n## Green\nfixture passed\n");
  writeFileSync(join(root, "mise"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(repoDir, "sample.txt"), "checkpoint\n");
  git(repoDir, "add", "sample.txt");
  f.commit("feat: add a fixture checkpoint (#41)");
  checkpoint(directory, repoDir, "41", env);
  const saved = seal(directory, repoDir, plan, env);
  writeFileSync(join(root, "implement-spec-result.json"), saved.contents);
  writeFileSync(join(root, "event.json"), JSON.stringify(event));
  writeFileSync(join(root, "graph.json"), JSON.stringify(g.data));
  writeFileSync(join(root, "gh"), `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const [api, ...args] = process.argv.slice(2);
const respond = (body) => console.log(JSON.stringify(body));
const home = process.env.HOME;
if (api !== 'api' || process.env.AGENT_GITHUB_TOKEN || process.env.OPENAI_API_KEY) process.exit(9);
if (args[0] === 'user' && process.env.GH_TOKEN === 'pat-fixture') {
  respond(${JSON.stringify(owner)});
} else if (args[0] === '--method' && args[1] === 'POST' && args[2] === 'repos/${repo}/pulls' && process.env.GH_TOKEN === 'pat-fixture') {
  const request = JSON.parse(readFileSync(0,'utf8'));
  if (!request.draft || request.head !== '${command.branch}' || request.base !== 'master') process.exit(9);
  writeFileSync(home+'/draft.json', JSON.stringify(request));
  const sha = execFileSync('git',['--git-dir='+home+'/origin.git','rev-parse','refs/heads/'+request.head],{encoding:'utf8'}).trim();
  respond({draft: true, number: 61, head: {sha}});
} else if (process.env.GH_TOKEN === 'read-fixture') {
  const [route,query] = args[0].replace(/^repos\\/${repo.replace("/", "\\/")}\\//,'').split('?');
  if (route === 'pulls') {
    const params = new URLSearchParams(query);
    if (params.get('state') !== 'all' || params.get('page') !== '1') process.exit(9);
    respond([]);
  } else if (args[2] === 'POST' && args[0] === 'repos/${repo}/issues/31/comments') {
    const body = args.at(-1).slice(5);
    writeFileSync(home+'/report.md', body);
    respond({id: 62, body});
  } else {
    respond(JSON.parse(readFileSync(home+'/graph.json','utf8'))[route]);
  }
} else process.exit(9);
`, { mode: 0o700 });
  const output = join(root, "output");
  const execute = (step, extra = {}) => spawnSync(process.execPath, [
    fileURLToPath(new URL("./opencode-implement-spec.mjs", import.meta.url)), step,
  ], {
    env: {
      ...env, RUNNER_TEMP: root, GITHUB_WORKSPACE: root,
      GITHUB_EVENT_PATH: join(root, "event.json"), GITHUB_EVENT_NAME: "issue_comment",
      GITHUB_REPOSITORY: repo, GITHUB_SHA: base, GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "71",
      GITHUB_SERVER_URL: "https://github.com", GITHUB_OUTPUT: output,
      EXPECTED_PLAN: JSON.parse(saved.contents).plan, GH_TOKEN: "read-fixture", ...extra,
    },
    encoding: "utf8",
  });
  const published = execute("publish", { AGENT_GITHUB_TOKEN: "pat-fixture" });
  assert.equal(published.status, 0, published.stderr);
  const outputs = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("=")));
  assert.equal(git(remote, "rev-parse", `refs/heads/${command.branch}`), outputs.sha);
  assert.equal(git(remote, "rev-parse", "refs/heads/master"), base);
  assert.equal(outputs.pr, `${url}/pull/61`);
  const { body: draft } = JSON.parse(readFileSync(join(root, "draft.json")));
  assert.doesNotMatch(draft, /Closes #/u);
  assert.notEqual(saved.sha, outputs.sha);
  assert.ok(draft.includes(`Проверенный локальный SHA: \`${saved.sha}\``));
  assert.ok(draft.includes(`Опубликованный head SHA: \`${outputs.sha}\``));
  assert.ok(draft.includes(`Дерево Git совпадает с проверенной локальной точкой: \`${saved.steps.at(-1).tree}\``));
  assert.match(draft, /Независимые проверки CI опубликованного SHA: ожидаются/u);
  const report = execute("report", {
    STOP: "timeout", PUBLISHED_SHA: outputs.sha, PUBLISHED_TICKETS: outputs.completed, DRAFT_PR: outputs.pr,
  });
  assert.equal(report.status, 0, report.stderr);
  const message = readFileSync(join(root, "report.md"), "utf8");
  assert.ok(message.includes(outputs.sha));
  assert.match(message, /timeout[\s\S]*#41[\s\S]*actions\/runs\/71\/attempts\/1/u);

  g.data["git/matching-refs/heads/implement-spec/32"] = [
    { ref: `refs/heads/${command.branch}`, object: { sha: outputs.sha } },
  ];
  writeFileSync(join(root, "graph.json"), JSON.stringify(g.data));
  writeFileSync(join(root, "event.json"), JSON.stringify({
    ...event, comment: { ...event.comment, body: `${event.comment.body} resume ${fixtureSha}` },
  }));
  const refused = execute("prepare");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /requested resume SHA does not match/u);
  assert.doesNotMatch(readFileSync(output, "utf8"), /^resume-sha=/mu);
  const failedResume = execute("report", { STOP: "infra", INITIAL_TICKETS: "41" });
  assert.equal(failedResume.status, 0, failedResume.stderr);
  const failedMessage = readFileSync(join(root, "report.md"), "utf8");
  assert.ok(failedMessage.includes(`Запрошенный SHA для resume: \`${fixtureSha}\``));
  assert.match(failedMessage, /Точка возобновления не подтверждена.*Нужен человек/u);
  assert.match(failedMessage, /Опубликованный head SHA: новая точка не опубликована/u);
  assert.doesNotMatch(failedMessage, /Подтверждённая GitHub точка|#41/u);
});

test("the long-running workflow leaves the PAT to a distinct publisher and transfers validated progress after failure", () => {
  const workflow = readFileSync(new URL("../.github/workflows/opencode.yml", import.meta.url), "utf8");
  const [agent, publisher] = workflow.split("\n  implement-spec:\n")[1].split("\n  implement-publish:\n");
  assert.match(agent, /github\.run_attempt == 1/u);
  assert.match(agent, /IMPLEMENT_SPEC_MODEL: \$\{\{ vars\.IMPLEMENT_SPEC_MODEL \|\| 'openai\/gpt-6-luna' \}\}/u);
  assert.doesNotMatch(agent, /vars\.AGENT_MODEL/u);
  assert.match(agent, /timeout-minutes: 60/u);
  assert.match(agent, /!cancelled\(\) && steps\.model\.outcome != 'skipped'/u);
  assert.doesNotMatch(agent, /AGENT_GITHUB_TOKEN/u);
  const publish = publisher.split("\n  pr-agent:\n")[0];
  assert.match(publish, /github\.run_attempt == 1/u);
  assert.match(publish, /timeout-minutes: 5/u);
  assert.match(publish, /AGENT_GITHUB_TOKEN/u);
  assert.doesNotMatch(publish, /OPENAI_API_KEY|mise run check/u);
});
