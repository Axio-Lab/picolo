import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useToast } from "./components/ui/toaster";
import { callForge } from "./lib/forge";

export type Project = {
  key: string;
  name: string;
  projectTypeKey: string;
};

export type Capability = "read" | "write" | "build" | "admin";

export type Session = {
  accountId: string;
  displayName: string;
  role: string;
  caps: Capability[];
  aiConfigured: boolean;
  siteUrl: string;
};

type PicoloContextValue = {
  projects: Project[];
  project: Project | null;
  projectKey: string;
  setProjectKey: (key: string) => void;
  issueKey: string;
  setIssueKey: (key: string) => void;
  session: Session | null;
  refreshSession: () => Promise<void>;
  can: (cap: Capability) => boolean;
  loading: boolean;
};

const PicoloContext = createContext<PicoloContextValue | null>(null);
const PROJECT_MEMORY = "picolo:project";

export function PicoloProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectKey, setProjectKeyState] = useState("");
  const [issueKey, setIssueKey] = useState("");
  const { toast } = useToast();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  async function refreshSession() {
    const response = await callForge<Session>("getSession");
    if (response.ok && response.result) setSession(response.result);
  }

  function setProjectKey(key: string) {
    setProjectKeyState(key);
    try {
      window.localStorage.setItem(PROJECT_MEMORY, key);
    } catch {
      // storage can be blocked in the iframe
    }
