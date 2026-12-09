import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { AiNotice, Empty, IssueLink, Loading, Page, RequireCap, useAction, when } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Field, Input, Textarea } from "../components/ui/field";
import { Badge, type Tone } from "../components/ui/badge";
import type { TestCase, TraceRow } from "../types";

type Draft = TestCase & { selected: boolean };
type DraftResult = { issueKey: string; summary: string; drafts: TestCase[]; gaps: string[] };
type CiSetup = { url: string; token: string };

const STATUS_TONE: Record<string, Tone> = { passed: "success", failed: "danger", blocked: "warning", skipped: "neutral", "not run": "neutral" };

export function QualityPage() {
  const { projectKey, issueKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [target, setTarget] = useState(issueKey);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [gaps, setGaps] = useState<string[]>([]);
  const [tests, setTests] = useState<TestCase[]>([]);
  const [trace, setTrace] = useState<TraceRow[]>([]);
  const [filter, setFilter] = useState("");

  useEffect(() => setTarget(issueKey), [issueKey]);

  async function refresh() {
    if (!projectKey) return;
    const [testResponse, traceResponse] = await Promise.all([
      run<TestCase[]>("listTests", { projectKey }, { quiet: true, key: "listTests" }),
      run<{ rows: TraceRow[] }>("getTraceability", { projectKey }, { quiet: true, key: "getTraceability" }),
    ]);
    if (testResponse.ok && testResponse.result) setTests(testResponse.result);
    if (traceResponse.ok && traceResponse.result) setTrace(traceResponse.result.rows);
  }

  useEffect(() => {
    setDrafts([]);
    setGaps([]);
    void refresh();
  }, [projectKey]);

  async function generate() {
    const response = await run<DraftResult>("generateTestCases", { projectKey, issueKey: target }, { job: true, success: "Test drafts are ready." });
    if (response.ok && response.result) {
      setDrafts(response.result.drafts.map((draft) => ({ ...draft, selected: true })));
      setGaps(response.result.gaps);
    }
  }

  function updateDraft(id: string, patch: Partial<Draft>) {
    setDrafts((current) => current.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)));
