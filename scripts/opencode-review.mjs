import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { collectContext, snapshotMatches } from "./opencode-review-context.mjs";
import { writeReviewMaterials } from "./opencode-review-materials.mjs";

const bot = "github-actions[bot]";
const shaPattern = /^[a-f0-9]{40}$/u;
const positiveId = /^[1-9]\d*$/u;

function gitDocument(path, sha) {
  return execFileSync("git", ["show", `${sha}:${path}`], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1024 * 1024,
    timeout: 5000,
  });
}

function gh(args, input) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
    timeout: 20_000,
  });
}

function githubApi(path, { collection } = {}) {
  const args = ["api", path];
  if (collection) args.push("--paginate", "--slurp");
  const response = JSON.parse(gh(args));
  if (!collection) return response;
  return response.flatMap((page) => {
    const items = collection === true ? page : page[collection];
    if (!Array.isArray(items)) throw new Error("Invalid paginated GitHub response");
    return items;
  });
}

function githubReviewThreads(repo, number) {
  const [owner, name] = repo.split("/");
  const query = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        reviewThreads(first: 50, after: $endCursor) {
          nodes { isResolved isOutdated comments(first: 1) { nodes { id } } }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`;
  const pages = JSON.parse(
    gh([
      "api",
      "graphql",
      "--paginate",
      "--slurp",
      "-f",
      `query=${query}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ]),
  );
  return pages.flatMap((page) => page.data.repository.pullRequest.reviewThreads.nodes);
}

function postReview(repo, number, body) {
  const url = gh(["pr", "comment", number, "--repo", repo, "--body-file", "-"], body).trim();
  const prefix = `https://github.com/${repo}/pull/${number}#issuecomment-`;
  if (!url.startsWith(prefix) || !positiveId.test(url.slice(prefix.length))) {
    throw new Error("GitHub CLI did not return the ID of a PR comment");
  }
  return Number(url.slice(prefix.length));
}

function marker(number, headSha) {
  return `<!-- opencode-pr-review:v1 pr=${number} head=${headSha} -->`;
}

function matchesComment(comment, issueUrl, tag) {
  return (
    comment.user?.type === "Bot" &&
    comment.user.login === bot &&
    comment.issue_url === issueUrl &&
    comment.body?.startsWith(`${tag}\n`) &&
    Boolean(comment.body.slice(tag.length).trim())
  );
}

function existingComment(comments, issueUrl, tag) {
  const found = comments.filter((comment) => matchesComment(comment, issueUrl, tag));
  if (found.length > 1) throw new Error("Multiple AI review comments for the same PR revision");
  return found[0];
}

function confirmComment(api, root, issueUrl, tag, id, body) {
  const comment = api(`${root}/issues/comments/${id}`);
  if (
    !matchesComment(comment, issueUrl, tag) ||
    comment.id !== id ||
    comment.body.trimEnd() !== body.trimEnd()
  ) {
    throw new Error("GitHub did not confirm publication of the AI review");
  }
  console.log(`Verified AI review comment: ${comment.html_url}`);
}

function nonEmpty(value, max = 1000) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

export function validateResult(result, context) {
  const fields = ["conditions", "impact", "basis", "verification"];
  const validList = (list) =>
    Array.isArray(list) && list.length <= 8 && list.every((item) => nonEmpty(item, 700));
  const expected = new Set(context.receipts.map(({ receipt }) => receipt));
  if (
    !result ||
    !Array.isArray(result.findings) ||
    result.findings.length > 12 ||
    !validList(result.unverified) ||
    !validList(result.risks) ||
    !Array.isArray(result.receipts) ||
    result.receipts.length !== new Set(result.receipts).size ||
    !result.receipts.every((receipt) => expected.has(receipt)) ||
    !result.findings.every(
      (finding) =>
        finding &&
        ["P0", "P1", "P2"].includes(finding.priority) &&
        nonEmpty(finding.file, 300) &&
        context.files.some(
          ({ path, previousPath }) => path === finding.file || previousPath === finding.file,
        ) &&
        Number.isSafeInteger(finding.line) &&
        finding.line > 0 &&
        fields.every((field) => nonEmpty(finding[field])),
    )
  ) {
    throw new Error("Invalid AI review result structure");
  }
  return result;
}

function readResult(directory, context) {
  const path = join(directory, "review.json");
  let result;
  try {
    if (statSync(path).size > 60_000) throw new Error("AI review result is too large");
    result = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("OpenCode did not write review.json");
    if (error instanceof SyntaxError) throw new Error("Invalid JSON in review.json");
    throw error;
  }
  return validateResult(result, context);
}

