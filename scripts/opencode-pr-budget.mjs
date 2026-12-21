export const LIMIT = 3;
export const OWNER = "valerymedvedev";
export const AGENT_JOB = "opencode-pr-agent-v1";
const PUBLISH_JOB = "opencode-pr-publish-v1";
export const ADMISSION_STEP = "Record PR admission v1";
export const MODEL_STEP = "Run PR OpenCode model";

const reviewEvent = "pull_request_review_comment";
const events = ["issue_comment", reviewEvent];
const waiting = ["queued", "requested", "waiting", "pending"];

function requireHistory(condition, message) {
  if (!condition) throw new Error(`Uncertain Actions history: ${message}`);
}

export function commandFromEvent(eventName, event) {
  const comment = event.comment;
  if (
    event.action !== "created" ||
    !events.includes(eventName) ||
    comment?.user?.type !== "User" ||
    comment.user.login !== OWNER ||
    typeof comment.body !== "string" ||
    !/^\/(?:oc|opencode) +\S/u.test(comment.body)
  )
    return null;

  const review = eventName === reviewEvent;
  const issue = eventName === "issue_comment" && !event.issue?.pull_request;
  const number = review ? event.pull_request?.number : event.issue?.number;
  if (![number, comment.id].every((value) => Number.isSafeInteger(value) && value > 0))
    return null;
  return { number, id: comment.id, eventName, review, issue };
}

export function runTitle({ number, id }) {
  return `opencode-pr-v1:${number}:${id}`;
}

export async function listPages(api, path, field) {
  const items = [];
  const seen = new Set();
  let total;
  const perPage = 100;
  const separator = path.includes("?") ? "&" : "?";
  for (let page = 1; ; page++) {
    const response = await api(`${path}${separator}per_page=${perPage}&page=${page}`);
    const batch = field ? response?.[field] : response;
    requireHistory(Array.isArray(batch) && batch.length <= perPage, `invalid page ${page}: ${path}`);
    if (field) {
      total ??= response.total_count;
      requireHistory(
        Number.isSafeInteger(total) && total >= 0 && total === response.total_count,
        `changing or unknown total: ${path}`,
      );
    }
    for (const item of batch) {
      requireHistory(
        Number.isSafeInteger(item?.id) && item.id > 0 && !seen.has(item.id),
        `missing or repeated identity: ${path}`,
      );
      seen.add(item.id);
      items.push(item);
    }
    if (field) {
      requireHistory(items.length <= total, `too many entries: ${path}`);
      if (items.length === total) return items;
      requireHistory(batch.length === perPage, `incomplete page ${page}: ${path}`);
    } else if (batch.length < perPage) {
      return items;
    }
  }
}

async function attemptJob(api, runId, attempt) {
  const path = `actions/runs/${runId}/attempts/${attempt}`;
  const jobs = await listPages(api, `${path}/jobs`, "jobs");
  requireHistory(
    jobs.every((job) => job.run_id === runId && job.run_attempt === attempt),
    `unmatched job attempt: ${path}`,
  );
  const agents = jobs.filter(({ name }) => name === AGENT_JOB);
  requireHistory(agents.length <= 1, `duplicate agent job: ${path}`);
  return { path, job: agents[0], jobs };
}

function admission(job) {
  requireHistory(Array.isArray(job.steps), `unavailable steps for job ${job.id}`);
  const entries = job.steps.filter(({ name }) => name === ADMISSION_STEP);
  requireHistory(entries.length <= 1, `duplicate admission for job ${job.id}`);
  return entries[0];
}

export async function hasVisibleAdmission(api, runId, attempt) {
  const { job } = await attemptJob(api, runId, attempt);
  const step = job && admission(job);
  return step?.status === "completed" && step.conclusion === "success";
}

function neverStarted(record, run, attempt) {
  return record.conclusion === "cancelled" ||
    (attempt === run.run_attempt && waiting.includes(record.status));
}

async function requireLegacyHistory(api, run) {
  requireHistory(Number.isSafeInteger(run.run_attempt) && run.run_attempt >= 1,
    `invalid legacy run ${run.id}`);
  for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
    const { path, jobs } = await attemptJob(api, run.id, attempt);
    if (jobs.length === 1 && jobs[0].name === "agent") continue;
    if (jobs.length === 0) {
      const record = await api(path);
      if (record.id === run.id && record.run_attempt === attempt && neverStarted(record, run, attempt))
        continue;
    }
    throw new Error(`Uncertain Actions history: unrecognized legacy run ${run.id}`);
  }
}

