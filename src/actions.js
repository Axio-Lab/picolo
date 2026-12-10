const jira = require("./jira");
const llm = require("./llm");
const quality = require("./quality");

function list(value) {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function issueBrief(actor, issueKey, comments = 10) {
  const issue = await jira.getIssue(actor, issueKey, { comments });
  return {
    key: issue.key,
    type: issue.type,
    status: issue.status,
    priority: issue.priority,
    summary: issue.summary,
    description: issue.description.slice(0, 8000),
    reporter: issue.reporter?.name || "",
    assignee: issue.assignee?.name || "unassigned",
    labels: issue.labels,
    links: issue.links,
    comments: issue.comments.map((comment) => `${comment.author} (${comment.created}): ${comment.body.slice(0, 1500)}`),
  };
}

// Linked delivery work for one item, or null when Teamwork Graph has nothing or cannot be reached.
async function deliveryOf(actor, issueKey) {
  try {
    const [issue] = await jira.searchIssues(actor, `key = ${jira.asIssueKey(issueKey)}`, { fields: ["summary"], max: 1 });
    if (!issue) return null;
    const context = await require("./graph").deliveryContext(actor, [issue]);
    const linked = context.byKey[issue.key];
    if (!linked || (!linked.pullRequests.length && !linked.deployments.length && !linked.goals.length)) return null;
    return linked;
  } catch (error) {
    console.warn("teamwork graph lookup skipped", error.message);
    return null;
  }
}

function keywords(text) {
  const stop = new Set(["the", "and", "for", "with", "when", "from", "that", "this", "into", "does", "not", "are", "was", "can", "cannot", "after", "user", "users"]);
  return [...new Set(String(text || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [])]
    .filter((word) => !stop.has(word))
    .slice(0, 6);
}

const ACTIONS = {
  getIssue: {
    kind: "read",
    description: "Read a work item: fields, description, links, and recent comments.",
    inputs: { issueKey: "Work item key" },
    run: (input, ctx) => issueBrief(ctx.actor, input.issueKey),