function text(value) {
  return value
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .replace(/[&<>@]/gu, (char) => `&#${char.charCodeAt(0)};`)
    .replace(/[\\`*_[\]]/gu, "\\$&");
}

const outcomeLabels = {
  success: "успех",
  failed: "ошибка",
  pending: "не завершена",
  missing: "нет подтверждения",
};

function section(title, values) {
  return [
    `### ${title}`,
    ...(values.length ? values.map((value) => `- ${text(value)}`) : ["- Не отмечены."]),
    "",
  ];
}

export function formatReview(
  result,
  context,
  { repo, number, headSha, baseSha, runId, runAttempt },
) {
  const received = new Set(result.receipts);
  const unconfirmed = context.receipts
    .filter(({ receipt }) => !received.has(receipt))
    .map(({ file }) => file);
  const omissions = [
    ...context.omissions,
    ...(unconfirmed.length
      ? [`Модель не подтвердила чтение ${unconfirmed.length} частей: ${unconfirmed.join(", ")}.`]
      : []),
  ];
  const unverified = [...omissions, ...result.unverified];
  const lines = [
    marker(number, headSha),
    "## Независимое AI-ревью",
    "",
    `Проверенный head: \`${headSha}\` · base: \`${baseSha}\` · [Прогон Actions](https://github.com/${repo}/actions/runs/${runId}/attempts/${runAttempt})`,
    "",
  ];
  if (unverified.length) lines.push("**Ревью неполное.** См. непроверенные области ниже.", "");
  lines.push("### Подтверждённые замечания");
  if (result.findings.length === 0) {
    lines.push(
      unverified.length
        ? "В проверенной части подтверждённых дефектов не найдено."
        : "Подтверждённых дефектов не найдено.",
    );
  }
  for (const finding of result.findings) {
    lines.push(
      `- **${finding.priority} — ${text(finding.file)}:${finding.line}**`,
      `  - Условия: ${text(finding.conditions)}`,
      `  - Последствие: ${text(finding.impact)}`,
      `  - Основание: ${text(finding.basis)}`,
      `  - Проверка исправления: ${text(finding.verification)}`,
    );
  }
  lines.push(
    "",
    ...section("Непроверенные области", unverified),
    ...section("Остаточные риски", result.risks),
    "### CI на момент сбора",
  );
  for (const job of context.ci.application) {
    lines.push(
      `- \`${job.name}\` (${job.revision === "head" ? "точный head" : "результат слияния"}): ${outcomeLabels[job.outcome]}.`,
    );
  }
  if (context.ci.applicationAssociation === "event, head SHA and branch") {
    lines.push("- Прогон CI сопоставлен по событию, ветке и head SHA; Actions не вернул номер PR.");
  }
  if (context.ci.browserArtifact.outcome === "available") {
    lines.push(
      `- [Артефакт браузера](${context.ci.browserArtifact.url}) найден; содержимое не проверялось этим workflow.`,
    );
  } else {
    lines.push("- Артефакт браузера для этой попытки и SHA отсутствовал.");
  }
  const observations = [...context.ci.checks, ...context.ci.statuses];
  if (observations.length) {
    lines.push(
      "",
      "<details>",
      "<summary>Checks и Statuses для head SHA</summary>",
      "",
      ...observations.map(({ name, outcome }) => `- ${text(name)}: ${outcomeLabels[outcome]}.`),
      "",
      "</details>",
    );
  }
  return lines.join("\n");
}

export function run(command, options) {
  const {
    repo,
    number,
    baseSha,
    headSha,
    runId,
    runAttempt,
    directory,
    api = githubApi,
    post = postReview,
    reviewThreads = githubReviewThreads,
    readDocument = gitDocument,
    output,
  } = options;
  if (
    !["prepare", "publish"].includes(command) ||
    !/^[\w.-]+\/[\w.-]+$/u.test(repo) ||
    ![number, runId, runAttempt].every((id) => positiveId.test(id)) ||
    ![baseSha, headSha].every((sha) => shaPattern.test(sha))
  ) {
    throw new Error("Invalid review workflow metadata");
  }
  const root = `repos/${repo}`;
  const issueUrl = `https://api.github.com/${root}/issues/${number}`;
  const tag = marker(number, headSha);
  const current = () => api(`${root}/pulls/${number}`);
  const listComments = () =>
    api(`${root}/issues/${number}/comments?per_page=100`, { collection: true });
  const pr = current();
  if (!snapshotMatches(pr, options)) {
    console.log("PR no longer matches this review; nothing was published");
    return "stale";
  }
  const comments = listComments();
  const existing = existingComment(comments, issueUrl, tag);
  if (existing) {
    confirmComment(api, root, issueUrl, tag, existing.id, existing.body);
    return "duplicate";
  }

  if (command === "prepare") {
    const context = collectContext(pr, comments, { ...options, api, reviewThreads, readDocument });
    if (!snapshotMatches(current(), options)) {
      console.log("PR changed while collecting context; no model was called");
      return "stale";
    }
    const work = mkdtempSync(".opencode-review-");
    writeReviewMaterials(work, context);
    output("directory", work);
    output("mode", "analyze");
    return "analyze";
  }

  const context = JSON.parse(readFileSync(join(directory, "snapshot.json"), "utf8"));
  if (
    context.pr.headSha !== headSha ||
    context.pr.baseSha !== baseSha ||
    String(context.pr.number) !== number
  ) {
    throw new Error("Review context does not match the expected PR revision");
  }
  const body = formatReview(readResult(directory, context), context, options);
  if (body.length > 60_000) throw new Error("Review comment exceeds the allowed size");
  if (!snapshotMatches(current(), options)) {
    console.log("PR changed during review; nothing was published");
    return "stale";
  }
  const id = post(repo, number, body);
  confirmComment(api, root, issueUrl, tag, id, body);
  return "published";
}

if (import.meta.main) {
  const env = process.env;
  run(process.argv[2], {
    repo: env.GITHUB_REPOSITORY,
    number: env.PR_NUMBER,
    baseSha: env.BASE_SHA,
    headSha: env.HEAD_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    directory: env.REVIEW_DIR,
    output: (name, value) => appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`),
  });
}
