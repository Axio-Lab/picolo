import { useEffect, useState } from "react";
import { usePicolo } from "../context";
import { Empty, Loading, Notice, Page, Stat, useAction, when } from "../components/page";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Field, Input } from "../components/ui/field";
import { Dropdown } from "../components/ui/dropdown";
import { Badge } from "../components/ui/badge";
import { ProviderIcon } from "../components/ui/provider-icon";

type AiProvider = { id: string; label: string; hosted?: boolean; configured: boolean; keyHint: string; setAt: string };
type Settings = {
  ai: {
    configured: boolean;
    hosted?: boolean;
    hostedBudgetUsd?: number;
    keyHint: string;
    setAt: string;
    provider: string;
    providers: AiProvider[];
    fastModel: string;
    deepModel: string;
    models: string[];
  };
  roles: { defaultRole: string; all: string[] };
  quality: { defectOnCiFailure: boolean };
  usage: { calls: number; inputTokens: number; outputTokens: number; hostedUsd?: number; models: Record<string, number> };
};
type Check = { name: string; ok: boolean; detail: string };
type Assignment = { accountId: string; displayName: string; role: string };
type User = { accountId: string; displayName: string };
type AuditEntry = { id: string; action: string; accountId: string; allowed: boolean; reason: string; target: string; source: string; at: string };
type AuditPage = { items: AuditEntry[]; nextCursor: string };
type LoadState = "loading" | "ready" | "error";

const FALLBACK_PROVIDERS: AiProvider[] = [
  { id: "atlassian", label: "Atlassian", hosted: true, configured: true, keyHint: "", setAt: "" },
  { id: "gemini", label: "Gemini", configured: false, keyHint: "", setAt: "" },
  { id: "openai", label: "OpenAI", configured: false, keyHint: "", setAt: "" },
  { id: "anthropic", label: "Anthropic", configured: false, keyHint: "", setAt: "" },
  { id: "grok", label: "Grok", configured: false, keyHint: "", setAt: "" },
  { id: "openrouter", label: "OpenRouter", configured: false, keyHint: "", setAt: "" },
];

function providerOptions(providers: AiProvider[]) {
  return providers.map((provider) => ({
    value: provider.id,
    label: provider.hosted ? `${provider.label} · included, no key` : provider.configured ? `${provider.label} · key saved` : provider.label,
    icon: <ProviderIcon id={provider.id} />,
  }));
}

