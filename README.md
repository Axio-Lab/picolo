# Picolo

Picolo is an AI operator inside Jira that learns your team's workflows by observing you do day-to-day repetitive tasks like handling support tickets, PR and code reviews, then autonomously handles them next time.



```mermaid
flowchart TB
  UI["Picolo page (Custom UI)"] --> Resolver["Resolver: role check, audit"]
  Rovo["Rovo agents and MCP"] --> Resolver
  Events["Jira product events"] --> Engine["Capture and recipe matching"]
  Resolver --> Catalog["Action catalog"]
  Resolver --> Queue["Queue: picolo-jobs, 900 s"]
  Engine --> Queue
  Queue --> Catalog
  Catalog --> Jira["Jira and JSM REST as the user"]
  Catalog --> AI["Default AI provider: Atlassian (Forge LLMs) or customer key"]
  Catalog --> KVS["Forge storage"]
  Catalog --> TWGRead["Teamwork Graph: PRs, deployments, goals"]
  Queue --> Connector["Graph connector: playbooks, test plans, decisions"]
  Connector --> Search["Rovo Search and Chat"]
  CI["CI pipeline"] --> Hook["Web trigger with token"] --> KVS
```



It is a Forge app for Jira and Jira Service Management. It designs and tracks tests, scores releases, learns ticket workflows by watching a person do them and then runs them on new tickets, answers questions about a project with sources, reports delivery health, and runs agents over the same work. A published recipe runs on its own. A step marked for approval waits. Agents propose a write and wait for confirmation.

People open one Picolo page from the Jira Apps menu. Quality, Automate, Intelligence, Insights, Agents, and Admin are routes inside it. The same action catalog powers the page, recipes, agents, Rovo actions, and the Picolo MCP server.

Picolo works in both directions with Teamwork Graph. It publishes what it learns (playbooks, test plans, and release decisions) so Rovo Search and Rovo Chat can answer from them. It also reads the pull requests, deployments, and goals linked to each work item and uses them in release verdicts, answers, and agents.

Bitbucket pull request review ships separately as Picolo for Bitbucket, because Forge does not allow a Bitbucket module in the same app as Jira.

## How Picolo acts

- **As the person.** Every read and write goes through the Jira REST API with `asUser()`, so Jira permissions apply. Recipe runs started by events act as the person who published the recipe, through offline impersonation (`allowImpersonation` on the Jira scopes).
- **Roles narrow, never widen.** Picolo roles decide which features a person can use. They sit on top of Jira permissions, not instead of them.
- **Changes are audited.** Every write, approval, denial, and CI result is written to the audit log in Admin and kept for a year.
- **AI runs on Atlassian or on the organization's own key.** The default provider can be **Atlassian**: Claude hosted by Atlassian through Forge LLMs (`@forge/llm`), with no key to paste and data kept on Atlassian. Hosted usage is billed to the Picolo developer, so each site gets a monthly ceiling (`PICOLO_HOSTED_BUDGET_USD`, default $10) and Admin shows the spend. Or an admin can save a key for Gemini, OpenAI, Anthropic, Grok, or OpenRouter. The default can be changed anytime. Each key is stored with `kvs.setSecret`. Without AI, every non-AI feature still works and Automate replays recordings literally.
- **Prompt injection is contained.** Jira text is sent inside `<data>` tags with instructions to treat it as information only. Model output can only name actions from the catalog, and cited or linked keys are filtered to items Picolo actually fetched.

## Modules

### Quality

- Draft positive, negative, edge, and regression tests from a story, its comments, and a linked Loom transcript. The model also lists open questions for the product owner. Nothing is saved until a person approves.
- Record manual results. A failure can open a Bug linked to the story.
- Accept CI results on a web trigger protected by a rotating token (`x-picolo-token`). Results match saved tests by id or exact title. New failures open linked Bugs when the admin setting is on.
- Traceability from each open work item to its tests, latest results, and open defects.
- Release readiness for a fix version or the open sprint. The verdict is rule based: **Not ready** when an open bug is Highest, Blocker, or Critical, a work item has a failing test, or a work item's latest deployment failed or rolled back. **At risk** when work is untested, tests are not run, other bugs are open, work is not done, or done work still has an open pull request. Otherwise **Ready**. Pull requests, deployments, and the goals the release moves come from Teamwork Graph, and each verdict is published back to it.

### Automate

1. **Capture.** Start recording, then work tickets in Jira as usual. A product-event trigger (`avi:jira:created|updated|assigned|commented:issue`) records each change the person makes: status, priority, labels, assignment, comments with their public or internal visibility, and new work items.
2. **Learn.** The default AI provider turns the recording into a recipe: a trigger, an optional yes or no condition, and steps from the action catalog with variables such as `{{issue.key}}` and `{{steps.reply.body}}`. A written reply becomes a `draftReply` step, so each new ticket gets its own reply rather than a copy.
3. **Review.** The person edits the trigger, condition, steps, and inputs, and can mark any step for approval. Every assumption the model made is listed.
4. **Backtest.** Dry-run the recipe on recent matching work items. No changes are made.
5. **Publish.** Published recipes run on matching events as the publisher. Reads run automatically. Writes run automatically unless a step is marked for approval. Drafts always ask before each change.
6. **Measure.** Each recipe tracks runs, failures, changes made, and time saved against the recorded human duration.

