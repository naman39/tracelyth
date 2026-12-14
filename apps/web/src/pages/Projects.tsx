import { projectSchema } from "@tracelyth/shared";
import { type FormEvent, useState } from "react";
import { useAuth } from "@/auth";
import { projectList } from "@/components/Shell";
import { Button, ErrorNote, Field, Loading } from "@/components/ui";
import { Wordmark } from "@/components/Wordmark";
import { ApiError, api } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { Link, navigate } from "@/lib/router";
import { useResource } from "@/lib/use-resource";

export function ProjectsPage() {
  const auth = useAuth();
  const projects = useResource("projects", (signal) =>
    api.get("/api/projects", projectList, signal),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    if (!name) return setError("Give the project a name.");
    setBusy(true);
    setError(null);
    try {
      const project = await api.post("/api/projects", projectSchema, { name });
      navigate(`/p/${project.id}/keys`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't create the project.");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <div className="flex items-center justify-between">
        <Wordmark />
        {auth.state === "signed-in" && (
          <Button variant="quiet" onClick={() => void auth.logout().then(() => navigate("/login"))}>
            Log out
          </Button>
        )}
      </div>
      <h1 className="mt-12 font-bold text-[28px]">Projects</h1>
      <p className="mt-2 text-graphite">
        A project holds one agent's traces, incidents, policies and API keys.
      </p>

      {projects.state === "loading" && <Loading />}
      {projects.state === "error" && <ErrorNote error={projects.error} onRetry={projects.reload} />}
      {projects.state === "ready" && projects.data.data.length > 0 && (
        <ul className="mt-8 divide-y border-y">
          {projects.data.data.map((project) => (
            <li key={project.id}>
              <Link
                to={`/p/${project.id}/traces`}
                className="flex items-baseline justify-between gap-4 py-4 hover:text-cobalt"
              >
                <span className="font-medium text-lg">{project.name}</span>
                <span className="text-graphite text-sm">
                  Created {formatTime(project.created_at)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={create} className="mt-10 rounded-md border bg-surface p-5">
        <h2 className="font-bold text-lg">New project</h2>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start">
          <div className="flex-1">
            <Field
              label="Name"
              name="name"
              maxLength={100}
              placeholder="Support agent"
              error={error ?? undefined}
            />
          </div>
          <Button type="submit" variant="primary" className="sm:mt-7" disabled={busy}>
            Create project
          </Button>
        </div>
      </form>
    </main>
  );
}
