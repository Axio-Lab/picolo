import { NavLink, Outlet } from "react-router-dom";
import { usePicolo, type Project } from "../context";
import { cn } from "../lib/utils";
import { Spinner } from "./ui/spinner";
import { Dropdown } from "./ui/dropdown";
import { PicoloMark } from "./ui/picolo-mark";

const routes = [
  { to: "/", label: "Home", end: true },
  { to: "/quality", label: "Quality" },
  { to: "/automate", label: "Automate" },
  { to: "/intelligence", label: "Intelligence" },
  { to: "/insights", label: "Insights" },
  { to: "/agents", label: "Agents" },
  { to: "/admin", label: "Admin", adminOnly: true },
];

export function Shell() {
  const { projects, projectKey, setProjectKey, issueKey, setIssueKey, session, loading, can } = usePicolo();

  return (
    <div className="flex h-full min-h-screen flex-col md:flex-row">
      <aside className="flex w-full shrink-0 flex-col gap-4 border-b border-border bg-secondary px-4 py-4 md:h-screen md:w-72 md:border-b-0 md:border-r">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <PicoloMark className="h-8 w-8 shrink-0" />
            <p className="text-sm font-medium">Picolo</p>
          </div>
          <p className="text-xs text-muted-foreground">AI operator for teams that lives in Jira.</p>
        </div>
        <nav className="flex flex-wrap gap-1 md:flex-col md:flex-nowrap" aria-label="Picolo">
          {routes.filter((route) => !route.adminOnly || can("admin")).map((route) => (
            <NavLink
              key={route.to}
              to={route.to}
              end={route.end}
              className={({ isActive }) =>
                cn(
                  "rounded-md px-3 py-2 text-left text-sm whitespace-nowrap",
                  isActive ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-accent",
                )
              }
            >
              {route.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="relative z-20 flex flex-col gap-3 border-b border-border px-4 py-3 md:flex-row md:flex-wrap md:items-end md:px-6">
          <ProjectMenu projects={projects} projectKey={projectKey} loading={loading} onChange={setProjectKey} />
          <label className="flex w-full flex-col gap-1 text-sm md:w-48 md:shrink-0">
            Work item
            <input
              className="h-11 rounded-md border border-input bg-background px-3 placeholder:text-muted-foreground"
              value={issueKey}
              onChange={(event) => setIssueKey(event.target.value.toUpperCase())}
              placeholder="Optional"
              aria-label="Work item"
            />
          </label>
          <p className="flex items-center gap-2 text-sm text-muted-foreground md:pb-2">
            {loading ? <Spinner /> : null}
            {loading
              ? "Loading site"
              : session
                ? `${session.displayName} · ${session.role} · AI ${session.aiConfigured ? "on" : "off"}`
                : "Not signed in"}
          </p>
        </header>
        <main className="flex-1 overflow-auto px-4 py-6 md:px-6">
          <div className="mx-auto flex max-w-7xl flex-col gap-6">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

function projectLabel(project: Project) {
  return `${project.key} · ${project.name}${project.projectTypeKey === "service_desk" ? " (service)" : ""}`;
}

function ProjectMenu({
  projects,
  projectKey,
  loading,
  onChange,
}: {
  projects: Project[];
  projectKey: string;
  loading: boolean;
  onChange: (key: string) => void;
}) {
  return (
    <Dropdown
      className="md:w-72 md:shrink-0"
      label="Project"
      value={projectKey}
      loading={loading}
      placeholder="Choose a project"
      options={projects.map((project) => ({ value: project.key, label: projectLabel(project) }))}
      onChange={onChange}
    />
  );
}
