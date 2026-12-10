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
