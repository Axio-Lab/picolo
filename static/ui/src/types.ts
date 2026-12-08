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
  notRun: number;
  openDefects: IssueRef[];
};

export type RecipeStep = { id: string; action: string; input: Record<string, string>; why: string; approval: boolean; onlyIf: string };

export type Recipe = {
  id: string;
  name: string;
  description: string;
  projectKey: string;
  status: "draft" | "published" | "paused";
  trigger: { event: string; issueTypes: string[]; toStatus: string; commentBy: string };
  condition: { question: string } | null;
  steps: RecipeStep[];
  assumptions: string[];
  baselineMs: number;
  sessionId?: string;
  learnedWithAi?: boolean;
  stats?: { runs: number; completed: number; failed: number; paused: number; skipped: number; writes: number; timeSavedMs: number; lastRunAt?: string };
};

export type RunStep = { id: string; action: string; status: string; input?: Record<string, unknown>; output?: unknown; error?: string; reason?: string };

export type Run = {
  id: string;
  recipeId: string;
  recipeName: string;
  issueKey: string;
  eventType: string;
  status: string;
  steps: RunStep[];
  error?: string;
  reason?: string;
  condition?: { answer: boolean; reason: string };
  startedAt: string;
  finishedAt?: string;
  activeMs?: number;
};

export type CaptureStep = { id: string; at: string; source: string; action: string; input: Record<string, string>; issueKey: string; issueType?: string };

export type CaptureSession = { id: string; projectKey: string; note: string; status: string; startedAt: string; endedAt?: string; steps: number; durationMs?: number };
