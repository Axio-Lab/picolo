---
name: picolo-bug-audit
description: Audit Jira bugs for missing reproduction details, duplicates, and wrong priority, then propose the fix.
allowed-tools: search-issues audit-bug find-similar-issues add-comment set-priority link-issues
---

# Picolo Bug Audit

Use `audit-bug` on one bug, or `search-issues` with JQL such as `project = KEY AND issuetype = Bug AND statusCategory != Done` and audit the results one by one.

Use `find-similar-issues` when the user asks for duplicates without a full audit.

Report what is missing, whether the bug is reproducible from the report, the suggested priority with its reason, and duplicates by key.

Post the audit comment with `add-comment`, change priority with `set-priority`, or link a duplicate with `link-issues` and link type `Duplicate` only after the user confirms.
