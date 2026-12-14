import { type Project, projectSchema } from "@tracelyth/shared";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import { useAuth } from "@/auth";
import { Wordmark } from "@/components/Wordmark";
import { api } from "@/lib/api";
import { Link, navigate, useLocation } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";

export const projectList = z.object({ data: z.array(projectSchema) });

const SECTIONS = [
  { slug: "traces", label: "Traces" },
  { slug: "incidents", label: "Incidents" },
  { slug: "policies", label: "Policies" },
  { slug: "keys", label: "API keys" },
] as const;

export function Shell({ projectId, children }: { projectId: string; children: ReactNode }) {
  const auth = useAuth();
  const { path } = useLocation();
  const projects = useResource("projects", (signal) =>
    api.get("/api/projects", projectList, signal),
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const current = projects.data?.data.find((p) => p.id === projectId);

  return (
    <div className="min-h-screen md:grid md:grid-cols-[232px_1fr]">
      <aside className="border-b bg-surface md:sticky md:top-0 md:h-screen md:border-r md:border-b-0">
        <div className="flex items-center justify-between px-5 py-4 md:block">
          <Link to={`/p/${projectId}/traces`} aria-label="Tracelyth home">
            <Wordmark />
          </Link>
          <button
            type="button"
            className="text-graphite text-sm md:hidden"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
          >
            Menu
          </button>
        </div>
        <div className={cn("px-3 pb-4 md:block", !menuOpen && "hidden")}>
          <ProjectSwitcher projects={projects.data?.data ?? []} current={current} />
          <nav aria-label="Sections" className="mt-5 space-y-0.5">
            {SECTIONS.map((section) => {
              const href = `/p/${projectId}/${section.slug}`;
              const active = path.startsWith(href);
              return (
                <Link
                  key={section.slug}
                  to={href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMenuOpen(false)}
                  className={cn(
                    "block rounded-md px-3 py-2 font-medium text-[15px]",
                    active ? "bg-paper text-ink" : "text-graphite hover:bg-paper hover:text-ink",
                  )}
                >
                  {section.label}
                </Link>
              );
            })}
          </nav>
          {auth.state === "signed-in" && (
            <div className="mt-8 border-t px-3 pt-4 text-sm md:absolute md:right-3 md:bottom-4 md:left-3">
              <p className="truncate text-graphite" title={auth.user.email}>
                {auth.user.email}
              </p>
              <button
                type="button"
                className="mt-1 text-graphite underline-offset-4 hover:text-ink hover:underline"
                onClick={() => void auth.logout().then(() => navigate("/login"))}
              >
                Log out
              </button>
            </div>
          )}
        </div>
      </aside>
      <main className="min-w-0 px-5 py-8 md:px-10">{children}</main>
    </div>
  );
}

function ProjectSwitcher({ projects, current }: { projects: Project[]; current?: Project }) {
  return (
    <label className="block px-3">
      <span className="text-graphite text-sm">Project</span>
      <select
        className="mt-1 block h-9 w-full truncate rounded-md border bg-surface px-2 font-medium text-sm"
        value={current?.id ?? ""}
        onChange={(event) => {
          const value = event.target.value;
          navigate(value === "__new" ? "/projects" : `/p/${value}/traces`);
        }}
      >
        {!current && <option value="">Loading…</option>}
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
        <option value="__new">All projects…</option>
      </select>
    </label>
  );
}
