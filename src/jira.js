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
