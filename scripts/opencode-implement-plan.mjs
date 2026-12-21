import { createHash } from "node:crypto";
import { OWNER } from "./opencode-pr-budget.mjs";
import { references } from "./opencode-review-context.mjs";

export const shaPattern = /^[a-f0-9]{40}$/u;
export const maxTickets = 6;

export function implementationCommand(name, event) {
  if (name !== "issue_comment" || event.action !== "created" || event.issue?.pull_request ||
      event.comment?.user?.type !== "User" || event.comment.user.login !== OWNER) return null;
  const match = /^\/(?:oc|opencode) implement-spec #([1-9][0-9]*)(?: resume ([a-f0-9]{40}))?$/u
    .exec(event.comment.body ?? "");
  const source = event.issue?.number;
  const spec = Number(match?.[1]);
  if (!match || !Number.isSafeInteger(spec) || !Number.isSafeInteger(source) || source < 1 || source === spec)
    return null;
  return { source, spec, resume: match[2], branch: `implement-spec/${spec}` };
}

function requirePlan(condition, problem) {
  if (!condition) throw new Error(problem);
}

function checkIssue(issue, id, root) {
  requirePlan(issue?.number === id && Number.isSafeInteger(issue.id) && issue.id > 0 &&
    !issue.pull_request && issue.state === "open" &&
    issue.repository_url === root && typeof issue.body === "string" && issue.body.trim(),
  `Issue #${id} is not an open documented issue of this repository`);
  const { id: issueId, number, title, body, html_url: url } = issue;
  return { id: issueId, number, title, body, url };
}

