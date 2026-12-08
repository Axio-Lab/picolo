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
