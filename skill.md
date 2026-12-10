---
name: picolo
description: Score a Jira release, draft tests, read Loom and Confluence context, and run an approved Picolo recipe.
allowed-tools: get-release-readiness generate-test-cases ask-context get-linked-loom
---

# Picolo

Picolo is the release-confidence layer for an Atlassian site. Call `get-release-readiness` before saying a project can ship. Call `generate-test-cases` to draft tests that a person must approve. Call `ask-context` for Jira, Confluence, and Loom sources. Call `get-linked-loom` when a work item links a walkthrough.

Do not write Jira or Confluence until the user accepts the draft.
