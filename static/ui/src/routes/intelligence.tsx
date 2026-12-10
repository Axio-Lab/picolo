import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { AiNotice, Empty, IssueLink, Page, RequireCap, useAction } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Field, Input, Textarea } from "../components/ui/field";
import { Dropdown } from "../components/ui/dropdown";
import { Badge } from "../components/ui/badge";
import type { IssueRef } from "../types";

type Proposal = { action: string; input: Record<string, string>; summary: string };
type Answer = { answer: string; citations: string[]; confidence: "high" | "medium" | "low"; followUps: string[]; proposal: Proposal | null; sources: IssueRef[] };
type Draft = { kind: string; title: string; body: string; basedOn: string[] };

const KINDS: { value: string; label: string; needsIssue?: boolean }[] = [
  { value: "story", label: "User story" },
  { value: "acceptance", label: "Acceptance criteria", needsIssue: true },
  { value: "bugReport", label: "Bug report" },
  { value: "releaseNotes", label: "Release notes" },
  { value: "standup", label: "Standup update" },
];

const CONFIDENCE_TONE = { high: "success", medium: "neutral", low: "warning" } as const;

export function IntelligencePage() {
  const { projectKey, issueKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [asked, setAsked] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [done, setDone] = useState("");

  useEffect(() => {
    setAnswer(null);
    setProposal(null);
  }, [projectKey]);

  async function ask(text = question) {
    if (!text.trim()) return;
    setAsked(text);
    setDone("");
    const response = await run<Answer>("askContext", { projectKey, issueKey, question: text }, { job: true, key: "askContext" });
    if (response.ok && response.result) {
      setAnswer(response.result);
      setProposal(response.result.proposal);
      setQuestion("");
    }
  }

  async function confirm() {
    if (!proposal) return;
    const response = await run<{ key?: string }>("executeProposal", { action: proposal.action, input: proposal.input }, { success: "Done in Jira." });
    if (response.ok) {
      setDone(response.result?.key ? `Created ${response.result.key}.` : `${proposal.action} ran.`);
      setProposal(null);
    }
  }

  return (