### Intelligence

Answers questions about the project from the focus work item, its links, its Teamwork Graph delivery context (pull requests, deployments, goals), a text search, and recent open work. Answers cite the work items they rely on. A request to change something becomes a proposal the person confirms. Drafts cover stories, acceptance criteria, bug reports, release notes, and standup updates, and can be created as work items or added as comments.

### Insights

Live counts from Jira: open, in progress, stuck for 7 days, blocked, unassigned, bug inflow against fixes, median lead time, and open sprint progress. Quality and automation trends come from Picolo's own records. The recommendation names risks with the number behind each one.

### Agents

Five specialists ship as Rovo agents and run inside the page: Project, QA, Service, DevOps, and Bug Audit. Each has a tool allowlist. Teams can build custom agents from the same tools. Agents plan and act over up to 8 steps and propose writes for approval by default. DevOps uses `get-delivery-context` to say what is linked to a work item and whether it shipped. The same tools are available to any MCP client through the Picolo MCP server.

### Admin

The default AI provider, saved keys, and fast and deep models, the default role and per-person roles, the CI failure setting, a live check of each connected product including Teamwork Graph, a button to sync Teamwork Graph now, monthly AI usage, and the audit log.

## Teamwork Graph

**Publishing.** Picolo ships a `graph:connector` that writes `atlassian:document` objects:

| Document | Id | Linked work items |
| --- | --- | --- |
| Playbook: a published or paused recipe in plain English, with trigger, condition, steps, approvals, and time saved | `picolo-playbook-{recipeId}` | The work items it was learned from |
| Test plan: every test for a work item, with latest results and defects | `picolo-tests-{issueKey}` | The work item and its defects |
| Release decision: verdict, reasons, delivery signals, and goals | `picolo-release-{project}-{version}` | Work items in scope |

- Each document is visible only to the people who can browse the project in Jira. The connector declares `replicatesPermissions`.
- Changes sync incrementally through the job queue. That covers saving, publishing, or deleting a recipe, finishing a run, saving or running a test, and scoring a release. Draft recipes and deleted items are removed from the graph.
- Connecting runs a full sync. Platform orchestration (`taskRunner`) refreshes everything daily.
- Every `setObjects` response is checked for rejected objects, and the result appears in Admin.

**Reading.** Picolo calls curated Teamwork Graph queries as the user, so results are permission filtered: `jiraWorkItemLinkedExternalPullRequests`, `jiraWorkItemLinkedExternalDeployments`, and `jiraWorkItemGoals`. Up to 48 work items are checked per verdict, in batches of 8. If the graph is unavailable, readiness still scores from Jira and says why.

**Setup.** After installing, an organization admin opens Atlassian Administration, then Apps, Connected apps, Picolo, Connections, and selects Connect. Graph reads need pull requests and deployments in Jira from a connected Bitbucket, GitHub, GitLab, or CI tool. Goals come from Atlassian Goals linked to work items.

Resolvers stop at 25 seconds, so test design, recipe learning, recipe runs, backtests, agent runs, answers, drafts, recommendations, and Teamwork Graph syncs run on the `picolo-jobs` queue and the page polls for the result. Rovo actions have 55 seconds and run answers inline.

Storage keeps one key per record, so tests, recipes, runs, and the audit log are not capped. Runs are kept for 180 days and audit entries for 365.

## Data egress

With the Atlassian provider, AI requests stay on Atlassian through Forge LLMs. With another provider, Picolo calls that provider's host only when someone uses an AI feature, and only with that organization's key: `generativelanguage.googleapis.com`, `api.openai.com`, `api.anthropic.com`, `api.x.ai`, or `openrouter.ai`. Gemini requests set `store: false`. Everything else stays in Atlassian, including Teamwork Graph reads and the documents Picolo publishes.

## Development

```sh
npm install && npm install --prefix static/ui
npm test                      # unit tests for the recipe engine, providers, and graph documents
npm run build                 # Custom UI bundle
forge lint
```

Seed realistic data on a test site. The script runs on your machine with your own API token and is never part of the app:

```sh
export ATLASSIAN_EMAIL=you@example.com
export ATLASSIAN_API_TOKEN=...
node scripts/seed.js --site your-site.atlassian.net          # preview
node scripts/seed.js --site your-site.atlassian.net --yes    # create
```

It creates a Scrum project `SHOP` with stories, bugs, a fix version, an active sprint, and a blocking link, and a customer service project `HELP` with support requests when Jira Service Management is on the site.
