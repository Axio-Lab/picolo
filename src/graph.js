const crypto = require("crypto");
const forgeApi = require("@forge/api");
const { graph: twg, types } = require("@forge/teamwork-graph");
const jira = require("./jira");
const { read, write, remove, getItem, listItems } = require("./store");

const api = forgeApi.default || forgeApi;
const route = forgeApi.route;

const CONNECTION_KEY = "graph:connection";
const STATUS_KEY = "graph:status";
const CLOUD_KEY = "site:cloudId";
const DOCUMENT = "atlassian:document";
const BATCH = 100;
const AUDIENCE_TTL_MS = 60 * 60 * 1000;

// ---------- reading the graph ----------

async function rememberCloudId(cloudId) {
  if (cloudId && (await read(CLOUD_KEY, "")) !== cloudId) await write(CLOUD_KEY, cloudId);
}

function graphClient(actor) {
  return actor ? api.asUser(actor) : api.asUser();
}

async function query(actor, text, variables) {
  const response = await graphClient(actor).requestTeamworkGraph(text, variables);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.errors?.[0]?.message || `Teamwork Graph returned ${response.status}.`);
  if (!body.data && body.errors?.length) throw new Error(body.errors[0].message);
  return body;
}

function nodes(connection) {
  return (connection?.edges || []).map((edge) => edge?.node).filter(Boolean);
}

const DELIVERY_FIELDS = (alias, ari) => `
  ${alias}pr: jiraWorkItemLinkedExternalPullRequests(id: "${ari}", first: 10) {
    edges { node { ... on ExternalPullRequest { title status url provider { name } } } }
  }
  ${alias}dep: jiraWorkItemLinkedExternalDeployments(id: "${ari}", first: 10) {
    edges { node { ... on ExternalDeployment { displayName state url lastUpdatedAt environment { displayName type } } } }
  }
  ${alias}goal: jiraWorkItemGoals(id: "${ari}", first: 10) {
    edges { node { ... on AtlassianGoal { name url key } } }
  }`;

// Pull requests, deployments, and goals linked to each work item, permission-filtered for the actor.
async function deliveryContext(actor, issues, { max = 48 } = {}) {
  const cloudId = await read(CLOUD_KEY, "");
  if (!cloudId) return { available: false, reason: "Open Picolo once so it can learn this site's id.", byKey: {} };
  const items = issues.filter((issue) => issue?.id && issue?.key).slice(0, max);
  const byKey = {};
  const errors = [];
  let hidden = 0;
  const chunks = [];
  for (let index = 0; index < items.length; index += 8) chunks.push(items.slice(index, index + 8));
  await Promise.all(
    chunks.map(async (chunk) => {
      const fields = chunk.map((issue, n) => DELIVERY_FIELDS(`i${n}`, `ari:cloud:jira:${cloudId}:issue/${issue.id}`)).join("\n");
      try {
        const body = await query(actor, `query picolo_delivery { ${fields} }`);
        chunk.forEach((issue, n) => {
          for (const field of ["pr", "dep"]) hidden += (body.data?.[`i${n}${field}`]?.edges || []).filter((edge) => !edge?.node).length;
          byKey[issue.key] = {
            pullRequests: nodes(body.data?.[`i${n}pr`]).map((pr) => ({
              title: pr.title || "Pull request",
              status: pr.status || "UNKNOWN",
              url: pr.url || "",
              provider: pr.provider?.name || "",
            })),
            deployments: nodes(body.data?.[`i${n}dep`]).map((deployment) => ({
              name: deployment.displayName || "Deployment",
              state: deployment.state || "UNKNOWN",
              environment: deployment.environment?.displayName || deployment.environment?.type || "",
              environmentType: deployment.environment?.type || "",
              url: deployment.url || "",
              at: deployment.lastUpdatedAt || "",
            })),
            goals: nodes(body.data?.[`i${n}goal`]).map((goal) => ({ name: goal.name || goal.key || "Goal", url: goal.url || "" })),
          };
        });
        for (const error of body.errors || []) {
          if (error.extensions?.classification !== "NullValueInNonNullableField") errors.push(error.message);
        }
      } catch (error) {
        errors.push(error.message);
      }
    }),
  );
  if (hidden) {
    errors.unshift(
      `${hidden} linked pull request(s) or deployment(s) are hidden because Teamwork Graph could not confirm you can see them in their source tool, such as a private GitHub repository.`,
    );
  }
  return { available: true, byKey, errors: [...new Set(errors)].slice(0, 3), checked: items.length, hidden };
}