async function wasAdmitted(api, run, attempt) {
  const { job, jobs, path } = await attemptJob(api, run.id, attempt);
  if (!job) {
    // A publisher-only re-run can have jobs, but does not start the agent job.
    const record = await api(path);
    const publisherOnly = attempt > 1 && jobs.length === 1 && jobs[0].name === PUBLISH_JOB;
    requireHistory(
      record.id === run.id && record.run_attempt === attempt &&
        (publisherOnly || (jobs.length === 0 && neverStarted(record, run, attempt))),
      `missing agent job: ${path}`,
    );
    return false;
  }

  if (job.status !== "completed") {
    // Only jobs still waiting for the common concurrency slot can be ignored.
    requireHistory(
      waiting.includes(job.status) && !job.steps?.some(({ started_at }) => started_at),
      `agent not finalized: ${path}`,
    );
    return false;
  }
  const step = admission(job);
  if (step?.status === "completed" && step.conclusion === "success") return true;
  const model = job.steps.find(({ name }) => name === MODEL_STEP);
  requireHistory(
    !model || model.conclusion === "skipped" || (!model.started_at && !model.conclusion),
    `model without admission: ${path}`,
  );
  if (!step) {
    requireHistory(
      ["skipped", "cancelled"].includes(job.conclusion) && job.steps.length === 0,
      `missing admission step: ${path}`,
    );
  } else {
    requireHistory(
      (step.status === "completed" && ["skipped", "failure", "cancelled"].includes(step.conclusion)) ||
        (job.conclusion === "cancelled" && !step.started_at),
      `unfinished admission: ${path}`,
    );
  }
  return false;
}

export async function budgetFor(api, command, { runId, runAttempt, createdAt, retentionDays, now = Date.now() }) {
  // GitHub is the only ledger. Do not silently reset an older PR after retention.
  const created = Date.parse(createdAt);
  requireHistory(
    Number.isSafeInteger(retentionDays) && retentionDays > 0 &&
      Number.isFinite(created) && created <= now && now - created < retentionDays * 86_400_000,
    "PR creation is outside the available retention window",
  );
  const current = await api(`actions/runs/${runId}`);
  requireHistory(
    current.id === runId && current.run_attempt === runAttempt &&
      current.event === command.eventName && current.display_title === runTitle(command) &&
      current.actor?.login === OWNER && current.actor.type === "User" &&
      Number.isSafeInteger(current.workflow_id),
    "current run is missing or does not match the PR command",
  );
  // No event/actor/date filters here: GitHub caps filtered lists at 1,000 runs.
  const runs = await listPages(api, `actions/workflows/${current.workflow_id}/runs`, "workflow_runs");
  requireHistory(
    runs.some((run) => run.id === runId && run.run_attempt === runAttempt &&
      run.display_title === current.display_title),
    "current attempt is not visible in the workflow run list",
  );

  let admitted = 0;
  for (const run of runs) {
    if (typeof run.actor?.login === "string" && run.actor.login && run.actor.login !== OWNER) continue;
    if (run.actor?.type === "Bot") continue;

    const title = run.display_title;
    requireHistory(typeof title === "string" && title.trim(), `missing or invalid run title for run ${run.id}`);
    if (/^opencode-issue:[1-9]\d*:[1-9]\d*$/u.test(title)) {
      requireHistory(run.event === "issue_comment", `invalid issue run ${run.id}`);
      continue;
    }
    const prRun = /^opencode-pr-v1:([1-9]\d*):[1-9]\d*$/u.exec(title);
    if (!prRun) {
      // Older versions used GitHub's human-readable title, without a machine prefix.
      requireHistory(!/^opencode-(?:pr|issue)(?:[:-]|$)/iu.test(title.trim()),
        `missing or invalid run title for run ${run.id}`);
      await requireLegacyHistory(api, run);
      continue;
    }
    if (prRun[1] !== String(command.number)) continue;
    requireHistory(typeof run.actor?.login === "string" && typeof run.actor?.type === "string",
      `missing actor for run ${run.id}`);
    requireHistory(
      run.actor.login === OWNER && run.actor.type === "User" &&
        events.includes(run.event) && run.workflow_id === current.workflow_id &&
        Number.isSafeInteger(run.run_attempt) && run.run_attempt >= 1,
      `invalid matching run ${run.id}`,
    );
    const last = run.id === runId ? runAttempt - 1 : run.run_attempt;
    for (let attempt = 1; attempt <= last; attempt++) {
      if (await wasAdmitted(api, run, attempt)) admitted++;
      if (admitted >= LIMIT) return { allowed: false, attempt: LIMIT + 1, stop: "limit_exhausted" };
    }
  }
  return { allowed: true, attempt: admitted + 1 };
}