// The session already knows whether a key is stored. Settings confirm it and add
// the hint. Until one of those has loaded, the badge must not say "Not connected".
function KeyStatus({ settings, sessionConfigured, error }: { settings: Settings | null; sessionConfigured?: boolean; error: string }) {
  const known = Boolean(settings) || sessionConfigured !== undefined;
  const connected = settings ? settings.ai.configured : Boolean(sessionConfigured);
  if (!known) return <Loading>Checking the saved key…</Loading>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm">
        <Badge tone={connected ? "success" : "warning"}>{connected ? "Connected" : "Not connected"}</Badge>
        {settings?.ai.keyHint ? <span className="text-muted-foreground">{`Key ending ${settings.ai.keyHint}, saved ${when(settings.ai.setAt)}`}</span> : null}
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

export function AdminPage() {
  const { can, refreshSession, session } = usePicolo();
  const { pendingName, run } = useAction();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsState, setSettingsState] = useState<LoadState>("loading");
  const [settingsError, setSettingsError] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [checks, setChecks] = useState<Check[]>([]);
  const [checksState, setChecksState] = useState<LoadState>("loading");
  const [checksError, setChecksError] = useState("");
  const [graphNote, setGraphNote] = useState("");
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditState, setAuditState] = useState<LoadState>("loading");
  const [auditError, setAuditError] = useState("");
  // Cursors that lead to each page already visited, so Previous can return exactly.
  const [auditCursors, setAuditCursors] = useState<string[]>([""]);
  const [auditPage, setAuditPage] = useState(0);
  const [auditMore, setAuditMore] = useState(false);

  async function loadAudit(pageIndex: number, cursors: string[]) {
    if (pageIndex === 0 && cursors.length <= 1) setAuditState("loading");
    const response = await run<AuditPage>("getAudit", { cursor: cursors[pageIndex] || "" }, { quiet: true, key: "getAudit" });
    if (!response.ok || !response.result) {
      setAuditState("error");
      setAuditError(response.error || "Picolo could not read the audit log.");
      return;
    }
    const next = [...cursors];
    if (response.result.nextCursor) next[pageIndex + 1] = response.result.nextCursor;
    setAudit(response.result.items || []);
    setAuditCursors(next);
    setAuditPage(pageIndex);
    setAuditMore(Boolean(response.result.nextCursor));
    setAuditError("");
    setAuditState("ready");
  }

  async function loadSettings() {
    const response = await run<Settings>("getSettings", {}, { quiet: true, key: "getSettings" });
    if (response.ok && response.result) {
      setSettings(response.result);
      setSettingsError("");
      setSettingsState("ready");
      return;
    }
    setSettingsState("error");
    setSettingsError(response.error || "Picolo could not read the saved key.");
  }

  async function loadRoles() {
    const response = await run<Assignment[]>("listRoleAssignments", {}, { quiet: true, key: "listRoleAssignments" });
    if (response.ok) setAssignments(response.result || []);
  }

  async function load() {
    await Promise.all([loadSettings(), loadRoles(), loadAudit(0, [""])]);
  }

  async function checkProducts() {
    const response = await run<Check[]>("productStatus", {}, { quiet: true, key: "productStatus" });
    if (response.ok) {
      setChecks(response.result || []);
      setChecksError("");
      setChecksState("ready");
      return;
    }
    setChecksState("error");
    setChecksError(response.error || "Picolo could not check connected products.");
  }

  async function syncGraph() {
    const status = await run<{ connected: boolean }>("getGraphStatus", {}, { quiet: true });
    if (status.ok && !status.result?.connected) {
      setGraphNote("Connect Picolo first: Atlassian Administration, Apps, Connected apps, Picolo, Connections.");
      return;
    }
    const response = await run("syncGraph", {});
    if (response.ok) setGraphNote("Sync started. Playbooks, test plans, and release decisions appear in Rovo Search within a few minutes.");
  }

  const isAdmin = can("admin");
  useEffect(() => {
    if (!isAdmin) return;
    void loadSettings();
    void loadRoles();
    void loadAudit(0, [""]);
    void checkProducts();
  }, [isAdmin]);

  if (!can("admin")) {
    return (
      <Page title="Admin" description="Site settings for Picolo.">
        <Notice>Only organization admins and Jira site admins can change Picolo settings.</Notice>
      </Page>
    );
  }

  async function saveKey() {
    const response = await run("setProviderKey", { provider: settings?.ai.provider || "gemini", apiKey }, { success: "Key saved as an encrypted secret." });
    setApiKey("");
    if (response.ok) {
      await load();
      await refreshSession();
      await checkProducts();
    }
  }

  async function removeKey() {
    const response = await run("removeProviderKey", { provider: settings?.ai.provider || "gemini" }, { success: "Key removed." });
    if (response.ok) {
      await load();
      await refreshSession();
    }
  }

  async function save(patch: Partial<Pick<Settings, "ai" | "roles" | "quality">>) {
    const response = await run<Settings>("saveSettings", patch, { key: "saveSettings", success: "Settings saved." });
    if (response.ok && response.result) setSettings(response.result);
  }

  return (
    <Page title="Admin" description="Connect an AI provider, set who can do what, check connected products, and review every change Picolo made.">
      <Card>
        <CardHeader>
          <CardTitle>AI</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="max-w-prose text-sm text-muted-foreground">
            Run Picolo on Atlassian-hosted AI with no key, or use your organization's own API key for another provider, stored as an encrypted Forge secret
            that only Picolo's backend can read.
          </p>
          <Dropdown
            label="Default provider"
            hint="Picolo uses this provider. Keys you save for the others stay until you remove them."
            value={settings?.ai.provider || ""}
            placeholder={settings ? "Choose a provider" : "Loading saved provider…"}
            options={providerOptions(settings?.ai.providers?.length ? settings.ai.providers : FALLBACK_PROVIDERS)}
            onChange={(provider) => {
              if (!settings) return;
              setApiKey("");
              void save({ ai: { ...settings.ai, provider } });
            }}
          />
          {settingsState === "loading" ? <Loading>Loading provider settings…</Loading> : null}
          {settingsState !== "loading" && settings?.ai.hosted ? (
            <div className="flex flex-col gap-2 text-sm">
              <div className="flex items-center gap-2">
                <Badge tone="success">Connected</Badge>
                <span className="text-muted-foreground">
                  {`Claude on Atlassian through Forge LLMs. $${Number(settings.usage.hostedUsd || 0).toFixed(2)} of $${settings.ai.hostedBudgetUsd ?? 10} included this month.`}
                </span>
              </div>
              {settingsError ? <p className="text-sm text-destructive">{settingsError}</p> : null}
            </div>
          ) : null}
          {settingsState !== "loading" && !settings?.ai.hosted ? (
            <KeyStatus settings={settings} sessionConfigured={session?.aiConfigured} error={settingsError} />
          ) : null}
          {settingsState !== "loading" && !settings?.ai.hosted ? (
          <form
            className="flex flex-col gap-2 md:flex-row md:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              void saveKey();
            }}
          >
            <div className="flex-1">
              <Field label={settings ? (settings.ai.configured ? "Replace API key" : "API key") : session?.aiConfigured ? "Replace API key" : "API key"} htmlFor="provider-key">
                <Input id="provider-key" type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
              </Field>
            </div>
            <Button type="submit" disabled={!apiKey.trim()} loading={pendingName === "setProviderKey"}>
              Save
            </Button>
            {settings?.ai.configured || (!settings && session?.aiConfigured) ? (
              <Button variant="ghost" loading={pendingName === "removeProviderKey"} onClick={() => void removeKey()}>
                Remove key
              </Button>
            ) : null}
          </form>
          ) : null}
          {settings ? (
            <div className="grid gap-3 md:grid-cols-2">
              <Dropdown
                label="Fast model"
                hint="Answers, drafts, triage, and recipe conditions."
                value={settings.ai.fastModel}
                onChange={(fastModel) => void save({ ai: { ...settings.ai, fastModel } })}
                options={settings.ai.models.map((model) => ({ value: model, label: model }))}
              />
              <Dropdown
                label="Deep model"
                hint="Learning recipes, designing tests, and agents."
                value={settings.ai.deepModel}
                onChange={(deepModel) => void save({ ai: { ...settings.ai, deepModel } })}
                options={settings.ai.models.map((model) => ({ value: model, label: model }))}
              />
            </div>
          ) : null}
          {settings ? (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <Stat label="AI calls this month" value={settings.usage.calls} />
              <Stat label="Input tokens" value={settings.usage.inputTokens.toLocaleString()} />
              <Stat label="Output tokens" value={settings.usage.outputTokens.toLocaleString()} />
            </div>
          ) : null}
        </CardContent>
      </Card>

      <RolesCard settings={settings} assignments={assignments} onSaveDefault={(role) => settings && void save({ roles: { ...settings.roles, defaultRole: role } })} onChanged={() => void load()} />

      <Card>
        <CardHeader>
          <CardTitle>Quality</CardTitle>
        </CardHeader>
        <CardContent>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={settings?.quality.defectOnCiFailure ?? true}
              disabled={!settings}
              onChange={(event) => void save({ quality: { defectOnCiFailure: event.target.checked } })}
            />
            Open a Bug linked to the work item when a CI result newly fails
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>Connected products</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={pendingName === "syncGraph"} onClick={() => void syncGraph()}>
              Sync Teamwork Graph
            </Button>
            <Button variant="secondary" loading={pendingName === "productStatus"} onClick={() => void checkProducts()}>
              Check again
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {graphNote ? <p className="text-sm text-muted-foreground">{graphNote}</p> : null}
          {checksState === "loading" ? <Loading>Checking Jira, Jira Service Management, AI, Teamwork Graph, Loom, and CI</Loading> : null}
          {checksState === "error" ? <p className="text-sm text-destructive">{checksError}</p> : null}
          {checksState === "ready" && checks.length === 0 ? <Empty>Nothing reported a connection status.</Empty> : null}
          {checks.map((check) => (
            <div key={check.name} className="flex flex-wrap items-start gap-2 border-t border-border pt-2 first:border-t-0 first:pt-0">
              <Badge tone={check.ok ? "success" : "warning"}>{check.ok ? "OK" : "Action needed"}</Badge>
              <span className="text-sm font-medium">{check.name}</span>
              <span className="text-sm text-muted-foreground">{check.detail}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>Audit log</CardTitle>
          <Button variant="secondary" loading={pendingName === "getAudit"} onClick={() => void loadAudit(0, [""])}>
            Refresh
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {auditState === "loading" ? <Loading>Loading the audit log…</Loading> : null}
          {auditState === "error" ? <p className="text-sm text-destructive">{auditError}</p> : null}
          {auditState === "ready" && audit.length === 0 ? (
            <Empty>Every change Picolo makes, and every denied attempt, is recorded here for a year.</Empty>
          ) : null}
          {audit.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-2 font-normal">When</th>
                    <th className="py-2 font-normal">Action</th>
                    <th className="py-2 font-normal">Target</th>
                    <th className="py-2 font-normal">From</th>
                    <th className="py-2 font-normal">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.map((entry) => (
                    <tr key={entry.id} className="border-t border-border align-top">
                      <td className="whitespace-nowrap py-2 pr-3">{when(entry.at)}</td>
                      <td className="py-2 pr-3">{entry.action}</td>
                      <td className="py-2 pr-3">{entry.target}</td>
                      <td className="py-2 pr-3">{entry.source}</td>
                      <td className="py-2">{entry.allowed ? "OK" : <span className="text-destructive">{entry.reason || "Denied"}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {auditPage > 0 || auditMore ? (
            <div className="flex items-center justify-between gap-3">
              <Button variant="secondary" size="sm" disabled={auditPage === 0 || pendingName === "getAudit"} onClick={() => void loadAudit(auditPage - 1, auditCursors)}>
                Previous
              </Button>
              <span className="text-xs text-muted-foreground">Page {auditPage + 1}</span>
              <Button variant="secondary" size="sm" disabled={!auditMore || pendingName === "getAudit"} onClick={() => void loadAudit(auditPage + 1, auditCursors)}>
                Next
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </Page>
  );
}

function RolesCard({
  settings,
  assignments,
  onSaveDefault,
  onChanged,
}: {
  settings: Settings | null;
  assignments: Assignment[];
  onSaveDefault: (role: string) => void;
  onChanged: () => void;
}) {
  const { pendingName, run } = useAction();
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<User[]>([]);
  const [chosen, setChosen] = useState<User | null>(null);
  const [role, setRole] = useState("developer");
  const roleOptions = (settings?.roles.all || []).map((item) => ({ value: item, label: item }));

  async function search() {
    const response = await run<User[]>("searchUsers", { query }, { key: "searchUsers" });
    if (response.ok) setUsers(response.result || []);
  }

  async function assign(accountId: string, value: string) {
    const response = await run("setUserRole", { accountId, role: value }, { key: `role:${accountId}`, success: "Role saved." });
    if (response.ok) {
      setChosen(null);
      setUsers([]);
      setQuery("");
      onChanged();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Roles</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="max-w-prose text-sm text-muted-foreground">
          Roles decide what people can do in Picolo. 
        </p>
        {settings ? (
          <div className="w-72">
            <Dropdown label="Everyone else" value={settings.roles.defaultRole} onChange={onSaveDefault} options={roleOptions} />
          </div>
        ) : (
          <Loading>Loading roles…</Loading>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <div className="w-72">
            <Field label="Find a person" htmlFor="user-search">
              <Input id="user-search" value={query} placeholder="Name or email" onChange={(event) => setQuery(event.target.value)} />
            </Field>
          </div>
          <Button type="submit" variant="secondary" disabled={query.trim().length < 2} loading={pendingName === "searchUsers"}>
            Search
          </Button>
        </form>
        {users.length ? (
          <div className="flex flex-wrap gap-2">
            {users.map((user) => (
              <Button key={user.accountId} variant={chosen?.accountId === user.accountId ? "default" : "ghost"} onClick={() => setChosen(user)}>
                {user.displayName}
              </Button>
            ))}
          </div>
        ) : null}
        {chosen ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-72">
              <Dropdown label={`Role for ${chosen.displayName}`} value={role} onChange={setRole} options={roleOptions} />
            </div>
            <Button loading={pendingName === `role:${chosen.accountId}`} onClick={() => void assign(chosen.accountId, role)}>
              Assign
            </Button>
          </div>
        ) : null}
        {assignments.length ? (
          <div className="flex flex-col gap-2">
            {assignments.map((item) => (
              <div key={item.accountId} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                <span className="text-sm">{item.displayName}</span>
                <div className="w-56">
                  <Dropdown value={item.role} onChange={(value) => void assign(item.accountId, value)} options={roleOptions} />
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
