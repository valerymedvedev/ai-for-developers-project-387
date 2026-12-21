export const trustedAuthor = "valerymedvedev";

const KiB = 1024;
const diffBudget = 112 * KiB;
const sourceBudget = 72 * KiB;
const requirementsBudget = 112 * KiB;
const maxSources = 12;
const mergeChecks = ["pr-check", "pr-e2e", "pr-docker"];
const secretPath = /(?:^|\/)(?:\.env[^/]*|[^/]+\.(?:pem|key|p12|sqlite[^/]*|db))$/iu;
const issueUrl =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9]\d*)(?:#issuecomment-([1-9]\d*))?\/?$/u;

export function eligible(pr, repo) {
  return (
    pr.state === "open" &&
    pr.draft === false &&
    pr.user?.type === "User" &&
    pr.user.login === trustedAuthor &&
    pr.base?.ref === "master" &&
    pr.base.repo?.full_name === repo &&
    pr.head?.repo?.full_name === repo
  );
}

export function snapshotMatches(pr, { repo, baseSha, headSha }) {
  return eligible(pr, repo) && pr.base.sha === baseSha && pr.head.sha === headSha;
}

function bounded(text, limit, omissions, name) {
  if (typeof text !== "string") return "";
  if (text.length <= limit) return text;
  omissions.push(`Сокращён материал: ${name}.`);
  return text.slice(0, limit);
}

function textBudget(total, omissions) {
  let remaining = total;
  return (text, perFile, name) => {
    if (typeof text !== "string" || !text.length) return "";
    const bytes = Buffer.from(text);
    let end = Math.min(perFile, remaining, bytes.length);
    if (end < bytes.length) {
      omissions.push(`Сокращён материал: ${name}.`);
      // Never split the UTF-8 encoding of a character at a quota boundary.
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
    }
    remaining -= end;
    return end === bytes.length ? text : bytes.toString("utf8", 0, end);
  };
}

function optional(read, omissions, what) {
  try {
    return read();
  } catch {
    omissions.push(`Гитхаб не предоставил данные: ${what}.`);
    return undefined;
  }
}

function commentView(comment, omissions) {
  return {
    id: comment.id,
    author: comment.user?.login,
    url: comment.html_url,
    body: bounded(comment.body, 2000, omissions, `комментарий ${comment.id}`),
  };
}

function field(body, name) {
  return (
    body.match(new RegExp(`^\\s*-?\\s*\\*{0,2}${name}\\*{0,2}:\\*{0,2}([^\\n]*)`, "imu"))?.[1] ?? ""
  );
}

export function references(text, repo) {
  const full = [...text.matchAll(/https?:\/\/[^\s<>()\]]+/gu)]
    .map(([url]) => url.replace(/[.,;]+$/u, "").match(issueUrl))
    .filter((match) => match?.[1].toLowerCase() === repo.toLowerCase());
  const bare = text
    .replace(/https?:\/\/[^\s<>()\]]+/gu, "")
    .matchAll(/(?:^|[\s([,])#([1-9]\d*)\b/gu);
  return {
    issues: [
      ...new Set([
        ...full.filter((match) => !match[3]).map((match) => match[2]),
        ...Array.from(bare, (match) => match[1]),
      ]),
    ],
    approvals: full.filter((match) => match[3]).map((match) => ({ issue: match[2], id: match[3] })),
  };
}

function collectRequirements(api, repo, body, files, omissions) {
  const root = `repos/${repo}`;
  const original = field(body, "Исходное Issue");
  const specification = field(body, "Спецификация");
  const tickets = field(body, "Связанные тикеты");
  const approval = field(body, "Согласование человеком(?: \\(ссылка на комментарий\\))?");
  const fields = [original, specification, tickets, approval];
  const infrastructure =
    !files.some(({ path }) => /^(?:apps|contract|e2e)\//u.test(path)) &&
    fields.every((value) => /не применимо\s*[-—:]\s*\S/iu.test(value));
  if (infrastructure) return { kind: "infrastructure", reasons: fields };

  const takeRequirement = textBudget(requirementsBudget, omissions);
  function getIssue(number, kind) {
    if (!number) return undefined;
    const issue = optional(() => api(`${root}/issues/${number}`), omissions, `${kind} #${number}`);
    if (
      !issue ||
      issue.pull_request ||
      String(issue.number) !== number ||
      issue.repository_url !== `https://api.github.com/${root}`
    ) {
      return undefined;
    }
    return {
      number: issue.number,
      title: issue.title,
      url: issue.html_url,
      state: issue.state,
      body: takeRequirement(
        issue.body,
        kind === "спецификация" ? 64 * KiB : 32 * KiB,
        `${kind} #${number}`,
      ),
    };
  }

  const originalIds = references(original, repo).issues;
  const specIds = references(specification, repo).issues;
  const ticketIds = references(tickets, repo).issues;
  const approvalRefs = references(approval, repo).approvals;
  const spec = getIssue(specIds.length === 1 ? specIds[0] : undefined, "спецификация");
  const issue = getIssue(originalIds.length === 1 ? originalIds[0] : undefined, "обращение");
  if (!issue)
    omissions.push("В шаблоне не подтверждена ссылка на исходное Issue этого репозитория.");
  if (!spec) omissions.push("В шаблоне не подтверждена ссылка на спецификацию этого репозитория.");
  const ref = approvalRefs.length === 1 ? approvalRefs[0] : undefined;
  let verifiedApproval;
  if (issue && ref?.issue === String(issue.number)) {
    const comment = optional(
      () => api(`${root}/issues/comments/${ref.id}`),
      omissions,
      "комментарий согласования",
    );
    if (
      comment?.user?.type === "User" &&
      comment.user.login === trustedAuthor &&
      comment.author_association === "OWNER" &&
      String(comment.id) === ref.id &&
      comment.issue_url === `https://api.github.com/${root}/issues/${ref.issue}`
    ) {
      verifiedApproval = {
        id: comment.id,
        author: comment.user.login,
        url: comment.html_url,
        body: takeRequirement(comment.body, 32 * KiB, `согласование #${ref.id}`),
      };
    }
  }
  if (!verifiedApproval) omissions.push("Не подтверждено согласование владельца в исходном Issue.");
  const linkedTickets = ticketIds
    .slice(0, 6)
    .map((id) => getIssue(id, "тикет"))
    .filter(Boolean);
  if (!linkedTickets.length || linkedTickets.length !== ticketIds.length) {
    omissions.push("Тикеты этого репозитория отсутствуют или доступны не полностью.");
  }
  return {
    kind: "product-or-unspecified",
    issue,
    specification: spec,
    tickets: linkedTickets,
    approval: verifiedApproval,
  };
}

function collectChanges(api, root, pr, omissions) {
  const listed =
    optional(
      () => api(`${root}/pulls/${pr.number}/files?per_page=100`, { collection: true }),
      omissions,
      "список изменённых файлов",
    ) ?? [];
  if (listed.length !== pr.changed_files || listed.length > 100) {
    omissions.push(
      `Список изменений неполон: GitHub сообщил о ${pr.changed_files} файлах, в контексте доступно не более 100.`,
    );
  }
  const takeDiff = textBudget(diffBudget, omissions);
  const candidates = [];
  const files = listed.slice(0, 100).map((file) => {
    const path = file.filename;
    const item = { path, previousPath: file.previous_filename, status: file.status };
    if (secretPath.test(path) || secretPath.test(file.previous_filename ?? "")) {
      omissions.push(`Файл потенциально содержит секреты или данные: ${path}.`);
      return item;
    }
    const patch = file.patch ?? "";
    const lines = patch.split("\n");
    const complete = Boolean(
      patch &&
      lines.filter((line) => line.startsWith("+")).length === file.additions &&
      lines.filter((line) => line.startsWith("-")).length === file.deletions,
    );
    if (!complete && (file.changes > 0 || file.status !== "renamed"))
      omissions.push(`Diff отсутствует или неполон: ${path}.`);
    item.diff = takeDiff(patch, 64 * KiB, `diff ${path}`);
    // A fully transmitted addition already contains its complete source.
    if (patch && !(complete && file.status === "added" && item.diff === patch)) candidates.push(item);
    return item;
  });
  const takeSource = textBudget(sourceBudget, omissions);
  // Keep the contract and the affected implementation ahead of supporting docs.
  const priority = ({ path }) => Number(/^(?:contract\/|apps\/[^/]+\/src\/)/u.test(path));
  candidates.sort((a, b) => priority(b) - priority(a));
  if (candidates.length > maxSources) {
    omissions.push(
      `Исходники запрошены не более чем для ${maxSources} из ${candidates.length} изменённых файлов.`,
    );
  }
  for (const file of candidates.slice(0, maxSources)) {
    const parts = file.path.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) {
      omissions.push(`Недопустимый путь исходника: ${file.path}.`);
      continue;
    }
    const path = parts.map(encodeURIComponent).join("/");
    const sha = file.status === "removed" ? pr.base.sha : pr.head.sha;
    const source = optional(
      () => api(`${root}/contents/${path}?ref=${sha}`),
      omissions,
      `исходник ${file.path}`,
    );
    if (
      source?.type === "file" &&
      source.encoding === "base64" &&
      typeof source.content === "string"
    ) {
      const text = Buffer.from(source.content, "base64").toString("utf8");
      file.source = takeSource(text, 24 * KiB, `исходник ${file.path}`);
      file.sourceSha = sha;
    } else if (source) {
      omissions.push(`Текст исходника не получен: ${file.path}.`);
    }
  }
  return files;
}

function collectDomain(files, baseSha, readDocument, omissions) {
  const changed = files.map(({ path }) => path).join("\n");
  const product = /^(?:apps|contract|e2e)\//mu.test(changed);
  const api = /^(?:apps\/api|contract)\//mu.test(changed);
  const bookings =
    product && /(?:api\/|book|guest|availab|calendar|phone|email|agenda)/iu.test(changed);
  const meetings = product && /(?:meeting|owner|agenda|schedule)/iu.test(changed);
  const paths = ["DECISIONS.md", "GLOSSARY.md", "docs/adr/0005-open-demo.md"];
  const headings = ["Solution", "Публичное демо", "Готовность каждой вертикальной функции"];
  if (api) {
    headings.push(
      "Контракт API",
      "Общие правила",
      "Ошибки и приоритет проверок",
      "Генерация и интеграция",
      "Хранение",
      "Инициализация",
      "Соединения и подтверждение",
    );
    paths.push("docs/adr/0007-schema-initialization.md", "docs/adr/0010-sqlite-storage.md");
  }
  if (bookings) {
    headings.push(
      "Расписание владельца",
      "Окно записи",
      "Конкуренция и повтор",
      "Отправка и восстановление",
    );
    paths.push(
      "docs/adr/0003-booking-confirmation.md",
      "docs/adr/0004-owner-schedule.md",
      "docs/adr/0008-time-storage.md",
    );
  }
  if (meetings) {
    headings.push("Создание типа встречи", "Расписание владельца");
    paths.push("docs/adr/0001-meeting-types.md", "docs/adr/0004-owner-schedule.md");
  }
  if (/^(?:e2e\/|scripts\/|\.github\/)/mu.test(changed)) {
    headings.push("Границы тестирования", "Playwright", "Проверки и CI");
  }

  function fromBase(path) {
    try {
      const material = readDocument(path, baseSha);
      if (material?.trim()) return material;
    } catch {
      // The unavailable file is reported below; do not try the PR branch.
    }
    omissions.push(`В base SHA недоступен документ ${path}.`);
    return "";
  }

  const documents = Array.from(new Set(paths), (path) => ({
    path,
    text: bounded(fromBase(path), 8500, omissions, `документ ${path} из base SHA`),
  }));
  const specification = fromBase("SPECIFICATION.md");
  const sections = specification.split(/(?=^#{2,3} )/mu);
  const uniqueHeadings = [...new Set(headings)];
  const selected = uniqueHeadings.flatMap((heading) => {
    const section = sections.find(
      (text) => text.split("\n", 1)[0].replace(/^#+ /u, "").trim() === heading,
    );
    if (section) return [section.trimEnd()];
    if (specification) omissions.push(`В SPECIFICATION.md из base SHA нет раздела «${heading}».`);
    return [];
  });
  documents.push({
    path: "SPECIFICATION.md",
    headings: uniqueHeadings,
    text: bounded(
      selected.join("\n\n"),
      16_000,
      omissions,
      "выбранные разделы SPECIFICATION.md из base SHA",
    ),
  });
  return { sha: baseSha, documents };
}

export function checkOutcome(status, conclusion) {
  if (!status || (status === "completed" && !conclusion)) return "missing";
  if (status === "success" || (status === "completed" && conclusion === "success"))
    return "success";
  if (["failure", "error"].includes(status)) return "failed";
  if (status !== "completed") return "pending";
  return ["neutral", "skipped", "stale"].includes(conclusion) ? "missing" : "failed";
}

function limitCi(items, omissions, label) {
  const limit = 40;
  if (items.length > limit) {
    omissions.push(
      `Список ${label} сокращён: пропущено ${items.length - limit} из ${items.length}. Ошибки показаны первыми.`,
    );
  }
  return items
    .toSorted(
      (left, right) => Number(right.outcome === "failed") - Number(left.outcome === "failed"),
    )
    .slice(0, limit);
}

function verifyMergeBase(api, root, run, pr, omissions) {
  if (!run) return { outcome: "missing" };
  const findBase = (pulls) =>
    pulls?.find(
      (pull) => pull.number === pr.number && (!pull.head?.sha || pull.head.sha === pr.head.sha),
    )?.base?.sha;
  let sha = findBase(run.pull_requests);
  if (!sha && Number.isSafeInteger(run.check_suite_id)) {
    const suite = optional(
      () => api(`${root}/check-suites/${run.check_suite_id}`),
      omissions,
      "связь CI с base SHA",
    );
    if (suite?.head_sha === pr.head.sha) sha = findBase(suite.pull_requests);
  }
  const outcome = !sha ? "unknown" : sha === pr.base.sha ? "verified" : "mismatch";
  if (outcome === "unknown") {
    omissions.push(
      "GitHub API не подтвердил base SHA merge-проверок; их результат для текущей пары base/head неизвестен.",
    );
  } else if (outcome === "mismatch") {
    omissions.push(
      `Merge-проверки относятся к другому base SHA (${sha}); их успех не подтверждает текущую пару base/head.`,
    );
  }
  return { outcome, sha };
}

function collectCi(api, root, pr, runId, omissions) {
  const sha = pr.head.sha;
  const runs =
    optional(
      () =>
        api(`${root}/actions/workflows/check.yml/runs?head_sha=${sha}&per_page=100`, {
          collection: "workflow_runs",
        }),
      omissions,
      "прогоны Application checks",
    ) ?? [];
  const matching = runs.filter(
    (run) =>
      run.event === "pull_request" &&
      run.head_sha === sha &&
      run.head_branch === pr.head.ref &&
      (!run.pull_requests?.length || run.pull_requests.some((pull) => pull.number === pr.number)),
  );
  const run = matching.sort((first, second) => second.id - first.id)[0];
  const mergeBase = verifyMergeBase(api, root, run, pr, omissions);
  const jobs = run
    ? (optional(
        () =>
          api(`${root}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`, {
            collection: "jobs",
          }),
        omissions,
        "задания Application checks",
      ) ?? [])
    : [];
  const application = [...mergeChecks, "pr-browser-head"].map((name) => {
    const job = jobs.find((item) => item.name === name);
    const head = name === "pr-browser-head";
    return {
      name,
      revision: head ? "head" : "merge-result",
      outcome:
        head || mergeBase.outcome === "verified"
          ? checkOutcome(job?.status, job?.conclusion)
          : "missing",
      url: job?.html_url,
    };
  });
  const artifacts = run
    ? (optional(
        () =>
          api(`${root}/actions/runs/${run.id}/artifacts?per_page=100`, { collection: "artifacts" }),
        omissions,
        "артефакты браузерной проверки",
      ) ?? [])
    : [];
  const artifact = artifacts.find(
    (item) =>
      !item.expired && item.name === `pr-${pr.number}-browser-${sha}-${run.id}-${run.run_attempt}`,
  );

  const checks =
    optional(
      () => api(`${root}/commits/${sha}/check-runs?per_page=100`, { collection: "check_runs" }),
      omissions,
      "Checks для head SHA",
    ) ?? [];
  const statuses =
    optional(
      () => api(`${root}/commits/${sha}/statuses?per_page=100`, { collection: true }),
      omissions,
      "Statuses для head SHA",
    ) ?? [];
  const latestStatus = new Map();
  for (const status of statuses) {
    if (!mergeChecks.includes(status.context) && !latestStatus.has(status.context)) {
      latestStatus.set(status.context, status);
    }
  }
  return {
    application,
    mergeBase,
    applicationRun: run?.html_url,
    applicationAssociation: run
      ? run.pull_requests?.length
        ? "PR"
        : "event, head SHA and branch"
      : "missing",
    checks: limitCi(
      checks
        .filter(
          (check) =>
            check.name !== "opencode-pr-review" &&
            !mergeChecks.includes(check.name) &&
            !check.details_url?.includes(`/actions/runs/${runId}/`),
        )
        .map((check) => ({
          name: check.name,
          outcome: checkOutcome(check.status, check.conclusion),
          url: check.details_url,
        })),
      omissions,
      "Checks",
    ),
    statuses: limitCi(
      Array.from(latestStatus.values()).map((status) => ({
        name: status.context,
        outcome: checkOutcome(status.state),
      })),
      omissions,
      "Statuses",
    ),
    browserArtifact: artifact
      ? {
          outcome: "available",
          url: `https://github.com/${root.slice(6)}/actions/runs/${run.id}/artifacts/${artifact.id}`,
        }
      : { outcome: "missing" },
  };
}

export function collectContext(pr, comments, options) {
  const { api, repo, runId, reviewThreads, readDocument } = options;
  const root = `repos/${repo}`;
  const endpoint = `${root}/pulls/${pr.number}`;
  const omissions = [];
  const files = collectChanges(api, root, pr, omissions);
  const body = bounded(pr.body, 12_000, omissions, "описание PR");
  const requirements = collectRequirements(api, repo, body, files, omissions);
  const domain = collectDomain(files, pr.base.sha, readDocument, omissions);
  const inline =
    optional(
      () => api(`${endpoint}/comments?per_page=100`, { collection: true }),
      omissions,
      "построчные замечания",
    ) ?? [];
  const reviews =
    optional(
      () => api(`${endpoint}/reviews?per_page=100`, { collection: true }),
      omissions,
      "предыдущие ревью",
    ) ?? [];
  const threads = inline.length
    ? (optional(() => reviewThreads(repo, pr.number), omissions, "состояния обсуждений ревью") ??
      [])
    : [];
  const threadsByRoot = new Map(threads.map((thread) => [thread.comments.nodes[0]?.id, thread]));
  if (comments.length > 12 || inline.length > 16 || reviews.length > 6) {
    omissions.push(
      "В контексте оставлены последние 12 общих, 16 построчных комментариев и 6 формальных ревью.",
    );
  }
  return {
    pr: {
      number: pr.number,
      url: pr.html_url,
      title: pr.title,
      body,
      baseSha: pr.base.sha,
      headSha: pr.head.sha,
    },
    files,
    domain,
    requirements,
    discussion: {
      comments: comments.slice(-12).map((item) => commentView(item, omissions)),
      reviews: reviews.slice(-6).map((item) => ({
        ...commentView(item, omissions),
        state: item.state,
        sha: item.commit_id,
      })),
      inline: inline.slice(-16).map((item) => {
        const rootComment = item.in_reply_to_id
          ? inline.find(({ id }) => id === item.in_reply_to_id)
          : item;
        const thread = threadsByRoot.get(rootComment?.node_id);
        return {
          ...commentView(item, omissions),
          path: item.path,
          line: item.line,
          originalLine: item.original_line,
          sha: item.commit_id,
          replyTo: item.in_reply_to_id,
          resolved: thread?.isResolved ?? null,
          outdated: thread?.isOutdated ?? null,
          diff: bounded(item.diff_hunk, 1200, omissions, `контекст замечания ${item.id}`),
        };
      }),
    },
    ci: collectCi(api, root, pr, runId, omissions),
    omissions: [...new Set(omissions)],
  };
}
