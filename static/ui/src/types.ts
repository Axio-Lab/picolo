export type IssueRef = { key: string; summary: string; status?: string; priority?: string; type?: string };

export type Decision = {
  projectKey: string;
  version: string;
  scope: string;
  verdict: "Ready" | "At risk" | "Not ready";
  summary: string;
  counts: Record<string, number>;
  lists: Record<"blockingBugs" | "failing" | "untested" | "openBugs" | "notDone" | "openPrOnDone" | "failedDeploy", IssueRef[]>;
  delivery?: {
    available: boolean;
    note: string;
    checked: number;
    pullRequests: { total: number; open: number; merged: number };
    deployments: { total: number; successful: number; failed: number };
  };
  goals?: { name: string; url: string }[];
  at: string;
};

export type TestCase = {
  id: string;
  issueKey: string;
  title: string;
  kind: string;
  preconditions: string;
  steps: string[];
  expected: string;
  priority: string;
  lastStatus?: string;
  lastRunAt?: string;
  lastDefectKey?: string;
  covers?: string;
};

export type TraceRow = {
  key: string;
  summary: string;
  status: string;
  tests: number;
  passed: number;
  failed: number;
