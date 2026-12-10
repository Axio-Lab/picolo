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
  },
  searchIssues: {
    kind: "read",
    description: "Search work items with JQL. Returns key, summary, status, priority, type, assignee.",
    inputs: { jql: "JQL query", max: "Maximum results, up to 50" },
    run: (input, ctx) => jira.searchIssues(ctx.actor, String(input.jql || ""), { max: Math.min(Number(input.max) || 20, 50) }),
  },
  findSimilarIssues: {
    kind: "read",
    description: "Find work items in the same project whose text resembles this one. Use for duplicate checks.",
    inputs: { issueKey: "Work item key" },
    run: async (input, ctx) => {
      const issue = await jira.getIssue(ctx.actor, input.issueKey, { comments: 0 });
      const words = keywords(issue.summary);
      if (!words.length) return [];
      const text = words.map((word) => `text ~ ${jira.jqlString(word)}`).join(" OR ");
      const found = await jira.searchIssues(
        ctx.actor,
        `project = ${issue.projectKey} AND key != ${issue.key} AND (${text}) ORDER BY created DESC`,
        { max: 20 },
      );
      return found.map((item) => ({ key: item.key, summary: item.summary, status: item.status, type: item.type, created: item.created }));
    },
  },
  getReleaseReadiness: {
    kind: "read",
    description: "Score a project or fix version as Ready, At risk, or Not ready from tests, results, and bugs.",
    inputs: { projectKey: "Project key", version: "Optional fix version name" },
    run: (input, ctx) => quality.getReleaseReadiness(input, ctx),
  },
  getTraceability: {
    kind: "read",
    description: "List requirements with their tests, results, and open defects.",
    inputs: { projectKey: "Project key", issueKey: "Optional work item key" },
    run: (input, ctx) => quality.getTraceability(input, ctx),
  },
  getQualityTrends: {
    kind: "read",
    description: "Pass rate, failures, flaky tests, and defects raised over the last 30 days.",
    inputs: { projectKey: "Project key" },
    run: (input) => quality.qualityTrends(input),
  },
  getProjectHealth: {
    kind: "read",
    description: "Flow, bug, sprint, and service metrics for a project.",
    inputs: { projectKey: "Project key" },
    run: (input, ctx) => require("./insights").projectMetrics(input, ctx),
  },
  getPullRequests: {
    kind: "read",
    description: "Pull requests linked to a work item, from Teamwork Graph with Jira development information as a fallback.",
    inputs: { issueKey: "Work item key" },
    run: async (input, ctx) => {
      const context = await deliveryOf(ctx.actor, input.issueKey);
      if (context?.pullRequests.length) return context.pullRequests;
      return jira.devPullRequests(ctx.actor, input.issueKey);
    },
