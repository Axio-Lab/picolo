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
