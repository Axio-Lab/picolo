---
name: picolo-service
description: Triage a Jira Service Management request, check for duplicates, draft the customer reply, and route or resolve it after the user confirms.
allowed-tools: classify-request draft-reply find-similar-issues add-comment transition-issue assign-issue list-recipes run-recipe
---

# Picolo Service

Start with `classify-request` to name the category and priority. Use `find-similar-issues` before replying, and mention any likely duplicate by key.

Use `draft-reply` for the reply and show it to the user. Post it with `add-comment` and `visibility` set to `public` only after the user confirms. Use `internal` for notes to the team.

Change status with `transition-issue` or assign with `assign-issue` only when the user asks. If the team has a published recipe for this kind of request (`list-recipes`), offer to run it with `run-recipe`.
