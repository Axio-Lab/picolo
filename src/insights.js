const jira = require("./jira");
const llm = require("./llm");
const quality = require("./quality");
const { read, listItems } = require("./store");

async function safeCount(actor, jql) {
  try {
    return await jira.countIssues(actor, jql);
  } catch (error) {
    return null;
  }
}

function days(ms) {
  return Math.round((ms / 86400000) * 10) / 10;
}

async function projectMetrics({ projectKey }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const p = `project = ${key}`;
  const queries = {
    open: `${p} AND statusCategory != Done`,
    inProgress: `${p} AND statusCategory = "In Progress"`,
    created14d: `${p} AND created >= -14d`,
    resolved14d: `${p} AND resolved >= -14d`,
    unassignedOpen: `${p} AND statusCategory != Done AND assignee is EMPTY`,
    staleInProgress: `${p} AND statusCategory = "In Progress" AND updated <= -7d`,
    blocked: `${p} AND statusCategory != Done AND issueLinkType = "is blocked by"`,
    openBugs: `${p} AND issuetype = Bug AND statusCategory != Done`,
    urgentBugs: `${p} AND issuetype = Bug AND statusCategory != Done AND priority in (Highest, High)`,
    bugsCreated14d: `${p} AND issuetype = Bug AND created >= -14d`,
    bugsResolved14d: `${p} AND issuetype = Bug AND resolved >= -14d`,
  };
  const sprintSearch = jira.searchIssues(ctx.actor, `${p} AND sprint in openSprints()`, { max: 500 }).catch(() => []);
  const [entries, resolved, sprintIssues, stale, urgent, unassigned] = await Promise.all([
    Promise.all(Object.entries(queries).map(async ([name, jql]) => [name, await safeCount(ctx.actor, jql)])),
    jira.searchIssues(ctx.actor, `${p} AND resolved >= -30d ORDER BY resolved DESC`, {
      fields: ["created", "resolutiondate", "issuetype"],
      max: 200,
    }),
    sprintSearch,
    jira.searchIssues(ctx.actor, `${queries.staleInProgress} ORDER BY updated ASC`, { max: 10 }),
    jira.searchIssues(ctx.actor, `${queries.urgentBugs} ORDER BY priority DESC, created ASC`, { max: 10 }),
    jira.searchIssues(ctx.actor, `${queries.unassignedOpen} ORDER BY created ASC`, { max: 10 }),
  ]);
  const counts = Object.fromEntries(entries);
  const leadTimes = resolved
    .filter((issue) => issue.created && issue.resolved)
    .map((issue) => Date.parse(issue.resolved) - Date.parse(issue.created))
    .sort((a, b) => a - b);
  const median = leadTimes.length ? leadTimes[Math.floor(leadTimes.length / 2)] : null;

  let sprint = null;
  if (sprintIssues.length) {
    const done = sprintIssues.filter((issue) => issue.statusCategory === "done").length;
    sprint = {
      total: sprintIssues.length,
      done,
      inProgress: sprintIssues.filter((issue) => issue.statusCategory === "indeterminate").length,
      todo: sprintIssues.filter((issue) => issue.statusCategory === "new").length,
      percentDone: Math.round((done / sprintIssues.length) * 100),
    };
  }

  return {
    projectKey: key,
    counts,
    leadTime30d: { resolved: leadTimes.length, medianDays: median === null ? null : days(median) },
    sprint,
    lists: {
      stale: stale.map((issue) => ({ key: issue.key, summary: issue.summary, status: issue.status, updated: issue.updated })),
      urgentBugs: urgent.map((issue) => ({ key: issue.key, summary: issue.summary, priority: issue.priority, status: issue.status })),
      unassigned: unassigned.map((issue) => ({ key: issue.key, summary: issue.summary, type: issue.type, created: issue.created })),
    },
    queries,
  };
}

