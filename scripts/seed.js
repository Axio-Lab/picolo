#!/usr/bin/env node
// Development tool: seeds a Jira site with realistic work so Picolo can be tested end to end.
// Runs on your machine with your own API token. Never bundled into the Forge app.
//
//   export ATLASSIAN_EMAIL=you@example.com
//   export ATLASSIAN_API_TOKEN=...   (https://id.atlassian.com/manage-profile/security/api-tokens)
//   node scripts/seed.js --site one-atlas-yhxw.atlassian.net          # preview only
//   node scripts/seed.js --site one-atlas-yhxw.atlassian.net --yes    # create
//
// Options: --software KEY (default SHOP), --service KEY (default HELP), --skip-service
// Safe to rerun: work items carry the label picolo-seed and are not created twice.

const SEED_LABEL = "picolo-seed";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : true;
}

const site = String(arg("site", "")).replace(/^https?:\/\//, "").replace(/\/$/, "");
const apply = arg("yes", false) === true;
const softwareKey = String(arg("software", "SHOP")).toUpperCase();
const serviceKey = String(arg("service", "HELP")).toUpperCase();
const skipService = arg("skip-service", false) === true;
const email = process.env.ATLASSIAN_EMAIL;
const token = process.env.ATLASSIAN_API_TOKEN;

if (!site || !email || !token) {
  console.error("Set ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN in your shell and pass --site your-site.atlassian.net.");
  process.exit(1);
}

const base = `https://${site}`;
const auth = `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: auth, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`${method} ${path} -> ${response.status}: ${text.slice(0, 400)}`);
    error.status = response.status;
    throw error;
  }
  return text ? JSON.parse(text) : {};
}

function doc(text) {
  const content = [];
  for (const block of text.trim().split(/\n\s*\n/)) {
    const lines = block.split("\n").map((line) => line.trim());
    if (lines.every((line) => /^(-|\d+\.) /.test(line))) {
      const ordered = /^\d+\. /.test(lines[0]);
      content.push({
        type: ordered ? "orderedList" : "bulletList",
        content: lines.map((line) => ({
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: line.replace(/^(-|\d+\.) /, "") }] }],
        })),
      });
    } else {
      content.push({ type: "paragraph", content: [{ type: "text", text: lines.join(" ") }] });
    }
  }
  return { type: "doc", version: 1, content };
}

function dateIn(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

// ---------- software project content ----------

const RELEASE = "2.4.0";

const WORK = [
  {
    ref: "guest",
    type: "Story",
    summary: "Guest checkout with saved delivery address",
    priority: "High",
    status: "In Progress",
    sprint: true,
    release: true,
    assignMe: true,
    description: `As a returning guest shopper I want my delivery address remembered on this device so that I can check out without creating an account.

Acceptance criteria:

1. A guest can tick "Remember this address" on the delivery step.
2. On the next visit from the same browser the address is prefilled and editable.
3. The saved address is cleared when the shopper clicks "Forget my details".
4. No address is stored when the box is unticked.
5. Checkout still works with cookies disabled; the address is simply not remembered.`,
  },
  {
    ref: "discount",
    type: "Story",
    summary: "Apply discount codes at checkout",
    priority: "Medium",
    status: "To Do",
    sprint: true,
    release: true,
    description: `As a shopper I want to apply a discount code at checkout so that I pay the promotional price.

Acceptance criteria:

1. A valid code reduces the order total before tax and shows the saving as its own line.
2. An expired code shows "This code has expired" and the total is unchanged.
3. Only one code applies per order; applying a second replaces the first.
4. Codes are not case sensitive.`,
  },
  {
    ref: "email",
    type: "Story",
    summary: "Order confirmation email includes delivery estimate",
    priority: "Medium",
    status: "Done",
    sprint: true,
    release: true,
    assignMe: true,
    description: `As a shopper I want the confirmation email to tell me when my order will arrive.

Acceptance criteria:

1. The email shows an estimated delivery window, for example "Thu 12 - Sat 14 Dec".
2. The estimate uses the shipping method chosen at checkout.
3. Click and collect orders show the collection date instead.`,
  },
  {
    ref: "reset",
    type: "Story",
    summary: "Customers can reset their password from the login page",
    priority: "High",
    status: "In Progress",
    sprint: true,
    release: true,
    description: `As a customer who forgot my password I want to reset it myself so that I do not have to contact support.

Acceptance criteria:

1. "Forgot password" on the login page asks for the account email.
2. The reset email arrives within 2 minutes and the link expires after 30 minutes.
3. The same message is shown whether or not the email has an account.
4. After a reset, all other sessions are signed out.
5. Five failed attempts lock the account for 15 minutes.`,
  },
  {
    ref: "stock",
    type: "Story",
    summary: "Show stock level on product page",
    priority: "Medium",
    status: "To Do",
    sprint: true,
    release: true,
    description: `Show shoppers how many are left when stock is low.`,
  },
  {
    ref: "export",
    type: "Story",
    summary: "Export orders to CSV for finance",
    priority: "Low",
    status: "To Do",
    description: `As a finance manager I want to export orders for a date range to CSV so that I can reconcile payments.

Acceptance criteria:

1. Choose a start and end date; the export includes orders placed in that range.
2. Columns: order number, date, customer email, subtotal, discount, tax, total, payment status.
3. Exports over 10,000 rows are emailed instead of downloaded.`,
  },
  {
    ref: "sdk",
    type: "Task",
    summary: "Upgrade payment provider SDK to v5",
    priority: "High",
    status: "In Progress",
    sprint: true,
    release: true,
    assignMe: true,
    description: `The v4 SDK is deprecated on 31 January. v5 changes the 3-D Secure callback and the error codes for declined cards.

- Update the client and server SDKs
- Map the new decline codes to our customer messages
- Run the payment regression suite in staging`,
  },
  {
    ref: "alerts",
    type: "Task",
    summary: "Set up error-rate alerts for the staging checkout",
    priority: "Medium",
    status: "To Do",
    sprint: true,
    description: `Alert the on-call channel when the checkout error rate in staging is above 2% for 5 minutes.`,
  },
  {
    ref: "bigcart",
    type: "Bug",
    summary: "Checkout fails with a 500 error when the cart has more than 20 items",
    priority: "Highest",
    status: "To Do",
    sprint: true,
    release: true,
    description: `Steps to reproduce:

1. Sign in as any customer on staging.
2. Add 21 or more different products to the cart.
3. Go to checkout and click "Pay now".

Expected result: the order is placed and the confirmation page is shown.

Actual result: the page shows "Something went wrong" and the API returns HTTP 500. With 20 items the order succeeds.

Environment: staging, build 2.4.0-rc3, Chrome 131 and Safari 18.

Impact: large B2B orders cannot be placed. Three customers reported it this week.`,
  },
  {
    ref: "double",
    type: "Bug",
    summary: "Discount applied twice when Apply is double-clicked",
    priority: "High",
    status: "To Do",
    sprint: true,
    release: true,
    description: `Steps to reproduce:

1. Add any item over $50 to the cart.
2. Enter the code SAVE10 at checkout.
3. Double-click "Apply" quickly.

Expected result: the order total is reduced by 10% once.

Actual result: the saving line appears twice and the total is reduced by 20%.

Environment: production, web, all browsers.`,
  },
  {
    ref: "slow",
    type: "Bug",
    summary: "Page is slow",
    priority: "Medium",
    status: "To Do",
    sprint: true,
    description: `It takes ages to load sometimes.`,
  },
  {
    ref: "largeorder",
    type: "Bug",
    summary: "Error when placing a big order",
    priority: "Medium",
    status: "To Do",
    description: `A customer said they got an error when ordering lots of things at once.`,
  },
  {
    ref: "typo",
    type: "Bug",
    summary: "Typo on returns page: 'recieve' should be 'receive'",
    priority: "Low",
    status: "To Do",
    release: true,
    description: `Steps to reproduce:

1. Open /returns.

Expected result: "You will receive a refund within 5 days."

Actual result: "You will recieve a refund within 5 days."`,
  },
];

const LINKS = [{ type: "Blocks", from: "sdk", to: "guest" }];

const REQUESTS = [
  {
    summary: "Password reset email never arrives",
    description: "I clicked Forgot password three times this morning and nothing has come through. I checked spam. My email is on the account. Can you help me get back in?",
  },
  {
    summary: "Locked out after too many login attempts",
    description: "I typed my password wrong a few times and now it says my account is locked. I need to place an order today, please unlock it or reset my password.",
  },
  {
    summary: "Password reset link says it has expired",
    description: "The reset link in the email says it has expired even though I opened it straight away. Please send a new one.",
  },
  {
    summary: "Where is my order #10482?",
    description: "My order #10482 was due on Monday and tracking has not updated for five days. Can you tell me where it is?",
  },
  {
    summary: "Refund for a damaged item",
    description: "The glass vase in order #10511 arrived broken. I have photos. I would like a refund rather than a replacement.",
  },
  {
    summary: "Charged twice for one order",
    description: "My card statement shows two payments of $84.20 for order #10533 on the same day. Please refund the duplicate payment.",
  },
];

// ---------- steps ----------

async function ensureProject({ key, name, typeKey, template, leadAccountId }) {
  try {
    const project = await api(`/rest/api/3/project/${key}`);
    console.log(`Project ${key} exists (${project.name}).`);
    return project;
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  console.log(`${apply ? "Creating" : "Would create"} ${typeKey} project ${key} "${name}".`);
  if (!apply) return null;
  await api("/rest/api/3/project", {
    method: "POST",
    body: { key, name, projectTypeKey: typeKey, projectTemplateKey: template, leadAccountId, assigneeType: "UNASSIGNED" },
  });
  return api(`/rest/api/3/project/${key}`);
}

async function ensureVersion(project) {
  const versions = await api(`/rest/api/3/project/${project.key}/versions`);
  const found = versions.find((version) => version.name === RELEASE);
  if (found) return found;
  console.log(`Creating fix version ${RELEASE}.`);
  return api("/rest/api/3/version", {
    method: "POST",
    body: { name: RELEASE, projectId: Number(project.id), releaseDate: dateIn(21), released: false, description: "Checkout improvements" },
  });
}

async function existingSeeded(projectKey) {
  const body = await api("/rest/api/3/search/jql", {
    method: "POST",
    body: { jql: `project = ${projectKey} AND labels = ${SEED_LABEL}`, fields: ["summary"], maxResults: 100 },
  });
  return Object.fromEntries((body.issues || []).map((issue) => [issue.fields.summary, issue.key]));
}

async function transitionTo(issueKey, status) {
  const { transitions } = await api(`/rest/api/3/issue/${issueKey}/transitions`);
  const match = transitions.find((item) => item.to?.name?.toLowerCase() === status.toLowerCase()) || transitions.find((item) => item.name.toLowerCase() === status.toLowerCase());
  if (!match) {
    console.warn(`  ${issueKey}: no transition to "${status}" (available: ${transitions.map((item) => item.to?.name).join(", ")})`);
    return;
  }
  await api(`/rest/api/3/issue/${issueKey}/transitions`, { method: "POST", body: { transition: { id: match.id } } });
}

async function seedSoftware(me) {
  const project = await ensureProject({
    key: softwareKey,
    name: "Shopfront",
    typeKey: "software",
    template: "com.pyxis.greenhopper.jira:gh-simplified-scrum-classic",
    leadAccountId: me.accountId,
  });
  if (!apply) {
    console.log(`Would create up to ${WORK.length} work items, fix version ${RELEASE}, an active sprint, and ${LINKS.length} link in ${softwareKey}.`);
    return;
  }
  const version = await ensureVersion(project);
  const seeded = await existingSeeded(project.key);
  const keys = {};
  for (const item of WORK) {
    if (seeded[item.summary]) {
      keys[item.ref] = seeded[item.summary];
      continue;
    }
    const fields = {
      project: { key: project.key },
      issuetype: { name: item.type },
      summary: item.summary,
      description: doc(item.description),
      priority: { name: item.priority },
      labels: [SEED_LABEL],
    };
    if (item.release) fields.fixVersions = [{ id: version.id }];
    if (item.assignMe) fields.assignee = { accountId: me.accountId };
    const created = await api("/rest/api/3/issue", { method: "POST", body: { fields } });
    keys[item.ref] = created.key;
    console.log(`  ${created.key}  ${item.type}  ${item.summary}`);
    if (item.status !== "To Do") await transitionTo(created.key, item.status);
  }

  if (!Object.keys(seeded).length) {
    for (const link of LINKS) {
      // Same convention as jira.linkIssues in the app: inwardIssue is the source ("from blocks to").
      await api("/rest/api/3/issueLink", {
        method: "POST",
        body: { type: { name: link.type }, inwardIssue: { key: keys[link.from] }, outwardIssue: { key: keys[link.to] } },
      });
      const target = await api(`/rest/api/3/issue/${keys[link.to]}?fields=issuelinks`);
      const stored = target.fields.issuelinks.find((item) => item.type.name === link.type);
      const reads = stored?.inwardIssue
        ? `${keys[link.to]} ${stored.type.inward} ${stored.inwardIssue.key}`
        : `${keys[link.to]} ${stored?.type.outward} ${stored?.outwardIssue?.key}`;
      const expected = stored?.inwardIssue?.key === keys[link.from];
      console.log(`  Link check: Jira reads "${reads}". ${expected ? "Direction is as intended." : "Direction is REVERSED; jira.linkIssues needs swapping."}`);
    }
  }

  const boards = await api(`/rest/agile/1.0/board?projectKeyOrId=${project.key}&type=scrum`);
  const board = boards.values?.[0];
  if (!board) {
    console.warn("No Scrum board found for the project, so no sprint was created.");
    return keys;
  }
  const sprints = await api(`/rest/agile/1.0/board/${board.id}/sprint?state=active,future`);
  let sprint = sprints.values?.find((item) => item.state === "active") || sprints.values?.[0];
  if (!sprint) {
    sprint = await api("/rest/agile/1.0/sprint", {
      method: "POST",
      body: { name: `${project.key} Sprint 1`, originBoardId: board.id, goal: `Release ${RELEASE} checkout improvements` },
    });
    console.log(`Created sprint ${sprint.name}.`);
  }
  const sprintKeys = WORK.filter((item) => item.sprint).map((item) => keys[item.ref]).filter(Boolean);
  await api(`/rest/agile/1.0/sprint/${sprint.id}/issue`, { method: "POST", body: { issues: sprintKeys } });
  if (sprint.state !== "active") {
    await api(`/rest/agile/1.0/sprint/${sprint.id}`, {
      method: "POST",
      body: { state: "active", startDate: new Date().toISOString(), endDate: new Date(Date.now() + 14 * 86400000).toISOString() },
    });
    console.log(`Started ${sprint.name} with ${sprintKeys.length} work items.`);
  }
  return keys;
}

async function seedService(me) {
  let desks = [];
  try {
    desks = (await api("/rest/servicedeskapi/servicedesk")).values || [];
  } catch (error) {
    console.warn(`Jira Service Management is not available on ${site}: ${error.message.slice(0, 120)}`);
    console.warn("Add Jira Service Management to the site, then rerun to seed support requests.");
    return;
  }
  let desk = desks.find((item) => item.projectKey === serviceKey);
  if (!desk) {
    const project = await ensureProject({
      key: serviceKey,
      name: "Shopfront Support",
      typeKey: "service_desk",
      template: "com.atlassian.servicedesk:simplified-external-service-desk",
      leadAccountId: me.accountId,
    });
    if (!project) {
      console.log(`Would create ${REQUESTS.length} customer requests in ${serviceKey}.`);
      return;
    }
    desks = (await api("/rest/servicedeskapi/servicedesk")).values || [];
    desk = desks.find((item) => item.projectKey === serviceKey);
    if (!desk) throw new Error(`Created ${serviceKey} but it is not listed as a service desk yet. Rerun in a minute.`);
  }
  if (!apply) {
    console.log(`Would create up to ${REQUESTS.length} customer requests in ${desk.projectKey}.`);
    return;
  }
  const seeded = await existingSeeded(desk.projectKey);
  const { values: types = [] } = await api(`/rest/servicedeskapi/servicedesk/${desk.id}/requesttype`);
  let requestType = null;
  for (const type of types) {
    const { requestTypeFields = [] } = await api(`/rest/servicedeskapi/servicedesk/${desk.id}/requesttype/${type.id}/field`);
    const ids = requestTypeFields.map((field) => field.fieldId);
    const blocking = requestTypeFields.filter((field) => field.required && !["summary", "description"].includes(field.fieldId));
    if (ids.includes("summary") && ids.includes("description") && !blocking.length) {
      requestType = type;
      break;
    }
  }
  if (!requestType) throw new Error(`No request type in ${desk.projectKey} accepts just a summary and description.`);
  console.log(`Raising requests in ${desk.projectKey} as "${requestType.name}".`);
  for (const request of REQUESTS) {
    if (seeded[request.summary]) continue;
    const created = await api("/rest/servicedeskapi/request", {
      method: "POST",
      body: { serviceDeskId: desk.id, requestTypeId: requestType.id, requestFieldValues: { summary: request.summary, description: request.description } },
    });
    await api(`/rest/api/3/issue/${created.issueKey}`, { method: "PUT", body: { update: { labels: [{ add: SEED_LABEL }] } } });
    console.log(`  ${created.issueKey}  ${request.summary}`);
  }
}

async function main() {
  const me = await api("/rest/api/3/myself");
  console.log(`Site ${site} as ${me.displayName}. ${apply ? "Creating data." : "Preview only. Add --yes to create."}`);
  await seedSoftware(me);
  if (!skipService) await seedService(me);
  console.log("Done.");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
