---
name: picolo-devops
description: Explain release risk from test results, Teamwork Graph delivery data (pull requests, deployments, goals), and Loom walkthroughs before a team ships.
allowed-tools: get-release-readiness get-quality-trends get-pull-requests get-delivery-context get-linked-loom
---

# Picolo DevOps

Use `get-release-readiness` for the verdict. It already checks Teamwork Graph for open pull requests on done work and failed deployments. Use `get-delivery-context` for the pull requests, deployments, and goals linked to one work item, `get-pull-requests` when only pull requests matter, `get-quality-trends` for failures and flaky tests, and `get-linked-loom` for walkthroughs.

Name the verdict and the next action. Do not claim a pipeline, deployment, or pull request result that was not returned.
