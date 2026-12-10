const test = require("node:test");
const assert = require("node:assert");
const { playbookText, decisionText } = require("../src/graph");

test("playbook text explains trigger, steps, approvals, and results in plain language", () => {
  const text = playbookText(
    {
      projectKey: "HELP",
      name: "Password reset",
      status: "published",
      description: "Answers password reset requests and resolves them.",
      trigger: { event: "issue_created", issueTypes: ["Service request"] },
      condition: { question: "Is the request about a forgotten password?" },
      steps: [
        { action: "addComment", why: "Send the reset instructions" },
        { action: "transitionIssue", why: "Resolve the request", approval: true },
      ],
      stats: { runs: 4, completed: 4, writes: 8, timeSavedMs: 2 * 3600000 },
    },
    ["HELP-1"],
  );
  assert.match(text, /HELP playbook|Picolo playbook for HELP: Password reset/);
  assert.match(text, /Runs when a work item is created \(Service request\)\./);
  assert.match(text, /Only when: Is the request about a forgotten password\?/);
  assert.match(text, /1\. addComment\. Runs without asking a person\. Learned from: Send the reset instructions/);
  assert.match(text, /2\. transitionIssue\. A person approves this step before it runs\./);
  assert.match(text, /Learned from a recording of real work on HELP-1\./);
  assert.match(text, /about 2 hours saved/);
});

test("decision text carries the verdict, delivery signals, and goals", () => {
  const text = decisionText({
    projectKey: "SHOP",
    version: "2.4",
    scope: "fix version 2.4",
    verdict: "Not ready",
    summary: "Not ready for fix version 2.4: 1 work item(s) whose latest deployment failed or rolled back.",
    counts: { inScope: 6, covered: 4, requirements: 5 },
    lists: { failing: [{ key: "SHOP-3", summary: "Checkout total" }] },
    delivery: { pullRequests: { open: 1, merged: 3 }, deployments: { successful: 2, failed: 1 } },
    goals: [{ name: "Faster checkout" }],
    at: "2026-12-10T10:00:00.000Z",
  });
  assert.match(text, /SHOP, fix version 2\.4: Not ready/);
  assert.match(text, /Failing tests: SHOP-3 Checkout total/);
  assert.match(text, /Pull requests: 1 open, 3 merged\./);
  assert.match(text, /Deployments: 2 successful, 1 failed or rolled back\./);
  assert.match(text, /Moves goals: Faster checkout\./);
});