async function ping(actor) {
  const body = await query(actor, `query picolo_ping { echo(myString: "picolo") }`);
  return body.data?.echo === "picolo";
}

// ---------- writing to the graph ----------

async function connection() {
  return read(CONNECTION_KEY, null);
}

async function setConnection(value) {
  if (!value) {
    await remove(CONNECTION_KEY);
    await remove(STATUS_KEY);
    return;
  }
  await write(CONNECTION_KEY, value);
}

async function appLink(site, path = "") {
  try {
    const context = forgeApi.getAppContext();
    return `${site}/jira/apps/${context.appAri.appId}/${context.environmentAri.environmentId}${path}`;
  } catch (error) {
    return `${site}/jira/apps`;
  }
}

// Teamwork Graph only honours USER principals it can resolve, so each viewer is mapped to their Atlassian account first.
async function mapViewers(connectionId, ids) {
  const now = Date.now();
  for (let index = 0; index < ids.length; index += BATCH) {
    const directMappings = ids.slice(index, index + BATCH).map((accountId) => ({ externalId: accountId, accountId, updateSequenceNumber: now, updatedAt: now }));
    const response = await twg.mapUsers({ connectionId, directMappings });
    if (!response.success) throw new Error(response.error || "Teamwork Graph did not map the project's users.");
  }
}

// Objects are visible only to people who can browse the project in Jira.
async function projectAudience(projectKey, connectionId) {
  const cacheKey = `graph:audience:${projectKey}`;
  const cached = await read(cacheKey, null);
  if (cached && cached.connectionId === connectionId && Date.now() - cached.at < AUDIENCE_TTL_MS) return cached.ids;
  const ids = [];
  for (let startAt = 0; startAt < 2000; startAt += 1000) {
    const page = await jira.call(
      "app",
      route`/rest/api/3/user/permission/search?projectKey=${projectKey}&permissions=BROWSE_PROJECTS&maxResults=1000&startAt=${startAt}`,
    );
    const users = Array.isArray(page) ? page : [];
    for (const user of users) if (user.accountType === "atlassian" && user.active !== false) ids.push(user.accountId);
    if (users.length < 1000) break;
  }
  await mapViewers(connectionId, ids);
  await write(cacheKey, { ids, connectionId, at: Date.now() });
  return ids;
}

function documentObject({ id, title, text, url, createdAt, updatedAt, issueKeys, audience, labels }) {
  const at = updatedAt || new Date().toISOString();
  const object = {
    schemaVersion: "1.0",
    id,
    updateSequenceNumber: Date.now(),
    displayName: jira.plain(title, 250),
    description: jira.plain(text, 500),
    url,
    createdAt: createdAt || at,
    lastUpdatedAt: at,
    permissions: [{ accessControls: [{ principals: audience.map((accountId) => ({ type: "USER", id: accountId })) }] }],
    [DOCUMENT]: {
      type: { category: "DOCUMENT", mimeType: "text/plain", fileExtension: "txt" },
      content: { mimeType: "text/plain", text: jira.plain(text, 30000) },
      labels: labels || [],
    },
  };
  const keys = [...new Set((issueKeys || []).filter(Boolean))].slice(0, 50);
  if (keys.length) object.associations = { lastUpdatedAt: at, set: [{ associationType: "issueIdOrKeys", values: keys }] };
  return object;
}

