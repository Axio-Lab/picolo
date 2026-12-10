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

