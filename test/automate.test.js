const test = require("node:test");
const assert = require("node:assert/strict");
const { _test } = require("../src/automate");

const { validateRecipe, resolveInput, matchesTrigger, normalizeEvent, literalRecipe, issueFields } = _test;

const supportRecipe = {
  name: "Resolve password resets",
  description: "Reply and resolve password reset requests",
  trigger: { event: "issue_created", issueTypes: ["Get IT help"], toStatus: "", commentBy: "anyone" },
  condition: { question: "Is this a password reset request?" },
  steps: [
    { id: "reply", action: "draftReply", input: [{ name: "issueKey", value: "{{issue.key}}" }, { name: "example", value: "Hi, I reset it." }], why: "", approval: false, onlyIf: "" },
    { id: "post", action: "addComment", input: [{ name: "issueKey", value: "{{issue.key}}" }, { name: "body", value: "{{steps.reply.body}}" }, { name: "visibility", value: "public" }], why: "", approval: true, onlyIf: "" },
    { id: "close", action: "transitionIssue", input: [{ name: "issueKey", value: "{{issue.key}}" }, { name: "status", value: "Resolved" }], why: "", approval: false, onlyIf: "steps.reply.resolvesRequest" },
  ],
  assumptions: [],
};

test("validateRecipe converts name/value pairs and keeps approval flags", () => {
  const recipe = validateRecipe(supportRecipe, "SUP");
  assert.equal(recipe.steps.length, 3);
  assert.equal(recipe.steps[1].input.body, "{{steps.reply.body}}");
  assert.equal(recipe.steps[1].approval, true);
  assert.equal(recipe.trigger.event, "issue_created");
  assert.equal(recipe.condition.question, "Is this a password reset request?");
});

test("validateRecipe rejects unknown actions and forward references", () => {
  assert.throws(() => validateRecipe({ ...supportRecipe, steps: [{ id: "x", action: "deleteEverything", input: [] }] }, "SUP"), /unknown action/);
  const forward = { ...supportRecipe, steps: [supportRecipe.steps[1], supportRecipe.steps[0]] };
  assert.throws(() => validateRecipe(forward, "SUP"), /before that step runs/);
  const badVar = { ...supportRecipe, steps: [{ id: "a", action: "getIssue", input: [{ name: "issueKey", value: "{{secrets.key}}" }] }] };
  assert.throws(() => validateRecipe(badVar, "SUP"), /unknown variable/);
});

test("resolveInput fills templates from issue and earlier steps", () => {
  const vars = { issue: { key: "SUP-7" }, steps: { reply: { body: "Your password was reset.", resolvesRequest: true } } };
  const input = resolveInput({ issueKey: "{{issue.key}}", body: "{{steps.reply.body}}", note: "Ticket {{issue.key}} done" }, vars);
  assert.deepEqual(input, { issueKey: "SUP-7", body: "Your password was reset.", note: "Ticket SUP-7 done" });
  assert.deepEqual(resolveInput({ tests: "{{steps.reply}}" }, vars).tests, vars.steps.reply);
});

test("matchesTrigger checks event, issue type, status, and commenter", () => {
  const issue = { type: "Get IT help", reporterId: "u1" };
  assert.equal(matchesTrigger({ event: "issue_created", issueTypes: ["get it help"] }, { eventType: "avi:jira:created:issue" }, issue), true);
  assert.equal(matchesTrigger({ event: "issue_created", issueTypes: ["Bug"] }, { eventType: "avi:jira:created:issue" }, issue), false);
  const moved = { eventType: "avi:jira:updated:issue", changelog: { items: [{ field: "status", toString: "Waiting for support" }] } };
  assert.equal(matchesTrigger({ event: "status_changed", issueTypes: [], toStatus: "waiting for support" }, moved, issue), true);
  assert.equal(matchesTrigger({ event: "status_changed", issueTypes: [], toStatus: "Done" }, moved, issue), false);
  const comment = { eventType: "avi:jira:commented:issue", atlassianId: "u2" };
  assert.equal(matchesTrigger({ event: "issue_commented", issueTypes: [], commentBy: "reporter" }, comment, issue), false);
  assert.equal(matchesTrigger({ event: "issue_commented", issueTypes: [], commentBy: "anyone" }, comment, issue), true);
});

test("normalizeEvent turns a Jira update into catalog steps", async () => {
  const event = {
    eventType: "avi:jira:updated:issue",
    atlassianId: "agent-1",
    issue: { key: "SUP-3", fields: { project: { key: "SUP" }, issuetype: { name: "Get IT help" }, summary: "Reset my password", reporter: { accountId: "cust-1" } } },
    changelog: {
      items: [
        { field: "status", fromString: "Open", toString: "Resolved" },
        { field: "priority", fromString: "Medium", toString: "Low" },
        { field: "labels", fromString: "vpn", toString: "vpn password" },
        { field: "resolution", fromString: null, toString: "Done" },
      ],
    },
  };
  const steps = await normalizeEvent(event);
  assert.deepEqual(
    steps.map((step) => [step.action, step.input]),
    [
      ["transitionIssue", { issueKey: "SUP-3", status: "Resolved" }],
      ["setPriority", { issueKey: "SUP-3", priority: "Low" }],
      ["addLabels", { issueKey: "SUP-3", labels: "password" }],
    ],
  );
});

test("normalizeEvent marks assignment to the reporter or the actor", async () => {
  const issue = { key: "SUP-3", fields: { project: { key: "SUP" }, reporter: { accountId: "cust-1" } } };
  const toReporter = await normalizeEvent({ eventType: "avi:jira:assigned:issue", atlassianId: "agent-1", issue, changelog: { items: [{ field: "assignee", to: "cust-1" }] } });
  assert.equal(toReporter[0].input.assignee, "reporter");
  const toSelf = await normalizeEvent({ eventType: "avi:jira:assigned:issue", atlassianId: "agent-1", issue, changelog: { items: [{ field: "assignee", to: "agent-1" }] } });
  assert.equal(toSelf[0].input.assignee, "actor");
});

test("issueFields accepts issueType in either casing", () => {
  assert.equal(issueFields({ key: "A-1", fields: { issueType: { name: "Bug" } } }).type, "Bug");
  assert.equal(issueFields({ key: "A-1", fields: { issuetype: { name: "Story" } } }).projectKey, "A");
});

test("literalRecipe replays recorded steps on the chosen work item", () => {
  const recipe = literalRecipe({ id: "cap-1", note: "Close duplicates" }, [
    { action: "addComment", issueKey: "SUP-3", input: { issueKey: "SUP-3", body: "Duplicate of SUP-1", visibility: "internal" } },
    { action: "transitionIssue", issueKey: "SUP-3", input: { issueKey: "SUP-3", status: "Closed" } },
    { action: "note", issueKey: "SUP-3", input: { field: "x" } },
  ]);
  const valid = validateRecipe(recipe, "SUP");
  assert.equal(valid.steps.length, 2);
  assert.equal(valid.steps[0].input.issueKey, "{{issue.key}}");
  assert.equal(valid.trigger.event, "manual");
});
