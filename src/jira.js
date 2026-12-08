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