function approvalSection(body, name) {
  const headings = body.split(/^#{1,6}[ \t]+/mu);
  return headings.find((section) => section.split("\n")[0].trim() === name)?.split("\n").slice(1).join("\n") ?? "";
}

function ownerApproval(comments, command, ids, repo, root) {
  const approvals = comments.filter((comment) => {
    if (comment.user?.login !== OWNER || comment.user.type !== "User" ||
        comment.author_association !== "OWNER" || comment.issue_url !== `${root}/issues/${command.source}` ||
        !Number.isSafeInteger(comment.id) || typeof comment.body !== "string") return false;
    const spec = references(approvalSection(comment.body, "Спецификация"), repo).issues;
    const tickets = references(approvalSection(comment.body, "Утверждённые тикеты"), repo).issues;
    return spec.length === 1 && spec[0] === String(command.spec) &&
      tickets.length === ids.length && ids.every((id) => tickets.includes(String(id)));
  });
  requirePlan(approvals.length === 1, "Expected one owner approval covering the exact specification and tickets");
  const { id, body } = approvals[0];
  return { id, body, author: OWNER, url: `https://github.com/${repo}/issues/${command.source}#issuecomment-${id}` };
}

export function recordMilestone(tickets, completed, milestone) {
  const ticket = tickets.find(({ number }) => number === milestone);
  requirePlan(ticket && !completed.includes(milestone) &&
    ticket.blockedBy.every((id) => completed.includes(id)),
  `Ticket #${milestone} is unknown, complete or still blocked`);
  return [...completed, milestone];
}

export function checkpointMessage(subject, spec, ticket, assignment) {
  requirePlan(/^[a-f0-9]{64}$/u.test(assignment), "Invalid approved assignment fingerprint");
  const reference = ticket ?? spec;
  const summary = `${subject} (#${reference})`;
  return `${summary}\n\nImplement-Spec: #${spec}\nImplement-Assignment: sha256:${assignment}\n${ticket ? `Implement-Ticket: #${ticket}` : "Implement-Review: complete"}`;
}

export function resumeState(comparison, { base, start, spec, tickets, assignment }) {
  requirePlan(comparison?.status === "ahead" && comparison.merge_base_commit?.sha === base &&
    comparison.commits?.at(-1)?.sha === start && comparison.total_commits === comparison.commits.length &&
    comparison.commits.length <= maxTickets + 1, "The integration tip is not a verifiable checkpoint on the current base");
  let completed = [];
  let reviewed = false;
  let previous = base;
  for (const item of comparison.commits) {
    requirePlan(!reviewed && item.parents?.length === 1 && item.parents[0].sha === previous && shaPattern.test(item.sha),
      "The integration branch is not a linear chain of published checkpoints");
    const trailer = new RegExp(`\\n\\nImplement-Spec: #${spec.number}\\nImplement-Assignment: sha256:([a-f0-9]{64})\\n(?:Implement-Ticket: #([1-9][0-9]*)|Implement-Review: complete)\\n?$`, "u")
      .exec(item.commit?.message ?? "");
    requirePlan(trailer, "Incompatible checkpoint metadata; human decision required before resuming");
    requirePlan(trailer[1] === assignment, "The approved assignment changed; human decision required before resuming");
    if (trailer[2]) completed = recordMilestone(tickets, completed, Number(trailer[2]));
    else {
      requirePlan(completed.length === tickets.length, "Review was recorded before all tickets were integrated");
      reviewed = true;
    }
    previous = item.sha;
  }
  return { completed, reviewed };
}

export async function currentRef(api, branch) {
  const refs = await api(`git/matching-refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`);
  requirePlan(Array.isArray(refs), "GitHub did not return branch refs");
  const exact = refs.filter(({ ref }) => ref === `refs/heads/${branch}`);
  requirePlan(exact.length <= 1 && (!exact.length || shaPattern.test(exact[0].object?.sha)),
    "GitHub did not confirm the branch tip");
  return exact[0]?.object.sha ?? null;
}

export async function prepareImplementation(api, pages, repo, defaultBranch, base, command) {
  requirePlan(shaPattern.test(base) && await currentRef(api, defaultBranch) === base,
    "The default branch changed; send a new command for the current base");
  const root = `https://api.github.com/repos/${repo}`;
  const [original, specification, children, comments, tip] = await Promise.all([
    api(`issues/${command.source}`),
    api(`issues/${command.spec}`),
    pages(`issues/${command.spec}/sub_issues`),
    pages(`issues/${command.source}/comments`),
    currentRef(api, command.branch),
  ]);
  const source = checkIssue(original, command.source, root);
  const spec = checkIssue(specification, command.spec, root);
  const origins = references(spec.body.split("\n").filter((line) =>
    /исходн\p{L}*[ \t]+(?:обращени\p{L}*|issue)|(?:originating|source)[ \t]+issue/iu.test(line),
  ).join("\n"), repo).issues;
  requirePlan(origins.length === 1 && origins[0] === String(source.number),
    "The specification does not identify this single originating Issue");
  requirePlan(children.length > 0 && children.length <= maxTickets,
    `Expected 1–${maxTickets} distinct GitHub sub-issues of the specification`);
  const childIds = new Map();
  const identities = new Set();
  for (const child of children) {
    const { id, number } = child;
    requirePlan(child.repository_url === root && !child.pull_request &&
      Number.isSafeInteger(id) && id > 0 && !identities.has(id) &&
      Number.isSafeInteger(number) && number > 0 && !childIds.has(number) &&
      number !== command.source && number !== command.spec,
    `Invalid GitHub sub-issue #${number} identity`);
    identities.add(id);
    childIds.set(number, id);
  }
  const ids = [...childIds.keys()].sort((a, b) => a - b);
  const approval = ownerApproval(comments, command, ids, repo, root);
  const tickets = await Promise.all(ids.map(async (id) => {
    const issue = checkIssue(await api(`issues/${id}`), id, root);
    requirePlan(issue.id === childIds.get(id), `GitHub sub-issue #${id} does not match the fetched Issue`);
    requirePlan(references(issue.body, repo).issues.includes(String(command.spec)),
      `Ticket #${id} does not reference this specification`);
    const dependencies = await pages(`issues/${id}/dependencies/blocked_by`);
    const blockedBy = dependencies.map((item) => {
      requirePlan(item.number !== id && childIds.has(item.number) && childIds.get(item.number) === item.id &&
        item.repository_url === root &&
        item.state === "open" && !item.pull_request, `Ticket #${id} has an unapproved dependency`);
      return item.number;
    }).sort((a, b) => a - b);
    return { ...issue, blockedBy };
  }));
  let reachable = [];
  for (let count = 0; count < tickets.length; count++) {
    const next = tickets.find(({ number, blockedBy }) =>
      !reachable.includes(number) && blockedBy.every((id) => reachable.includes(id)));
    requirePlan(next, "The approved ticket graph contains a cycle");
    reachable = recordMilestone(tickets, reachable, next.number);
  }
  requirePlan(tip === (command.resume ?? null), command.resume
    ? "The requested resume SHA does not match the integration branch; human decision required"
    : "An integration branch already exists; use a new explicit resume command with its published SHA");
  // The assignment is immutable across checkpoints. The per-run digest also
  // binds the current branch, starting SHA, and completed tickets.
  const requirements = { source, spec, approval, tickets, base };
  const assignment = createHash("sha256")
    .update(JSON.stringify({ version: 1, repo, ...requirements }))
    .digest("hex");
  const plan = { ...requirements, assignment, start: tip ?? base, branch: command.branch, completed: [] };
  if (tip) {
    const state = resumeState(await api(`compare/${base}...${tip}`), plan);
    requirePlan(!state.reviewed, "The integration branch is complete and awaiting human review");
    plan.completed = state.completed;
  }
  requirePlan(Buffer.byteLength(JSON.stringify(plan)) <= 144 * 1024,
    "Approved requirements exceed the headless context limit");
  return plan;
}
