const forgeApi = require("@forge/api");
const api = forgeApi.default || forgeApi;
const route = forgeApi.route;

const ISSUE_FIELDS = [
  "summary",
  "status",
  "priority",
  "issuetype",
  "assignee",
  "reporter",
  "labels",
  "created",
  "updated",
  "resolutiondate",
  "project",
];

class JiraError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// actor: undefined = the user in the current UI session, "app" = the app user,
// an accountId = offline impersonation of that user (triggers and queued jobs).
function client(actor) {
  if (actor === "app") return api.asApp();
  if (actor) return api.asUser(actor);
  return api.asUser();
}

async function call(actor, path, options = {}) {
  const init = { ...options, headers: { Accept: "application/json", ...(options.headers || {}) } };
  if (options.body !== undefined && typeof options.body !== "string") {
    init.body = JSON.stringify(options.body);
    init.headers["Content-Type"] = "application/json";
  }
  const response = await client(actor).requestJira(path, init);
  const text = await response.text();
  let body = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch (error) {
      body = { message: text.slice(0, 300) };
    }
  }
  if (!response.ok) {
    const fieldErrors = body.errors ? Object.values(body.errors).join(" ") : "";
    const message =
      [body.errorMessages?.join(" "), fieldErrors, body.errorMessage, body.message].filter(Boolean).join(" ") ||
      `Jira returned ${response.status}`;
    throw new JiraError(message, response.status);
  }
  return body;
}

function plain(value, limit = 4000) {
  return String(value || "").slice(0, limit);
}

function adf(textValue) {
  const paragraphs = plain(textValue, 30000)
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  const content = (paragraphs.length ? paragraphs : [" "]).map((block) => {
    const lines = block.split("\n");
    const inline = [];
    lines.forEach((line, index) => {
      if (index > 0) inline.push({ type: "hardBreak" });
      inline.push({ type: "text", text: line || " " });
    });
    return { type: "paragraph", content: inline };
  });
  return { type: "doc", version: 1, content };
}

function flatten(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "hardBreak") return "\n";
  const parts = [];
  if (node.text) parts.push(node.text);
  if (node.type === "mention" && node.attrs?.text) parts.push(node.attrs.text);
  for (const child of node.content || []) parts.push(flatten(child));
  const joiner = ["doc", "bulletList", "orderedList"].includes(node.type) ? "\n" : "";
  const out = parts.join(joiner);
  return ["paragraph", "heading", "listItem", "codeBlock"].includes(node.type) ? `${out}\n` : out;
}

function asProjectKey(value) {
  const key = String(value || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+$/.test(key)) throw new Error("Select a project first.");
  return key;
}

