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
