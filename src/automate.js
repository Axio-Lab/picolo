const jira = require("./jira");
const llm = require("./llm");
const { ACTIONS, catalogForModel, runCatalogAction, issueBrief } = require("./actions");
const { read, write, remove, newId, putItem, getItem, deleteItem, listItems } = require("./store");
const { startJob } = require("./jobs");
const { addAudit } = require("./auth");
const graph = require("./graph");

const TRIGGERS = ["manual", "issue_created", "status_changed", "issue_commented", "issue_assigned"];
const MAX_STEPS = 12;

// ---------- capture ----------

async function startCapture({ projectKey, note }, ctx) {
  const key = jira.asProjectKey(projectKey);
  const activeId = await read(`capture:active:${ctx.accountId}`, null);
  if (activeId) throw new Error("You are already recording. Stop that capture first.");
  const session = {
    id: newId("cap"),
    accountId: ctx.accountId,
    projectKey: key,
    note: jira.plain(note, 500),
    status: "recording",
    startedAt: new Date().toISOString(),
    endedAt: "",
    steps: 0,
  };
  await putItem("capture", key, session);
  await write(`capture:active:${ctx.accountId}`, { id: session.id, projectKey: key }, { ttl: { value: 8, unit: "HOURS" } });
  const index = await read(`capture:project:${key}`, { accountIds: [] });
  if (!index.accountIds.includes(ctx.accountId)) index.accountIds.push(ctx.accountId);
  await write(`capture:project:${key}`, index);
  return session;
}

async function stopCapture(_input, ctx) {
  const active = await read(`capture:active:${ctx.accountId}`, null);
  if (!active) throw new Error("You are not recording.");
  const session = await getItem("capture", active.projectKey, active.id);
  await remove(`capture:active:${ctx.accountId}`);
  const index = await read(`capture:project:${active.projectKey}`, { accountIds: [] });
  index.accountIds = index.accountIds.filter((id) => id !== ctx.accountId);
  await write(`capture:project:${active.projectKey}`, index);
  if (!session) throw new Error("The capture was not found.");
  const steps = await captureSteps(session.id);
  session.status = "stopped";
  session.endedAt = new Date().toISOString();
  session.steps = steps.length;
  session.durationMs = steps.length
    ? Math.max(0, Date.parse(steps[steps.length - 1].at) - Date.parse(session.startedAt))
    : Date.parse(session.endedAt) - Date.parse(session.startedAt);
  await putItem("capture", session.projectKey, session);
  return { session, steps };
}

async function captureSteps(sessionId) {
  return (await listItems("capstep", sessionId, { max: 200 })).reverse();
}

async function activeCapture(ctx) {
  const active = await read(`capture:active:${ctx.accountId}`, null);