function asIssueKey(value) {
  const key = String(value || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new Error("Enter a work item key such as PROJ-12.");
  return key;
}

function jqlString(value) {
  return `"${String(value || "").replace(/["\\]/g, " ").trim()}"`;
}

function summarizeIssue(issue) {
  const fields = issue.fields || {};
  return {
    id: issue.id,
    key: issue.key,
    summary: fields.summary || "",
    status: fields.status?.name || "",
    statusCategory: fields.status?.statusCategory?.key || "",
    priority: fields.priority?.name || "",
    type: fields.issuetype?.name || "",
    assignee: fields.assignee ? { accountId: fields.assignee.accountId, name: fields.assignee.displayName } : null,
    reporter: fields.reporter ? { accountId: fields.reporter.accountId, name: fields.reporter.displayName } : null,
    labels: fields.labels || [],
    created: fields.created || "",
    updated: fields.updated || "",
    resolved: fields.resolutiondate || "",
    projectKey: fields.project?.key || String(issue.key || "").split("-")[0],
  };
}

async function listProjects(actor) {
  const projects = [];
  let startAt = 0;
  for (let page = 0; page < 10; page += 1) {
    const body = await call(actor, route`/rest/api/3/project/search?maxResults=50&startAt=${startAt}&orderBy=name`);
    for (const project of body.values || []) {
      projects.push({ key: project.key, name: project.name, projectTypeKey: project.projectTypeKey || "software" });
    }
    if (body.isLast || !(body.values || []).length) break;
    startAt += (body.values || []).length;
  }
  return projects;
}

async function currentUser(actor) {
  const body = await call(actor, route`/rest/api/3/myself`);
  return { accountId: body.accountId, displayName: body.displayName || "Atlassian user" };
}

async function searchIssues(actor, jql, { fields = ISSUE_FIELDS, max = 50 } = {}) {
  const issues = [];
  let nextPageToken;
  while (issues.length < max) {
    const body = await call(actor, route`/rest/api/3/search/jql`, {
      method: "POST",
      body: { jql, maxResults: Math.min(100, max - issues.length), fields, nextPageToken },
    });
    for (const issue of body.issues || []) issues.push(summarizeIssue(issue));
    nextPageToken = body.nextPageToken;
    if (!nextPageToken || !(body.issues || []).length) break;
  }
  return issues;
}

async function countIssues(actor, jql) {
  try {
    const body = await call(actor, route`/rest/api/3/search/approximate-count`, { method: "POST", body: { jql } });
    return Number(body.count || 0);
  } catch (error) {
    if (error.status !== 404) throw error;
    return (await searchIssues(actor, jql, { fields: ["summary"], max: 1000 })).length;
  }
}

async function getIssue(actor, issueKey, { comments = 5 } = {}) {
  const key = asIssueKey(issueKey);
  const body = await call(
    actor,
    route`/rest/api/3/issue/${key}?fields=${[...ISSUE_FIELDS, "description", "issuelinks", "comment", "fixVersions", "components"].join(",")}`,
  );
  const fields = body.fields || {};
  const base = summarizeIssue(body);
  const allComments = fields.comment?.comments || [];
  return {
    ...base,
    description: flatten(fields.description).trim(),
    fixVersions: (fields.fixVersions || []).map((version) => version.name),
    components: (fields.components || []).map((component) => component.name),
    links: (fields.issuelinks || []).map((link) => {
      const other = link.outwardIssue || link.inwardIssue;
      return {
        type: link.outwardIssue ? link.type?.outward : link.type?.inward,
        key: other?.key,
        summary: other?.fields?.summary || "",
        status: other?.fields?.status?.name || "",
      };
    }),
    comments: allComments.slice(-comments).map((comment) => ({
      id: comment.id,
      author: comment.author?.displayName || "",
      authorId: comment.author?.accountId || "",
      created: comment.created,
      body: flatten(comment.body).trim(),
    })),
  };
}

async function createIssue(actor, { projectKey, issueType, summary, description, priority, labels }) {
  const fields = {
    project: { key: asProjectKey(projectKey) },
    summary: plain(summary, 255),
    issuetype: { name: issueType || "Task" },
    description: adf(description || ""),
  };
  if (priority) fields.priority = { name: priority };
  if (labels?.length) fields.labels = labels.map((label) => String(label).replace(/\s+/g, "-"));
  const body = await call(actor, route`/rest/api/3/issue`, { method: "POST", body: { fields } });
  return { key: body.key, id: body.id };
}

async function updateIssue(actor, issueKey, { summary, description, priority, labelsToAdd }) {
  const key = asIssueKey(issueKey);
  const fields = {};
  const update = {};
  if (summary) fields.summary = plain(summary, 255);
  if (description !== undefined) fields.description = adf(description);
  if (priority) fields.priority = { name: priority };
  if (labelsToAdd?.length) {
    update.labels = labelsToAdd.map((label) => ({ add: String(label).replace(/\s+/g, "-") }));
  }
  await call(actor, route`/rest/api/3/issue/${key}`, { method: "PUT", body: { fields, update } });
  return { key };
}

async function addComment(actor, issueKey, text) {
  const key = asIssueKey(issueKey);
  const body = await call(actor, route`/rest/api/3/issue/${key}/comment`, {
    method: "POST",
    body: { body: adf(text) },
  });
  return { key, commentId: body.id };
}

async function getComment(actor, issueKey, commentId) {
  const key = asIssueKey(issueKey);
  const body = await call(actor, route`/rest/api/3/issue/${key}/comment/${commentId}?expand=properties`);
  const internal = (body.properties || []).some(
    (property) => property.key === "sd.public.comment" && property.value?.internal === true,
  );
  return { id: body.id, body: flatten(body.body).trim(), internal, authorId: body.author?.accountId || "" };
}

async function listTransitions(actor, issueKey) {
  const key = asIssueKey(issueKey);
  const body = await call(actor, route`/rest/api/3/issue/${key}/transitions`);
  return (body.transitions || []).map((transition) => ({
    id: transition.id,
    name: transition.name,
    to: transition.to?.name || "",
  }));
}

async function transitionIssue(actor, issueKey, target, comment) {
  const key = asIssueKey(issueKey);
  const wanted = String(target || "").trim().toLowerCase();
  const transitions = await listTransitions(actor, key);
  const match =
    transitions.find((transition) => transition.to.toLowerCase() === wanted) ||
    transitions.find((transition) => transition.name.toLowerCase() === wanted) ||
    transitions.find((transition) => transition.id === target);
  if (!match) {
    const options = transitions.map((transition) => transition.to).join(", ") || "none";
    throw new Error(`${key} cannot move to "${target}" from its current status. Available: ${options}.`);
  }
  const body = { transition: { id: match.id } };
  if (comment) body.update = { comment: [{ add: { body: adf(comment) } }] };
  await call(actor, route`/rest/api/3/issue/${key}/transitions`, { method: "POST", body });
  return { key, status: match.to };
}

async function assignIssue(actor, issueKey, accountId) {
  const key = asIssueKey(issueKey);
  await call(actor, route`/rest/api/3/issue/${key}/assignee`, {
    method: "PUT",
    body: { accountId: accountId || null },
  });
  return { key, accountId: accountId || null };
}

async function linkTypes(actor) {
  const body = await call(actor, route`/rest/api/3/issueLinkType`);
  return body.issueLinkTypes || [];
}

async function linkIssues(actor, { fromKey, toKey, linkType }) {
  const from = asIssueKey(fromKey);
  const to = asIssueKey(toKey);
  const types = await linkTypes(actor);
  const wanted = String(linkType || "Relates").toLowerCase();
  const type =
    types.find((item) => item.name.toLowerCase() === wanted) ||
    types.find((item) => item.outward.toLowerCase() === wanted || item.inward.toLowerCase() === wanted) ||
    types.find((item) => item.name.toLowerCase() === "relates") ||
    types[0];
  if (!type) throw new Error("This site has no issue link types.");
  await call(actor, route`/rest/api/3/issueLink`, {
    method: "POST",
    body: { type: { name: type.name }, outwardIssue: { key: to }, inwardIssue: { key: from } },
  });
  return { from, to, type: type.name };
}

async function projectVersions(actor, projectKey) {
  const key = asProjectKey(projectKey);
  const body = await call(actor, route`/rest/api/3/project/${key}/versions`);
  return (Array.isArray(body) ? body : []).map((version) => ({
    id: version.id,
    name: version.name,
    released: Boolean(version.released),
    releaseDate: version.releaseDate || "",
  }));
}

async function priorities(actor) {
  const body = await call(actor, route`/rest/api/3/priority`);
  return (Array.isArray(body) ? body : []).map((priority) => priority.name);
}

async function remoteLinks(actor, issueKey) {
  const key = asIssueKey(issueKey);
  const body = await call(actor, route`/rest/api/3/issue/${key}/remotelink`);
  return (Array.isArray(body) ? body : []).map((link) => ({
    title: link.object?.title || link.object?.url || "Link",
    url: link.object?.url || "",
  }));
}

async function searchUsers(actor, query) {
  const body = await call(actor, route`/rest/api/3/user/search?query=${String(query || "")}&maxResults=20`);
  return (Array.isArray(body) ? body : [])
    .filter((user) => user.accountType === "atlassian")
    .map((user) => ({ accountId: user.accountId, displayName: user.displayName }));
}

async function usersByIds(actor, accountIds) {
  const ids = [...new Set(accountIds.filter(Boolean))].slice(0, 90);
  if (!ids.length) return [];
  const params = new URLSearchParams({ maxResults: "100" });
  for (const id of ids) params.append("accountId", id);
  const body = await call(actor, route`/rest/api/3/user/bulk?${params}`);
  return (body.values || []).map((user) => ({ accountId: user.accountId, displayName: user.displayName }));
}

async function hasPermission(actor, permission, projectKey) {
  const body = projectKey
    ? await call(actor, route`/rest/api/3/mypermissions?projectKey=${asProjectKey(projectKey)}&permissions=${permission}`)
    : await call(actor, route`/rest/api/3/mypermissions?permissions=${permission}`);
  return Boolean(body.permissions?.[permission]?.havePermission);
}

async function serviceDesks(actor) {
  const desks = [];
  let start = 0;
  for (let page = 0; page < 10; page += 1) {
    const body = await call(actor, route`/rest/servicedeskapi/servicedesk?start=${start}&limit=50`);
    for (const desk of body.values || []) {
      desks.push({ id: desk.id, projectKey: desk.projectKey, projectName: desk.projectName });
    }
    if (body.isLastPage || !(body.values || []).length) break;
    start += (body.values || []).length;
  }
  return desks;
}

async function isServiceProject(actor, issueKey) {
  const key = asIssueKey(issueKey);
  try {
    await call(actor, route`/rest/servicedeskapi/request/${key}`);
    return true;
  } catch (error) {
    if (error.status === 404 || error.status === 400) return false;
    throw error;
  }
}

async function requestComment(actor, issueKey, text, isPublic) {
  const key = asIssueKey(issueKey);
  const body = await call(actor, route`/rest/servicedeskapi/request/${key}/comment`, {
    method: "POST",
    body: { body: plain(text, 30000), public: Boolean(isPublic) },
  });
  return { key, commentId: body.id, public: Boolean(isPublic) };
}

async function devPullRequests(actor, issueKey) {
  const issue = await call(actor, route`/rest/api/3/issue/${asIssueKey(issueKey)}?fields=summary`);
  try {
    const body = await call(
      actor,
      route`/rest/dev-status/1.0/issue/detail?issueId=${issue.id}&applicationType=bitbucket&dataType=pullrequest`,
    );
    return (body.detail || []).flatMap((detail) =>
      (detail.pullRequests || []).map((pull) => ({
        title: pull.name || "Pull request",
        url: pull.url || "",
        status: pull.status || "",
        author: pull.author?.name || "",
      })),
    );
  } catch (error) {
    return [];
  }
}

async function siteUrl(actor) {
  const body = await call(actor, route`/rest/api/3/serverInfo`);
  return body.baseUrl || "";
}

module.exports = {
  JiraError,
  call,
  adf,
  flatten,
  plain,
  jqlString,
  asProjectKey,
  asIssueKey,
  listProjects,
  currentUser,
  searchIssues,
  countIssues,
  getIssue,
  createIssue,
  updateIssue,
  addComment,
  getComment,
  listTransitions,
  transitionIssue,
  assignIssue,
  linkIssues,
  projectVersions,
  priorities,
  remoteLinks,
  searchUsers,
  usersByIds,
  hasPermission,
  serviceDesks,
  isServiceProject,
  requestComment,
  devPullRequests,
  siteUrl,
};