async function automationMetrics({ projectKey }) {
  const key = jira.asProjectKey(projectKey);
  const recipes = await listItems("recipe", key, { max: 100 });
  const runs = await listItems("run", key, { max: 500 });
  const approvals = await listItems("approval", key, { max: 100 });
  const since = Date.now() - 30 * 86400000;
  const recent = runs.filter((run) => Date.parse(run.startedAt) >= since);
  return {
    recipes: recipes.length,
    published: recipes.filter((recipe) => recipe.status === "published").length,
    runs30d: recent.length,
    completed30d: recent.filter((run) => run.status === "completed").length,
    failed30d: recent.filter((run) => run.status === "failed").length,
    skipped30d: recent.filter((run) => run.status === "skipped").length,
    waitingApproval: approvals.length,
    timeSavedHours: Math.round((recipes.reduce((sum, recipe) => sum + Number(recipe.stats?.timeSavedMs || 0), 0) / 3600000) * 10) / 10,
    failures: recent
      .filter((run) => run.status === "failed")
      .slice(0, 5)
      .map((run) => ({ recipe: run.recipeName, issueKey: run.issueKey, error: run.error })),
  };
}

async function getInsights({ projectKey }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const [flow, qualityStats, automation] = await Promise.all([
    projectMetrics({ projectKey: key }, ctx),
    quality.qualityTrends({ projectKey: key }),
    automationMetrics({ projectKey: key }),
  ]);
  const decision = await read(`decision:${key}`, null);
  return {
    flow,
    quality: qualityStats,
    automation,
    release: decision ? { verdict: decision.verdict, summary: decision.summary, at: decision.at, scope: decision.scope } : null,
  };
}

function ruleRecommendations(insights) {
  const out = [];
  const c = insights.flow.counts;
  if (insights.release?.verdict === "Not ready") out.push({ risk: "Release is not ready", evidence: insights.release.summary, action: "Clear blocking bugs and failing tests before the release date." });
  if (c.urgentBugs) out.push({ risk: "Urgent bugs open", evidence: `${c.urgentBugs} open bugs at High or Highest`, action: "Assign each urgent bug an owner today." });
  if (c.staleInProgress) out.push({ risk: "Work is stuck", evidence: `${c.staleInProgress} in-progress items not updated for 7 days`, action: "Ask the assignees for a blocker or move them back to To Do." });
  if (c.unassignedOpen) out.push({ risk: "Unowned work", evidence: `${c.unassignedOpen} open items have no assignee`, action: "Triage unassigned work in the next standup." });
  if (c.bugsCreated14d !== null && c.bugsResolved14d !== null && c.bugsCreated14d > c.bugsResolved14d) {
    out.push({ risk: "Bug inflow exceeds fixes", evidence: `${c.bugsCreated14d} bugs created vs ${c.bugsResolved14d} resolved in 14 days`, action: "Reserve capacity for bug fixing this sprint." });
  }
  if (insights.automation.failed30d) out.push({ risk: "Automations failing", evidence: `${insights.automation.failed30d} failed recipe runs in 30 days`, action: "Open Automate and fix or pause the failing recipes." });
  return out.slice(0, 5);
}

async function getRecommendation({ projectKey }, ctx) {
  const insights = await getInsights({ projectKey }, ctx);
  if (!(await llm.isConfigured())) {
    return { source: "rules", headline: "Recommendations from Picolo rules", items: ruleRecommendations(insights) };
  }
  const result = await llm.generate({
    tier: "fast",
    timeoutMs: ctx.aiBudgetMs || 20000,
    system:
      "You are a delivery lead. From the metrics, name the most important risks and one concrete action each. " +
      "Every evidence line must quote a number from the metrics. Do not mention metrics that are null.",
    prompt: llm.data("project metrics", {
      counts: insights.flow.counts,
      leadTime30d: insights.flow.leadTime30d,
      sprint: insights.flow.sprint,
      stale: insights.flow.lists.stale,
      urgentBugs: insights.flow.lists.urgentBugs,
      quality: insights.quality,
      automation: insights.automation,
      release: insights.release,
    }),
    schema: {
      type: "object",
      properties: {
        headline: { type: "string" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { risk: { type: "string" }, evidence: { type: "string" }, action: { type: "string" } },
            required: ["risk", "evidence", "action"],
          },
        },
      },
      required: ["headline", "items"],
    },
  });
  return { source: "gemini", headline: result.headline, items: (result.items || []).slice(0, 5) };
}

module.exports = { projectMetrics, automationMetrics, getInsights, getRecommendation };
