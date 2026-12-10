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
    <Page title="Intelligence" description="Ask about the project in plain language. Answers come only from work items you can see, with the keys they rely on.">
      <AiNotice />
      <Card>
        <CardHeader>
          <CardTitle>Ask</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form
            className="flex flex-col gap-2 md:flex-row md:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              void ask();
            }}
          >
            <div className="flex-1">
              <Field label="Question or request" htmlFor="question" hint={issueKey ? `Focused on ${issueKey}.` : "Enter a work item key at the top to focus on one item."}>
                <Input
                  id="question"
                  value={question}
                  placeholder="What is blocking the checkout release? Assign the oldest urgent bug to me."
                  onChange={(event) => setQuestion(event.target.value)}
                />
              </Field>
            </div>
            <Button type="submit" disabled={!projectKey || !question.trim()} loading={pendingName === "askContext"}>
              Ask
            </Button>
          </form>
          {answer ? (
            <div className="flex flex-col gap-3 border-t border-border pt-4">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">{asked}</span>
                <Badge tone={CONFIDENCE_TONE[answer.confidence] || "neutral"}>{`${answer.confidence} confidence`}</Badge>
              </div>
              <p className="max-w-prose whitespace-pre-wrap text-sm">{answer.answer}</p>
              {answer.citations.length ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">Based on</span>
                  {answer.citations.map((key) => (
                    <IssueLink key={key} issueKey={key} summary={answer.sources.find((source) => source.key === key)?.summary} />
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{`No work item supported this answer directly. Picolo read ${answer.sources.length} items.`}</p>
              )}
              {proposal ? (
                <div className="flex flex-col gap-2 rounded-md border border-warning p-3">
                  <p className="text-sm font-medium">{`Picolo can do this: ${proposal.summary}`}</p>
                  <span className="text-xs text-muted-foreground">{proposal.action}</span>
                  {Object.entries(proposal.input).map(([name, value]) => (
                    <Field key={name} label={name} htmlFor={`proposal-${name}`}>
                      <Input id={`proposal-${name}`} value={value} onChange={(event) => setProposal({ ...proposal, input: { ...proposal.input, [name]: event.target.value } })} />
                    </Field>
                  ))}
                  <RequireCap cap="write" fallback={<Empty>Your role cannot make changes.</Empty>}>
                    <div className="flex gap-2">
                      <Button loading={pendingName === "executeProposal"} onClick={() => void confirm()}>
                        Confirm
                      </Button>
                      <Button variant="secondary" onClick={() => setProposal(null)}>
                        Dismiss
                      </Button>
                    </div>
                  </RequireCap>
                </div>
              ) : null}
              {done ? <p className="text-sm">{done}</p> : null}
              {answer.followUps.length ? (
                <div className="flex flex-wrap gap-2">
                  {answer.followUps.map((followUp) => (
                    <Button key={followUp} variant="ghost" disabled={pendingName === "askContext"} onClick={() => void ask(followUp)}>
                      {followUp}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>
      <DraftCard />
    </Page>
  );
}

function DraftCard() {
  const { projectKey, issueKey } = usePicolo();
  const { pendingName, run } = useAction();
  const [kind, setKind] = useState("story");
  const [target, setTarget] = useState(issueKey);
  const [version, setVersion] = useState("");
  const [prompt, setPrompt] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [issueType, setIssueType] = useState("Story");
  const [created, setCreated] = useState("");

  useEffect(() => setTarget(issueKey), [issueKey]);
  useEffect(() => setIssueType(kind === "bugReport" ? "Bug" : "Story"), [kind]);

  async function generate() {
    setCreated("");
    const response = await run<Draft>("draftContent", { projectKey, issueKey: target, kind, prompt, version }, { job: true, key: "draftContent" });
    if (response.ok && response.result) setDraft(response.result);
  }

  async function createItem() {
    if (!draft) return;
    const response = await run<{ key: string }>(
      "executeProposal",
      { action: "createIssue", input: { projectKey, issueType, summary: draft.title, description: draft.body } },
      { key: "create", success: "Work item created." },
    );
    if (response.ok && response.result) setCreated(response.result.key);
  }

  async function comment() {
    if (!draft || !target) return;
    const response = await run("executeProposal", { action: "addComment", input: { issueKey: target, body: draft.body, visibility: "internal" } }, { key: "comment", success: `Comment added to ${target}.` });
    if (response.ok) setCreated(target);
