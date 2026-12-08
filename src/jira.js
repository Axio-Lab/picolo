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
