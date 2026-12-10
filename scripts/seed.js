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
