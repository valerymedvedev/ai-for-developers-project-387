import assert from "node:assert/strict";
import { rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "./opencode-review.mjs";

const repo = "valerymedvedev/ai-for-developers-project-387";
const root = `repos/${repo}`;
const number = "42";
const endpoint = `${root}/pulls/${number}`;
const issueEndpoint = `${root}/issues/${number}`;
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const otherSha = "c".repeat(40);
const runId = "111";
const ghUrl = `https://github.com/${repo}`;
const issueUrl = `https://api.github.com/${issueEndpoint}`;
const artifactName = `pr-42-browser-${headSha}-${runId}-1`;
const file = "apps/api/src/sample.ts";
const result = {
  findings: [
    {
      priority: "P1",
      file,
      line: 2,
      conditions: "Два запроса одновременно.",
      impact: "Сохраняется лишняя запись.",
      basis: "Тест конкуренции.",
      verification: "Повторить два запроса.",
    },
  ],
  unverified: [],
  risks: ["Не проверялась миграция старой базы."],
};

function readMaterials(directory) {
  const path = join(directory, "materials");
  const manifest = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8"));
  const sections = new Map();
  const receipts = [];
  for (const part of manifest.parts) {
    const content = readFileSync(join(path, part.file), "utf8");
    assert.equal(Buffer.byteLength(content), part.bytes);
    const lines = content.trimEnd().split("\n");
    lines.shift();
    receipts.push(lines.pop().replace(/^Receipt: /u, ""));
    sections.set(part.section, [...(sections.get(part.section) ?? []), lines.join("\n")]);
  }
  const context = Object.fromEntries(
    Array.from(sections, ([section, chunks]) => [
      section === "changes" ? "files" : section,
      JSON.parse(chunks.join("\n").replace(/\n↪ /gu, "")),
    ]),
  );
  return { manifest, context, receipts };
}

function fixture(t) {
  const pr = {
    number: 42,
    title: "Синтетический PR",
    html_url: `${ghUrl}/pull/42`,
    state: "open",
    draft: false,
    user: { type: "User", login: "valerymedvedev" },
    base: { ref: "master", sha: baseSha, repo: { full_name: repo } },
    head: { ref: "human-or-agent", sha: headSha, repo: { full_name: repo } },
    changed_files: 1,
    body: [
      `- Исходное Issue: [обращение](${ghUrl}/issues/101)`,
      "- Спецификация: #102",
      "- Связанные тикеты: #103, #104",
      `- Согласование человеком (ссылка на комментарий): ${ghUrl}/issues/101#issuecomment-601`,
    ].join("\n"),
  };
  const comments = [];
  const inline = [];
  const reviews = [];
  const threads = [];
  const requests = [];
  const documents = [];
  const checkRuns = [
    { name: "opencode-pr-review", status: "in_progress" },
    { name: "Independent check", status: "queued" },
  ];
  const statuses = [
    { context: "deploy", state: "failure" },
    { context: "deploy", state: "success" },
  ];
  const jobs = [
    { name: "pr-check", status: "completed", conclusion: "success" },
    { name: "pr-e2e", status: "completed", conclusion: "success" },
    { name: "pr-docker", status: "completed", conclusion: "success" },
    { name: "pr-browser-head", status: "completed", conclusion: "success" },
  ];
  const artifacts = [{ id: 12, name: artifactName, expired: false }];
  const patch = "@@ -1 +1 @@\n-old\n+new";
  const files = [
    { filename: file, status: "modified", patch, changes: 2, additions: 1, deletions: 1 },
  ];
  const controls = {
    approvalUser: "valerymedvedev",
    approvalIssue: "101",
    confirmed: true,
    ciBase: baseSha,
    includeRunPr: true,
  };
  let directory;
  t.after(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  function api(path, options) {
    const [key, query] = path.split("?");
    requests.push({ key, query, options });
    const source = controls.sources?.get(key);
    if (source !== undefined) {
      assert.equal(query, `ref=${headSha}`);
      return { type: "file", encoding: "base64", content: Buffer.from(source).toString("base64") };
    }
    switch (key) {
      case endpoint:
        controls.beforeRead?.(pr);
        return structuredClone(pr);
      case `${issueEndpoint}/comments`:
        return comments;
      case `${endpoint}/files`:
        return files;
      case `${endpoint}/comments`:
        return inline;
      case `${endpoint}/reviews`:
        return reviews;
      case `${root}/contents/${file}`:
        assert.equal(query, `ref=${headSha}`);
        return { type: "file", encoding: "base64", content: Buffer.from("new").toString("base64") };
      case `${root}/issues/101`:
      case `${root}/issues/102`:
      case `${root}/issues/103`:
      case `${root}/issues/104`: {
        const id = Number(key.split("/").at(-1));
        return {
          number: id,
          title: `Issue ${id}`,
          body: (id === 102 ? controls.specBody : controls.issueBodies?.[id]) ?? `Требования ${id}`,
          html_url: `${ghUrl}/issues/${id}`,
          repository_url: `https://api.github.com/${root}`,
          state: "open",
        };
      }
      case `${root}/issues/comments/601`:
        return {
          id: 601,
          user: { login: controls.approvalUser, type: "User" },
          author_association: "OWNER",
          body: controls.approvalBody ?? "Согласовано.",
          issue_url: `https://api.github.com/${root}/issues/${controls.approvalIssue}`,
        };
      case `${root}/actions/workflows/check.yml/runs`:
        return [
          {
            id: Number(runId),
            run_attempt: 1,
            event: "pull_request",
            head_branch: pr.head.ref,
            head_sha: headSha,
            check_suite_id: 202,
            pull_requests: controls.includeRunPr
              ? [{ number: pr.number, head: { sha: headSha }, base: { sha: controls.ciBase } }]
              : [],
            html_url: `${ghUrl}/actions/runs/${runId}`,
          },
        ];
      case `${root}/actions/runs/${runId}/attempts/1/jobs`:
        return jobs;
      case `${root}/actions/runs/${runId}/artifacts`:
        return artifacts;
      case `${root}/check-suites/202`:
        return {
          head_sha: headSha,
          pull_requests: controls.suiteBase
            ? [{ number: pr.number, base: { sha: controls.suiteBase } }]
            : [],
        };
      case `${root}/commits/${headSha}/check-runs`:
        return checkRuns;
      case `${root}/commits/${headSha}/statuses`:
        return statuses;
      case `${root}/issues/comments/800`:
        return controls.confirmed
          ? comments.find(({ id }) => id === 800)
          : {
              id: 800,
              issue_url: `${issueUrl}0`,
              body: "Неверный результат",
            };
      default:
        throw new Error(`Unexpected fixture request: ${path}`);
    }
  }
  function post(_repo, _number, body) {
    comments.push({
      id: 800,
      body,
      issue_url: issueUrl,
      user: { login: "github-actions[bot]", type: "Bot" },
      html_url: `${ghUrl}/pull/42#issuecomment-800`,
    });
    return 800;
  }
  return {
    pr,
    comments,
    inline,
    reviews,
    threads,
    requests,
    jobs,
    artifacts,
    files,
    controls,
    documents,
    checkRuns,
    statuses,
    directory: () => directory,
    run: (command) =>
      run(command, {
        repo,
        number,
        baseSha,
        headSha,
        runId,
        runAttempt: "1",
        directory,
        api,
        post,
        reviewThreads: () => threads,
        readDocument(path, sha) {
          documents.push({ path, sha });
          if (controls.missingDocument === path) throw new Error("Missing trusted file");
          return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
        },
        output(name, value) {
          if (name === "directory") directory = value;
        },
      }),
    context: () => readMaterials(directory).context,
    write: (value = result) =>
      writeFileSync(
        join(directory, "review.json"),
        JSON.stringify({ receipts: readMaterials(directory).receipts, ...value }),
      ),
  };
}

test("prepares a trusted owner PR and collects source from the pinned revision", (t) => {
  const f = fixture(t);
  assert.equal(f.run("prepare"), "analyze");
  const context = f.context();
  assert.equal(context.pr.headSha, headSha);
  assert.equal(context.files[0].source, "new");
  assert.deepEqual(context.omissions, []);
  assert.equal(f.requests.find(({ key }) => key === `${endpoint}/files`).options.collection, true);
});

test("accepts a PR created through the owner's PAT with the same GitHub user identity", (t) => {
  const f = fixture(t);
  f.pr.head.ref = "automation/work";
  f.pr.author_association = "OWNER";
  assert.equal(f.run("prepare"), "analyze");
});

for (const [name, modify] of [
  [
    "untrusted author",
    (pr) => {
      pr.user.login = "another-user";
    },
  ],
  [
    "bot",
    (pr) => {
      pr.user.type = "Bot";
    },
  ],
  [
    "fork",
    (pr) => {
      pr.head.repo.full_name = "another-user/fork";
    },
  ],
  [
    "draft",
    (pr) => {
      pr.draft = true;
    },
  ],
  [
    "closed PR",
    (pr) => {
      pr.state = "closed";
    },
  ],
  [
    "wrong target branch",
    (pr) => {
      pr.base.ref = "other";
    },
  ],
]) {
  test(`skips ${name} before collecting any model input`, (t) => {
    const f = fixture(t);
    modify(f.pr);
    assert.equal(f.run("prepare"), "stale");
    assert.deepEqual(
      f.requests.map(({ key }) => key),
      [endpoint],
    );
  });
}

test("collects the source issue, specification, tickets and verified owner approval", (t) => {
  const f = fixture(t);
  f.run("prepare");
  const { requirements } = f.context();
  assert.equal(requirements.issue.number, 101);
  assert.equal(requirements.specification.number, 102);
  assert.deepEqual(
    requirements.tickets.map(({ number }) => number),
    [103, 104],
  );
  assert.equal(requirements.approval.author, "valerymedvedev");
});

for (const [name, modify] of [
  [
    "missing",
    (f) => {
      f.pr.body = f.pr.body.split("\n").slice(0, 3).join("\n");
    },
  ],
  [
    "untrusted author",
    (f) => {
      f.controls.approvalUser = "another-user";
    },
  ],
  [
    "wrong issue",
    (f) => {
      f.controls.approvalIssue = "102";
    },
  ],
]) {
  test(`reports ${name} approval as unverified`, (t) => {
    const f = fixture(t);
    modify(f);
    f.run("prepare");
    assert.equal(f.context().requirements.approval, undefined);
    assert.ok(f.context().omissions.some((item) => item.includes("Не подтверждено согласование")));
  });
}

test("transfers an approved specification beyond the former 16000-unit cap without loss", (t) => {
  const f = fixture(t);
  const specification = "Критерий приёмки «часы и запись».\n".repeat(560) + "Последнее обязательное требование.";
  assert.ok(specification.length > 17_796);
  f.controls.specBody = specification;
  f.run("prepare");
  const { requirements, omissions } = f.context();
  assert.equal(requirements.specification.body.length, specification.length);
  assert.equal(requirements.specification.body, specification);
  assert.ok(!omissions.some((entry) => entry.includes("спецификация #102")));
});

test("transfers approval, ticket bodies, product diffs and source across verified parts", (t) => {
  const f = fixture(t);
  const approval = "Утверждённое решение: сохранение старых записей.\n".repeat(80);
  const ticket = "Критерий: ошибка фильтра не возвращает полное расписание.\n".repeat(120);
  f.controls.approvalBody = approval;
  f.controls.issueBodies = { 103: ticket, 104: `${ticket}\nГраница дня по Москве.` };
  const paths = ["contract/main.tsp", "apps/api/src/bookings.service.ts"];
  const lines = Array.from({ length: 270 }, (_, i) =>
    `+// ${i}: фильтрация по типу, телефону и email сохраняет порядок и время по Москве`);
  const patch = ["@@ -1 +1,271 @@", " unchanged()", ...lines].join("\n");
  const source = "function validate(input) { return input ?? \"не задано\"; }\n".repeat(230);
  f.controls.sources = new Map(paths.map((path) => [`${root}/contents/${path}`, source]));
  f.files.splice(0, 1, ...paths.map((filename) => ({
    filename, status: "modified", patch, changes: 270, additions: 270, deletions: 0,
  })));
  f.pr.changed_files = paths.length;
  assert.ok(Buffer.byteLength(patch) > 24_000);
  assert.ok(Buffer.byteLength(source) > 4400);
  f.run("prepare");
  const { context, manifest, receipts } = readMaterials(f.directory());
  assert.equal(context.requirements.approval.body, approval);
  assert.deepEqual(context.requirements.tickets.map(({ body }) => body), Object.values(f.controls.issueBodies));
  assert.deepEqual(context.files.map(({ diff, source }) => [diff, source]), [[patch, source], [patch, source]]);
  assert.deepEqual(context.omissions, []);
  assert.ok(manifest.parts.filter(({ section }) => section === "changes").length > 2);
  assert.equal(new Set(receipts).size, manifest.parts.length);
  t.diagnostic(`${manifest.parts.reduce((sum, { bytes }) => sum + bytes, 0)} UTF-8 bytes, ${manifest.parts.length} receipt-verified parts`);
});

test("keeps the review incomplete when text exceeds a finite UTF-8 quota", (t) => {
  const f = fixture(t);
  f.controls.specBody = "x" + "🙂".repeat(18_000);
  f.run("prepare");
  const { requirements, omissions } = f.context();
  const body = requirements.specification.body;
  assert.ok(Buffer.byteLength(body) <= 64 * 1024);
  assert.equal(body, f.controls.specBody.slice(0, body.length));
  assert.ok(!body.includes("\uFFFD"));
  assert.ok(omissions.some((entry) => entry.includes("спецификация #102")));
  f.write({ findings: [], unverified: [], risks: [] });
  f.run("publish");
  assert.match(f.comments.at(-1).body, /Ревью неполное/u);
});

test("does not follow external links or treat another repository's issue as local", (t) => {
  const f = fixture(t);
  f.pr.body = `- Исходное Issue: https://example.com/${repo}/issues/101
- Спецификация: https://github.com/another-user/fork/issues/102
- Связанные тикеты: another-user/fork#103
- Согласование человеком: https://example.com/issues/101#issuecomment-601`;
  f.run("prepare");
  assert.deepEqual(f.context().requirements.tickets, []);
  for (const id of [101, 102, 103, "comments/601"]) {
    assert.ok(!f.requests.some(({ key }) => key === `${root}/issues/${id}`));
  }
  assert.equal(f.context().omissions.length, 4);
});

test("accepts justified N/A only when no calendar paths changed", (t) => {
  const f = fixture(t);
  f.pr.body = ["Исходное Issue", "Спецификация", "Связанные тикеты", "Согласование человеком"]
    .map((field) => `- ${field}: не применимо — документация CI`)
    .join("\n");
  f.files[0] = { filename: "README.md", changes: 0, status: "renamed" };
  f.run("prepare");
  assert.equal(f.context().requirements.kind, "infrastructure");
  assert.deepEqual(f.context().omissions, []);
});

test("collects prior review, inline replies and resolved thread state", (t) => {
  const f = fixture(t);
  f.comments.push({ id: 701, body: "Проверил исправление.", user: { login: "valerymedvedev" } });
  f.reviews.push({ id: 702, body: "Старое замечание", state: "COMMENTED", commit_id: otherSha });
  f.inline.push({ id: 703, node_id: "thread-root", body: "Был дефект", path: file, line: 2 });
  f.inline.push({ id: 704, body: "Исправлено", path: file, in_reply_to_id: 703 });
  f.threads.push({
    isResolved: true,
    isOutdated: true,
    comments: { nodes: [{ id: "thread-root" }] },
  });
  f.run("prepare");
  const { discussion } = f.context();
  assert.equal(discussion.reviews[0].sha, otherSha);
  assert.equal(discussion.inline[1].replyTo, 703);
  assert.ok(discussion.inline.every(({ resolved, outdated }) => resolved && outdated));
  assert.equal(discussion.comments[0].body, "Проверил исправление.");
});

test("reports pending and failed CI, an absent artifact and excludes the review job", (t) => {
  const f = fixture(t);
  f.jobs[0].status = "in_progress";
  f.jobs[1].conclusion = "failure";
  f.artifacts.length = 0;
  f.run("prepare");
  const { ci } = f.context();
  assert.equal(ci.application[0].outcome, "pending");
  assert.equal(ci.application[1].outcome, "failed");
  assert.equal(ci.application[3].revision, "head");
  assert.equal(ci.browserArtifact.outcome, "missing");
  assert.deepEqual(
    ci.checks.map(({ name, outcome }) => [name, outcome]),
    [["Independent check", "pending"]],
  );
  assert.deepEqual(ci.statuses, [{ name: "deploy", outcome: "failed" }]);
});

test("does not report old merge CI as success after a base change but keeps exact head CI", (t) => {
  const f = fixture(t);
  f.controls.ciBase = otherSha;
  f.checkRuns.push({ name: "pr-check", status: "completed", conclusion: "success" });
  f.statuses.push({ context: "pr-check", state: "success" });
  f.run("prepare");
  const { ci, omissions } = f.context();
  assert.equal(ci.mergeBase.outcome, "mismatch");
  assert.deepEqual(
    ci.application.map(({ outcome }) => outcome),
    ["missing", "missing", "missing", "success"],
  );
  assert.ok(!ci.checks.some(({ name }) => name === "pr-check"));
  assert.ok(!ci.statuses.some(({ name }) => name === "pr-check"));
  assert.ok(omissions.some((item) => item.includes(otherSha)));
});

test("does not assume a merge base from a matching head, branch and PR event", (t) => {
  const f = fixture(t);
  f.controls.includeRunPr = false;
  f.run("prepare");
  const { ci, omissions } = f.context();
  assert.equal(ci.mergeBase.outcome, "unknown");
  assert.equal(ci.application[0].outcome, "missing");
  assert.equal(ci.application[3].outcome, "success");
  assert.ok(omissions.some((item) => item.includes("не подтвердил base SHA")));
});

test("accepts a matching base association from the run's check suite when needed", (t) => {
  const f = fixture(t);
  f.controls.includeRunPr = false;
  f.controls.suiteBase = baseSha;
  f.run("prepare");
  assert.equal(f.context().ci.mergeBase.outcome, "verified");
  assert.equal(f.context().ci.application[0].outcome, "success");
});

test("keeps the last failure and reports discarded checks and statuses", (t) => {
  const f = fixture(t);
  f.checkRuns.splice(
    0,
    f.checkRuns.length,
    ...Array.from({ length: 41 }, (_, index) => ({
      name: `check-${index + 1}`,
      status: "completed",
      conclusion: index === 40 ? "failure" : "success",
    })),
  );
  f.statuses.splice(
    0,
    f.statuses.length,
    ...Array.from({ length: 41 }, (_, index) => ({
      context: `status-${index + 1}`,
      state: index === 40 ? "failure" : "success",
    })),
  );
  f.run("prepare");
  const { ci, omissions } = f.context();
  assert.equal(ci.checks.length, 40);
  assert.equal(ci.statuses.length, 40);
  assert.equal(ci.checks[0].name, "check-41");
  assert.equal(ci.statuses[0].name, "status-41");
  assert.equal(ci.checks[0].outcome, "failed");
  assert.equal(ci.statuses[0].outcome, "failed");
  assert.ok(omissions.some((item) => item.includes("Checks сокращён: пропущено 1 из 41")));
  assert.ok(omissions.some((item) => item.includes("Statuses сокращён: пропущено 1 из 41")));
});

test("passes selected specification sections, ADRs, decisions and glossary from base SHA", (t) => {
  const f = fixture(t);
  f.run("prepare");
  const { domain } = f.context();
  assert.equal(domain.sha, baseSha);
  assert.ok(f.documents.every(({ sha }) => sha === baseSha));
  const docs = new Map(domain.documents.map(({ path, text }) => [path, text]));
  for (const path of [
    "DECISIONS.md",
    "GLOSSARY.md",
    "docs/adr/0010-sqlite-storage.md",
    "docs/adr/0003-booking-confirmation.md",
  ])
    assert.ok(docs.get(path));
  assert.match(docs.get("SPECIFICATION.md"), /### Публичное демо/u);
  assert.match(docs.get("SPECIFICATION.md"), /### Контракт API/u);
  assert.doesNotMatch(docs.get("SPECIFICATION.md"), /### Выпуск после первой/u);
});

test("includes meeting-type documentation for a meeting-types API change", (t) => {
  const f = fixture(t);
  f.files[0].filename = "apps/api/src/meeting-types.service.ts";
  f.run("prepare");
  const { documents } = f.context().domain;
  assert.ok(documents.some(({ path }) => path === "docs/adr/0001-meeting-types.md"));
  const specification = documents.find(({ path }) => path === "SPECIFICATION.md");
  assert.match(specification.text, /^### Создание типа встречи$/mu);
});

test("includes both domain areas without duplicate documents or specification sections", (t) => {
  const f = fixture(t);
  f.files[0].filename = "apps/api/src/meeting-types.service.ts";
  f.files.push({ ...f.files[0], filename: "apps/api/src/bookings.service.ts" });
  f.pr.changed_files = 2;
  f.run("prepare");
  const paths = f.documents.map(({ path }) => path);
  assert.ok(paths.includes("docs/adr/0001-meeting-types.md"));
  assert.ok(paths.includes("docs/adr/0003-booking-confirmation.md"));
  assert.equal(paths.filter((path) => path === "docs/adr/0004-owner-schedule.md").length, 1);
  assert.equal(paths.length, new Set(paths).size);

  const { domain } = f.context();
  const specification = domain.documents.find(({ path }) => path === "SPECIFICATION.md");
  assert.match(specification.text, /^### Создание типа встречи$/mu);
  assert.match(specification.text, /^### Конкуренция и повтор$/mu);
  assert.equal(specification.text.match(/^### Расписание владельца$/gmu)?.length, 1);
  assert.equal(specification.headings.length, new Set(specification.headings).size);
});

test("reports missing base documents without reading them from the proposed head", (t) => {
  const f = fixture(t);
  f.controls.missingDocument = "docs/adr/0010-sqlite-storage.md";
  f.run("prepare");
  f.write({ findings: [], unverified: [], risks: [] });
  f.run("publish");
  assert.match(
    f.comments.at(-1).body,
    /В base SHA недоступен документ docs\/adr\/0010-sqlite-storage\.md/u,
  );
  assert.match(f.comments.at(-1).body, /Ревью неполное/u);
});

for (const threshold of [50, 100]) {
  test(`transfers more than ${threshold} KiB within OpenCode read limits`, (t) => {
    const f = fixture(t);
    const patch = `@@ -1 +1 @@\n-old\n+${'Кириллица"\\🙂'.repeat(threshold === 100 ? 1250 : 500)}КОНЕЦ_DIFF`;
    f.files[0].patch = patch;
    const spec = `${'Требования: "данные"\\\n'.repeat(threshold === 100 ? 600 : 200)}КОНЕЦ_СПЕЦИФИКАЦИИ`;
    f.controls.specBody = spec;
    f.run("prepare");
    const directory = f.directory();
    const { context, manifest, receipts } = readMaterials(directory);
    assert.equal(context.files[0].diff, patch);
    assert.equal(context.requirements.specification.body, spec);
    assert.equal(context.requirements.approval.body, "Согласовано.");
    assert.equal(context.ci.application[3].outcome, "success");
    assert.deepEqual(context.omissions, []);
    assert.equal(manifest.parts.at(-1).section, "ci");
    assert.ok(
      manifest.parts.findIndex(({ section }) => section === "requirements") >
        manifest.parts.findLastIndex(({ section }) => section === "changes"),
    );
    assert.equal(receipts.length, new Set(receipts).size);
    const manifestText = readFileSync(join(directory, "materials", "manifest.json"), "utf8");
    const sizes = [Buffer.byteLength(manifestText), ...manifest.parts.map(({ bytes }) => bytes)];
    for (const { file } of manifest.parts) {
      const text = readFileSync(join(directory, "materials", file), "utf8");
      assert.ok(text.split("\n").length < 500);
      assert.ok(text.split("\n").every((line) => Buffer.byteLength(line) < 1200));
    }
    assert.ok(receipts.every((receipt) => !manifestText.includes(receipt)));
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const largest = Math.max(...sizes);
    t.diagnostic(`${total} UTF-8 bytes, ${sizes.length} files, largest ${largest} bytes`);
    assert.ok(total > threshold * 1024);
    assert.ok(largest <= 32 * 1024);
    if (threshold === 100) {
      assert.ok(manifest.parts.filter(({ section }) => section === "changes").length > 1);
    }
  });
}

test("reports unacknowledged parts and rejects fabricated receipts", (t) => {
  const f = fixture(t);
  f.run("prepare");
  const { manifest, receipts } = readMaterials(f.directory());
  f.write({ ...result, receipts: ["fabricated"] });
  assert.throws(() => f.run("publish"), /Invalid AI review result structure/);
  f.write({ ...result, findings: [], receipts: receipts.slice(0, -1) });
  assert.equal(f.run("publish"), "published");
  assert.match(f.comments.at(-1).body, /Ревью неполное/u);
  assert.ok(f.comments.at(-1).body.includes(manifest.parts.at(-1).file));
});

test("marks the review as incomplete even when a confirmed finding is present", (t) => {
  const f = fixture(t);
  f.run("prepare");
  const { manifest, receipts } = readMaterials(f.directory());
  f.write({ ...result, receipts: receipts.slice(0, -1) });
  assert.equal(f.run("publish"), "published");
  const body = f.comments.at(-1).body;
  assert.match(body, /Ревью неполное/u);
  assert.match(body, /P1.*sample\.ts:2/u);
  assert.ok(body.includes(manifest.parts.at(-1).file));
});

test("marks a truncated change set or patch and does not give an unqualified clean review", (t) => {
  const f = fixture(t);
  f.pr.changed_files = 2;
  f.files[0].additions = 20;
  f.run("prepare");
  f.write({ findings: [], unverified: [], risks: [] });
  assert.equal(f.run("publish"), "published");
  assert.match(f.comments[0].body, /Ревью неполное/);
  assert.match(f.comments[0].body, /Diff отсутствует или неполон/);
});

test("does not publish after the head changes between validation and posting", (t) => {
  const f = fixture(t);
  f.run("prepare");
  f.write();
  let reads = 0;
  f.controls.beforeRead = (pr) => {
    if (++reads === 2) pr.head.sha = otherSha;
  };
  assert.equal(f.run("publish"), "stale");
  assert.equal(f.comments.length, 0);
});

test("rejects missing or invalid model output", (t) => {
  const f = fixture(t);
  f.run("prepare");
  assert.throws(() => f.run("publish"), /did not write review.json/);
  f.write({ ...result, findings: [{ ...result.findings[0], line: 0 }] });
  assert.throws(() => f.run("publish"), /Invalid AI review result/);
  f.write({ ...result, unverified: "not a list" });
  assert.throws(() => f.run("publish"), /Invalid AI review result/);
  assert.equal(f.comments.length, 0);
});

test("publishes once, verifies the bot comment and skips a rerun of the same SHA", (t) => {
  const f = fixture(t);
  f.comments.push({
    body: `<!-- opencode-pr-review:v1 pr=42 head=${headSha} -->\nFaked`,
    issue_url: issueUrl,
    user: { login: "valerymedvedev", type: "User" },
  });
  f.run("prepare");
  f.write();
  assert.equal(f.run("publish"), "published");
  const comment = f.comments.at(-1);
  assert.match(comment.body, /P1.*sample\.ts:2/u);
  assert.ok(comment.body.includes(headSha) && comment.body.includes(`artifacts/12`));
  assert.equal(f.run("prepare"), "duplicate");
  assert.equal(f.run("publish"), "duplicate");
  assert.equal(f.comments.length, 2);
});

test("fails an unconfirmed publication and recovers without posting twice", (t) => {
  const f = fixture(t);
  f.run("prepare");
  f.write();
  f.controls.confirmed = false;
  assert.throws(() => f.run("publish"), /did not confirm publication/);
  f.controls.confirmed = true;
  assert.equal(f.run("prepare"), "duplicate");
  assert.equal(f.comments.length, 1);
});
