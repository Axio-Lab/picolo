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