async function recordStatus(patch) {
  const status = await read(STATUS_KEY, { accepted: 0, rejected: 0, removed: 0, errors: [] });
  const next = {
    ...status,
    ...patch,
    accepted: (status.accepted || 0) + (patch.accepted || 0),
    rejected: (status.rejected || 0) + (patch.rejected || 0),
    removed: (status.removed || 0) + (patch.removed || 0),
    errors: [...(patch.errors || []), ...(status.errors || [])].slice(0, 5),
    at: new Date().toISOString(),
  };
  await write(STATUS_KEY, next);
  return next;
}

async function pushObjects(connectionId, objects) {
  let accepted = 0;
  const errors = [];
  let rejected = 0;
  for (let index = 0; index < objects.length; index += BATCH) {
    const batch = objects.slice(index, index + BATCH);
    const response = await twg.setObjects({ connectionId, objects: batch });
    const refused = response.results?.rejected || [];
    accepted += response.results?.accepted?.length ?? (response.success ? batch.length - refused.length : 0);
    rejected += refused.length;
    if (!response.success) errors.push(response.error || "Teamwork Graph rejected the batch.");
    for (const item of refused.slice(0, 3)) {
      errors.push(`${JSON.stringify(item.key?.entityId || {})}: ${(item.errors || []).map((error) => error.message).join("; ")}`);
    }
    if (!response.success || refused.length) {
      console.error("graph setObjects problem", { connectionId, accepted, rejected: refused.length, error: response.error, sample: refused.slice(0, 3) });
    }
  }
  return { accepted, rejected, errors };
}

async function removeObjects(connectionId, ids) {
  if (!ids.length) return { removed: 0 };
  const response = await twg.deleteObjectsByExternalId({ connectionId, objectType: DOCUMENT, externalIds: ids });
  if (!response.success) throw new Error(response.error || "Teamwork Graph did not delete the objects.");
  return { removed: ids.length };
}

// ---------- Picolo knowledge as documents ----------

const TRIGGER_TEXT = {
  manual: "when someone runs it from Picolo",
  issue_created: "when a work item is created",
  status_changed: "when a work item changes status",
  issue_commented: "when someone comments on a work item",
  issue_assigned: "when a work item is assigned",
};

function playbookText(recipe, sourceKeys) {
  const trigger = recipe.trigger || {};
  let when = TRIGGER_TEXT[trigger.event] || TRIGGER_TEXT.manual;
  if (trigger.event === "status_changed" && trigger.toStatus) when = `when a work item moves to ${trigger.toStatus}`;
  if (trigger.event === "issue_commented" && trigger.commentBy === "reporter") when = "when the reporter comments on a work item";
  if (trigger.issueTypes?.length) when += ` (${trigger.issueTypes.join(", ")})`;
  const stats = recipe.stats || {};
  const hours = Math.round(((stats.timeSavedMs || 0) / 3600000) * 10) / 10;
  const lines = [
    `Picolo playbook for ${recipe.projectKey}: ${recipe.name}`,
    recipe.status === "published"
      ? "Status: published. Picolo runs this on its own when the trigger matches, as the person who published it."
      : `Status: ${recipe.status}. Picolo does not run it until it is published.`,
    recipe.description ? `What it does: ${recipe.description}` : "",
    `Runs ${when}.`,
    recipe.condition?.question ? `Only when: ${recipe.condition.question}` : "",
    "Steps:",
    ...(recipe.steps || []).map(
      (step, index) =>
        `${index + 1}. ${step.action}. ${step.approval ? "A person approves this step before it runs." : "Runs without asking a person."}${step.why ? ` Learned from: ${step.why}` : ""}`,
    ),
    sourceKeys.length ? `Learned from a recording of real work on ${sourceKeys.join(", ")}.` : "",
    `Results: ${stats.runs || 0} runs, ${stats.completed || 0} completed, ${stats.writes || 0} changes made, about ${hours} hours saved.`,
  ];
  return lines.filter(Boolean).join("\n");
}

