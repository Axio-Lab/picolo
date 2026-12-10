const jira = require("./jira");
const llm = require("./llm");
const quality = require("./quality");

function list(value) {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function issueBrief(actor, issueKey, comments = 10) {
  const issue = await jira.getIssue(actor, issueKey, { comments });
  return {
    key: issue.key,
    type: issue.type,
    status: issue.status,
    priority: issue.priority,
    summary: issue.summary,
    description: issue.description.slice(0, 8000),
    reporter: issue.reporter?.name || "",
    assignee: issue.assignee?.name || "unassigned",
    labels: issue.labels,
    links: issue.links,
    comments: issue.comments.map((comment) => `${comment.author} (${comment.created}): ${comment.body.slice(0, 1500)}`),
  };
}

// Linked delivery work for one item, or null when Teamwork Graph has nothing or cannot be reached.
async function deliveryOf(actor, issueKey) {
  try {
    const [issue] = await jira.searchIssues(actor, `key = ${jira.asIssueKey(issueKey)}`, { fields: ["summary"], max: 1 });
    if (!issue) return null;
    const context = await require("./graph").deliveryContext(actor, [issue]);
    const linked = context.byKey[issue.key];
    if (!linked || (!linked.pullRequests.length && !linked.deployments.length && !linked.goals.length)) return null;
    return linked;
  } catch (error) {
    console.warn("teamwork graph lookup skipped", error.message);
    return null;
  }
}

function keywords(text) {
  const stop = new Set(["the", "and", "for", "with", "when", "from", "that", "this", "into", "does", "not", "are", "was", "can", "cannot", "after", "user", "users"]);
  return [...new Set(String(text || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [])]
    .filter((word) => !stop.has(word))
    .slice(0, 6);
}

const ACTIONS = {
  getIssue: {
    kind: "read",
    description: "Read a work item: fields, description, links, and recent comments.",
    inputs: { issueKey: "Work item key" },
    run: (input, ctx) => issueBrief(ctx.actor, input.issueKey),
  },
  searchIssues: {
    kind: "read",
    description: "Search work items with JQL. Returns key, summary, status, priority, type, assignee.",
    inputs: { jql: "JQL query", max: "Maximum results, up to 50" },
    run: (input, ctx) => jira.searchIssues(ctx.actor, String(input.jql || ""), { max: Math.min(Number(input.max) || 20, 50) }),
  },
  findSimilarIssues: {
    kind: "read",
    description: "Find work items in the same project whose text resembles this one. Use for duplicate checks.",
    inputs: { issueKey: "Work item key" },
    run: async (input, ctx) => {
      const issue = await jira.getIssue(ctx.actor, input.issueKey, { comments: 0 });
      const words = keywords(issue.summary);
      if (!words.length) return [];
      const text = words.map((word) => `text ~ ${jira.jqlString(word)}`).join(" OR ");
      const found = await jira.searchIssues(
        ctx.actor,
        `project = ${issue.projectKey} AND key != ${issue.key} AND (${text}) ORDER BY created DESC`,
        { max: 20 },
      );
      return found.map((item) => ({ key: item.key, summary: item.summary, status: item.status, type: item.type, created: item.created }));
    },
  },
  getReleaseReadiness: {
    kind: "read",
    description: "Score a project or fix version as Ready, At risk, or Not ready from tests, results, and bugs.",
    inputs: { projectKey: "Project key", version: "Optional fix version name" },
    run: (input, ctx) => quality.getReleaseReadiness(input, ctx),
  },
  getTraceability: {
    kind: "read",
    description: "List requirements with their tests, results, and open defects.",
    inputs: { projectKey: "Project key", issueKey: "Optional work item key" },
    run: (input, ctx) => quality.getTraceability(input, ctx),
  },
  getQualityTrends: {
    kind: "read",
    description: "Pass rate, failures, flaky tests, and defects raised over the last 30 days.",
    inputs: { projectKey: "Project key" },
    run: (input) => quality.qualityTrends(input),
  },
  getProjectHealth: {
    kind: "read",
    description: "Flow, bug, sprint, and service metrics for a project.",
    inputs: { projectKey: "Project key" },
    run: (input, ctx) => require("./insights").projectMetrics(input, ctx),
  },
  getPullRequests: {
    kind: "read",
    description: "Pull requests linked to a work item, from Teamwork Graph with Jira development information as a fallback.",
    inputs: { issueKey: "Work item key" },
    run: async (input, ctx) => {
      const context = await deliveryOf(ctx.actor, input.issueKey);
      if (context?.pullRequests.length) return context.pullRequests;
      return jira.devPullRequests(ctx.actor, input.issueKey);
    },
  },
  getDeliveryContext: {
    kind: "read",
    description: "Pull requests, deployments, and goals linked to a work item in Teamwork Graph.",
    inputs: { issueKey: "Work item key" },
    run: async (input, ctx) => {
      const context = await deliveryOf(ctx.actor, input.issueKey);
      if (!context) return { issueKey: jira.asIssueKey(input.issueKey), note: "Teamwork Graph had nothing linked to this work item." };
      return { issueKey: jira.asIssueKey(input.issueKey), ...context };
    },
  },
  getLinkedLoom: {
    kind: "read",
    description: "Loom walkthroughs linked on a work item.",
    inputs: { issueKey: "Work item key" },
    run: async (input, ctx) => (await jira.remoteLinks(ctx.actor, input.issueKey)).filter((link) => /loom\.com/i.test(link.url)),
  },

  classifyRequest: {
    kind: "ai",
    description: "Classify a work item or service request into a category and suggest a priority.",
    inputs: { issueKey: "Work item key", categories: "Comma-separated categories to choose from" },
    run: async (input, ctx) => {
      const categories = list(input.categories);
      const brief = await issueBrief(ctx.actor, input.issueKey, 3);
      return llm.generate({
        tier: "fast",
        timeoutMs: ctx.aiBudgetMs || 40000,
        system: "You triage incoming work for a team. Pick the single best category and a priority the evidence supports.",
        prompt: [
          categories.length ? `Choose a category from: ${categories.join(", ")}.` : "Name the category in two or three words.",
          llm.data("work item", brief),
        ].join("\n\n"),
        schema: {
          type: "object",
          properties: {
            category: categories.length ? { type: "string", enum: categories } : { type: "string" },
            priority: { type: "string", enum: ["Highest", "High", "Medium", "Low", "Lowest"] },
            confidence: { type: "number" },
            reason: { type: "string" },
          },
          required: ["category", "priority", "confidence", "reason"],
        },
      });
    },
  },
  decide: {
    kind: "ai",
    description: "Answer a yes or no question about a work item, with the reason. Use as a condition.",
    inputs: { issueKey: "Work item key", question: "Yes or no question" },
    run: async (input, ctx) =>
      llm.generate({
        tier: "fast",
        timeoutMs: ctx.aiBudgetMs || 40000,
        system: "Answer the question about the work item with yes or no. Say no when the data does not clearly support yes.",
        prompt: [`Question: ${jira.plain(input.question, 500)}`, llm.data("work item", await issueBrief(ctx.actor, input.issueKey, 5))].join("\n\n"),
        schema: {
          type: "object",
          properties: { answer: { type: "boolean" }, reason: { type: "string" } },
          required: ["answer", "reason"],
        },
      }),
  },
  draftReply: {
    kind: "ai",
    description: "Draft the next reply on a work item or service request, in the team's voice.",
    inputs: { issueKey: "Work item key", guidance: "What the reply should do", example: "An earlier reply to imitate" },
    run: async (input, ctx) => {
      const brief = await issueBrief(ctx.actor, input.issueKey, 10);
      return llm.generate({
        tier: "fast",
        timeoutMs: ctx.aiBudgetMs || 40000,
        system:
          "You write the next reply on a ticket for a support or delivery team. Be specific to this ticket, polite, and short. " +
          "Never promise dates, refunds, or fixes the data does not confirm. Do not sign with a name.",
        prompt: [
          input.guidance ? `Goal of the reply: ${jira.plain(input.guidance, 1000)}` : "Write the most useful next reply.",
          input.example ? llm.data("example of a reply this team wrote", jira.plain(input.example, 3000)) : "",
          llm.data("ticket", brief),
        ]
          .filter(Boolean)
          .join("\n\n"),
        schema: {
          type: "object",
          properties: {
            body: { type: "string" },
            resolvesRequest: { type: "boolean", description: "True when this reply fully answers the request." },
          },
          required: ["body", "resolvesRequest"],
        },
      });
    },
  },
  auditBug: {
    kind: "ai",
    description: "Audit a bug report: missing information, reproducibility, priority, and likely duplicates.",
    inputs: { issueKey: "Bug key" },
    run: async (input, ctx) => {
      const brief = await issueBrief(ctx.actor, input.issueKey, 5);
      const similar = await ACTIONS.findSimilarIssues.run({ issueKey: input.issueKey }, ctx);
      const result = await llm.generate({
        tier: "fast",
        timeoutMs: ctx.aiBudgetMs || 40000,
        system:
          "You audit bug reports for an engineering team. A complete report has steps to reproduce, expected result, actual result, " +
          "environment or version, and impact. Only call something a duplicate when the candidate describes the same failure.",
        prompt: [llm.data("bug", brief), llm.data("possible duplicates", similar)].join("\n\n"),
        schema: {
          type: "object",
          properties: {
            missing: { type: "array", items: { type: "string" } },
            reproducible: { type: "boolean" },
            suggestedPriority: { type: "string", enum: ["Highest", "High", "Medium", "Low", "Lowest"] },
            priorityReason: { type: "string" },
            duplicates: {
              type: "array",
              items: { type: "object", properties: { key: { type: "string" }, why: { type: "string" } }, required: ["key", "why"] },
            },
            comment: { type: "string", description: "A comment for the reporter asking for exactly what is missing." },
          },
          required: ["missing", "reproducible", "suggestedPriority", "priorityReason", "duplicates", "comment"],
        },
      });
      const allowed = new Set(similar.map((item) => item.key));
      result.duplicates = (result.duplicates || []).filter((item) => allowed.has(item.key));
      return result;
    },
  },
  summarizeIssue: {
    kind: "ai",
    description: "Summarize a work item's state and the next steps.",
    inputs: { issueKey: "Work item key" },
    run: async (input, ctx) =>
      llm.generate({
        tier: "fast",
        timeoutMs: ctx.aiBudgetMs || 40000,
        system: "Summarize the work item for a teammate who has not read it. Name blockers and the next concrete step.",
        prompt: llm.data("work item", await issueBrief(ctx.actor, input.issueKey, 15)),
        schema: {
          type: "object",
          properties: { summary: { type: "string" }, nextSteps: { type: "array", items: { type: "string" } } },
          required: ["summary", "nextSteps"],
        },
      }),
  },
  draftTestCases: {
    kind: "ai",
    description: "Draft test cases for a work item. Drafts are not saved.",
    inputs: { projectKey: "Project key", issueKey: "Work item key" },
    run: (input, ctx) => quality.generateTestCases({ ...input, fast: true }, ctx),
  },

  addComment: {
    kind: "write",
    description: "Comment on a work item. On service requests, visibility public replies to the customer; internal is team only.",
    inputs: { issueKey: "Work item key", body: "Comment text", visibility: "public or internal" },
    run: async (input, ctx) => {
      const body = jira.plain(input.body, 30000).trim();
      if (!body) throw new Error("The comment is empty.");
      if (await jira.isServiceProject(ctx.actor, input.issueKey)) {
        return jira.requestComment(ctx.actor, input.issueKey, body, input.visibility === "public");
      }
      return jira.addComment(ctx.actor, input.issueKey, body);
    },
  },
  transitionIssue: {
    kind: "write",
    description: "Move a work item to a status, optionally with a comment.",
    inputs: { issueKey: "Work item key", status: "Target status name", comment: "Optional comment" },
    run: (input, ctx) => jira.transitionIssue(ctx.actor, input.issueKey, input.status, input.comment),
  },
  assignIssue: {
    kind: "write",
    description: "Assign a work item. assignee is an accountId, reporter, actor (who triggered it), or unassigned.",
    inputs: { issueKey: "Work item key", assignee: "accountId, reporter, actor, or unassigned" },
    run: async (input, ctx) => {
      let accountId = input.assignee;
      if (accountId === "unassigned") accountId = null;
      else if (accountId === "reporter") accountId = (await jira.getIssue(ctx.actor, input.issueKey, { comments: 0 })).reporter?.accountId;
      else if (accountId === "actor") accountId = ctx.triggerActor || ctx.accountId;
      return jira.assignIssue(ctx.actor, input.issueKey, accountId);
    },
  },
  setPriority: {
    kind: "write",
    description: "Set a work item's priority by name.",
    inputs: { issueKey: "Work item key", priority: "Priority name" },
    run: (input, ctx) => jira.updateIssue(ctx.actor, input.issueKey, { priority: input.priority }),
  },
  addLabels: {
    kind: "write",
    description: "Add labels to a work item.",
    inputs: { issueKey: "Work item key", labels: "Comma-separated labels" },
    run: (input, ctx) => jira.updateIssue(ctx.actor, input.issueKey, { labelsToAdd: list(input.labels) }),
  },
  createIssue: {
    kind: "write",
    description: "Create a work item.",
    inputs: { projectKey: "Project key", issueType: "Issue type name", summary: "Summary", description: "Description" },
    run: (input, ctx) => jira.createIssue(ctx.actor, input),
  },
  linkIssues: {
    kind: "write",
    description: "Link two work items.",
    inputs: { fromKey: "Work item key", toKey: "Work item key", linkType: "Link type name, such as Relates or Duplicate" },
    run: (input, ctx) => jira.linkIssues(ctx.actor, input),
  },
  saveTestCases: {
    kind: "write",
    description: "Save test cases against a work item.",
    inputs: { projectKey: "Project key", issueKey: "Work item key", tests: "Array of tests" },
    run: (input, ctx) => quality.saveTestCases(input, ctx),
  },
};

function catalogForModel(allowed) {
  return Object.entries(ACTIONS)
    .filter(([name]) => !allowed || allowed.includes(name))
    .map(([name, action]) => ({ name, kind: action.kind, description: action.description, inputs: action.inputs }));
}

async function runCatalogAction(name, input, ctx) {
  const action = ACTIONS[name];
  if (!action) throw new Error(`Unknown action ${name}.`);
  return action.run(input || {}, ctx);
}

module.exports = { ACTIONS, catalogForModel, runCatalogAction, issueBrief, deliveryOf };