async function playbookObject(recipe, site, audience) {
  const steps = recipe.sessionId ? await listItems("capstep", recipe.sessionId, { max: 200 }) : [];
  const sourceKeys = [...new Set(steps.map((step) => step.issueKey).filter(Boolean))].slice(0, 10);
  return documentObject({
    id: `picolo-playbook-${recipe.id}`,
    title: `${recipe.projectKey} playbook: ${recipe.name}`,
    text: playbookText(recipe, sourceKeys),
    url: await appLink(site, "/automate"),
    createdAt: recipe.createdAt,
    updatedAt: recipe.updatedAt || recipe.publishedAt,
    issueKeys: sourceKeys,
    audience,
    labels: ["picolo", "playbook", recipe.status],
  });
}

function testPlanText(issueKey, summary, tests) {
  const count = (status) => tests.filter((test) => test.lastStatus === status).length;
  return [
    `Picolo test plan for ${issueKey}${summary ? `: ${summary}` : ""}`,
    `${tests.length} tests. ${count("passed")} passed, ${count("failed")} failed, ${count("blocked")} blocked, ${count("not run")} not run.`,
    ...tests.map((test) =>
      [
        `[${test.lastStatus}] ${test.title} (${test.kind}, ${test.priority} priority)`,
        test.preconditions ? `  Preconditions: ${test.preconditions}` : "",
        `  Steps: ${test.steps.join(" / ")}`,
        `  Expected: ${test.expected}`,
        test.lastDefectKey ? `  Defect: ${test.lastDefectKey}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  ].join("\n");
}

async function testPlanObject(projectKey, issueKey, tests, site, audience) {
  let summary = "";
  try {
    summary = (await jira.searchIssues("app", `key = ${issueKey}`, { fields: ["summary"], max: 1 }))[0]?.summary || "";
  } catch (error) {
    summary = "";
  }
  const passed = tests.filter((test) => test.lastStatus === "passed").length;
  const failed = tests.filter((test) => test.lastStatus === "failed").length;
  const defects = tests.map((test) => test.lastDefectKey).filter(Boolean);
  return documentObject({
    id: `picolo-tests-${issueKey}`,
    title: `${issueKey} test plan: ${tests.length} tests, ${passed} passed, ${failed} failed`,
    text: testPlanText(issueKey, summary, tests),
    url: `${site}/browse/${issueKey}`,
    createdAt: tests.map((test) => test.createdAt).sort()[0],
    updatedAt: tests.map((test) => test.updatedAt || test.lastRunAt).filter(Boolean).sort().pop(),
    issueKeys: [issueKey, ...defects],
    audience,
    labels: ["picolo", "test-plan", failed ? "failing" : "passing"],
  });
}

function decisionText(decision) {
  const list = (label, items) => (items?.length ? `${label}: ${items.map((item) => `${item.key} ${item.summary}`).join("; ")}` : "");
  const delivery = decision.delivery || {};
  const counts = decision.counts;
  return [
    `Picolo release decision for ${decision.projectKey}, ${decision.version ? `fix version ${decision.version}` : decision.scope || "current work"}: ${decision.verdict}`,
    decision.summary,
    counts ? `In scope: ${counts.inScope} work items, ${counts.covered} of ${counts.requirements} requirements have tests.` : "",
    list("Blocking bugs", decision.lists?.blockingBugs),
    list("Failing tests", decision.lists?.failing),
    list("No tests", decision.lists?.untested),
    delivery.pullRequests ? `Pull requests: ${delivery.pullRequests.open} open, ${delivery.pullRequests.merged} merged.` : "",
    delivery.deployments ? `Deployments: ${delivery.deployments.successful} successful, ${delivery.deployments.failed} failed or rolled back.` : "",
    decision.goals?.length ? `Moves goals: ${decision.goals.map((goal) => goal.name).join(", ")}.` : "",
    `Decided ${decision.at}.`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function decisionObject(decision, site, audience) {
  const scope = decision.version ? decision.version.replace(/[^a-zA-Z0-9._-]/g, "-") : "current";
  return documentObject({
    id: `picolo-release-${decision.projectKey}-${scope}`,
    title: `${decision.projectKey} ${decision.version || decision.scope}: ${decision.verdict}`,
    text: decisionText(decision),
    url: await appLink(site, "/"),
    createdAt: decision.at,
    updatedAt: decision.at,
    issueKeys: decision.issueKeys || [],
    audience,
    labels: ["picolo", "release-decision", String(decision.verdict || "unknown").toLowerCase().replace(/\s+/g, "-")],
  });
}

// ---------- sync ----------

async function syncProject(projectKey, { only } = {}) {
  const current = await connection();
  if (!current?.connectionId) return { skipped: "not connected" };
  const key = jira.asProjectKey(projectKey);
  const audience = await projectAudience(key, current.connectionId);
  if (!audience.length) {
    await recordStatus({ errors: [`${key}: no one can browse this project, so nothing was shared.`] });
    return { skipped: "no audience" };
  }
  const site = await jira.siteUrl("app");
  const objects = [];
  const stale = [];

  if (!only || only.kind === "playbook") {
    // Drafts are not how the team works yet, so only published and paused playbooks are shared.
    const recipes = only?.recipeId
      ? [await getItem("recipe", key, only.recipeId)].filter(Boolean)
      : await listItems("recipe", key, { max: 100 });
    for (const recipe of recipes) {
      if (recipe.status === "draft") stale.push(`picolo-playbook-${recipe.id}`);
      else objects.push(await playbookObject(recipe, site, audience));
    }
    if (only?.recipeId && !recipes.length) stale.push(`picolo-playbook-${only.recipeId}`);
  }

  if (!only || only.kind === "tests") {
    const tests = await listItems("test", key, { max: 3000 });
    const byIssue = {};
    for (const test of tests) if (test.issueKey) (byIssue[test.issueKey] = byIssue[test.issueKey] || []).push(test);
    const issueKeys = only?.issueKey ? [jira.asIssueKey(only.issueKey)] : Object.keys(byIssue);
    for (const issueKey of issueKeys) {
      if (byIssue[issueKey]?.length) objects.push(await testPlanObject(key, issueKey, byIssue[issueKey], site, audience));
      else stale.push(`picolo-tests-${issueKey}`);
    }
  }

  if (!only || only.kind === "decision") {
    const decision = await read(`decision:${key}`, null);
    if (decision?.verdict) objects.push(await decisionObject(decision, site, audience));
  }

  const pushed = objects.length ? await pushObjects(current.connectionId, objects) : { accepted: 0, rejected: 0, errors: [] };
  let removed = 0;
  if (stale.length) {
    try {
      removed = (await removeObjects(current.connectionId, stale)).removed;
    } catch (error) {
      // Deleting an object the graph never had is not worth surfacing to admins.
      console.warn("graph delete skipped", stale.length, error.message);
    }
  }
  await recordStatus({
    accepted: pushed.accepted,
    rejected: pushed.rejected,
    removed,
    errors: pushed.errors.map((error) => `${key}: ${error}`),
    ...(pushed.accepted ? { lastObjectId: objects[objects.length - 1].id } : {}),
  });
  return { projectKey: key, sent: objects.length, ...pushed, removed };
}

async function projectsWithPicoloData() {
  const projects = await jira.listProjects("app");
  const keys = [];
  for (const project of projects) {
    const [recipes, tests, decision] = await Promise.all([
      listItems("recipe", project.key, { max: 1 }),
      listItems("test", project.key, { max: 1 }),
      read(`decision:${project.key}`, null),
    ]);
    if (recipes.length || tests.length || decision) keys.push(project.key);
  }
  return keys;
}

async function syncAll() {
  const current = await connection();
  if (!current?.connectionId) return { skipped: "not connected" };
  await write(STATUS_KEY, { accepted: 0, rejected: 0, removed: 0, errors: [], startedAt: new Date().toISOString() });
  const results = [];
  for (const projectKey of await projectsWithPicoloData()) {
    try {
      results.push(await syncProject(projectKey));
    } catch (error) {
      console.error("graph sync failed", projectKey, error.message);
      await recordStatus({ errors: [`${projectKey}: ${error.message}`] });
    }
  }
  await recordStatus({ lastFullSyncAt: new Date().toISOString(), projects: results.length });
  console.log("graph sync done", results.map(({ projectKey, sent, accepted, rejected, removed }) => ({ projectKey, sent, accepted, rejected, removed })));
  return { projects: results.length, results };
}

// Small, frequent changes go on the queue so a resolver never waits on the graph.
async function queueSync(kind, projectKey, detail, accountId) {
  try {
    if (!(await connection())?.connectionId) return;
    const { startJob } = require("./jobs");
    await startJob("graphSync", { kind, projectKey, ...detail }, accountId || "", { concurrencyKey: `graphSync:${projectKey}` });
  } catch (error) {
    console.warn("graph sync not queued", error.message);
  }
}

async function runQueuedSync(input) {
  if (input.kind === "all") return syncAll();
  return syncProject(input.projectKey, { only: input });
}

// ---------- connection lifecycle and scheduled refresh ----------

async function onConnectionChange(request) {
  const body = request?.body || request || {};
  const connectionId = body.connectionId || "";
  if (body.action === "DELETED") {
    await setConnection(null);
    return { success: true };
  }
  if (!connectionId) return { success: false, message: "Teamwork Graph did not send a connection id." };
  const existing = await connection();
  const rootTaskId = existing?.connectionId === connectionId && existing.rootTaskId ? existing.rootTaskId : crypto.randomUUID();
  await setConnection({ connectionId, name: body.name || "Picolo", rootTaskId, connectedAt: new Date().toISOString() });
  await write(`graph:task:${rootTaskId}`, { connectionId, taskType: types.FORGE_TASK_TYPES.ENTITY_INGESTION_FULL, createdAt: new Date().toISOString() });
  const scheduled = await twg.scheduleOrUpdateTask({
    connectionId,
    task: { taskId: rootTaskId, taskType: types.FORGE_TASK_TYPES.ENTITY_INGESTION_FULL },
    scheduleInterval: { value: 1, timeUnit: "days" },
  });
  if (scheduled?.error) console.error("graph refresh not scheduled", scheduled.error);
  const { startJob } = require("./jobs");
  await startJob("graphSync", { kind: "all" }, "", { concurrencyKey: "graphSync:all" });
  return { success: true };
}

async function runTask(request) {
  const { taskId, scanId, taskExecutionId, connectionId } = request || {};
  const report = (status, failureReason) =>
    twg.updateTaskStatus({ scanId, taskExecutionId, connectionId, status, ...(failureReason ? { failureReason } : {}), task: { taskId } });
  const info = taskId ? await read(`graph:task:${taskId}`, null) : null;
  if (!info) {
    await report("failure", "ENTITY_NOT_FOUND");
    return { success: false, message: "Task not found." };
  }
  if (info.lastScanId === scanId) {
    await report("success");
    return { success: true, message: "Already ran for this scan." };
  }
  try {
    const result = await syncAll();
    await write(`graph:task:${taskId}`, { ...info, lastScanId: scanId, lastRunAt: new Date().toISOString() });
    await report("success");
    return { success: true, message: `Synced ${result.projects || 0} projects.` };
  } catch (error) {
    console.error("graph task failed", error.message);
    await report("failure", "RETRYABLE_ERROR");
    return { success: false, message: error.message };
  }
}

async function status() {
  const [current, last] = await Promise.all([connection(), read(STATUS_KEY, null)]);
  let index = null;
  if (current?.connectionId && last?.lastObjectId) {
    try {
      index = await twg.getObjectIndexStatusByExternalId({ objectType: DOCUMENT, externalId: last.lastObjectId, connectionId: current.connectionId });
    } catch (error) {
      index = { success: false, error: error.message };
    }
  }
  return { connected: Boolean(current?.connectionId), connectedAt: current?.connectedAt || "", ...(last || {}), index };
}

module.exports = {
  rememberCloudId,
  deliveryContext,
  ping,
  onConnectionChange,
  runTask,
  runQueuedSync,
  queueSync,
  syncAll,
  status,
  playbookText,
  decisionText,
};
