import type { ReactNode } from "react";
import { useAuth } from "@/auth";
import { projectList, Shell } from "@/components/Shell";
import { Button, ErrorNote, Loading } from "@/components/ui";
import { api } from "@/lib/api";
import { Link, matchPath, Redirect, useLocation } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { ApiKeysPage } from "@/pages/ApiKeys";
import { AuthPage } from "@/pages/Auth";
import { IncidentDetailPage, IncidentsPage } from "@/pages/Incidents";
import { PoliciesPage } from "@/pages/Policies";
import { ProjectsPage } from "@/pages/Projects";
import { TraceDetailPage } from "@/pages/TraceDetail";
import { TracesPage } from "@/pages/Traces";

type Page = (params: Record<string, string>) => ReactNode;

const PROJECT_ROUTES: [string, Page][] = [
  ["/p/:projectId/traces", (p) => <TracesPage projectId={p.projectId ?? ""} />],
  [
    "/p/:projectId/traces/:traceId",
    (p) => (
      <TraceDetailPage key={p.traceId} projectId={p.projectId ?? ""} traceId={p.traceId ?? ""} />
    ),
  ],
  ["/p/:projectId/incidents", (p) => <IncidentsPage projectId={p.projectId ?? ""} />],
  [
    "/p/:projectId/incidents/:incidentId",
    (p) => <IncidentDetailPage projectId={p.projectId ?? ""} incidentId={p.incidentId ?? ""} />,
  ],
  ["/p/:projectId/policies", (p) => <PoliciesPage projectId={p.projectId ?? ""} />],
  ["/p/:projectId/keys", (p) => <ApiKeysPage projectId={p.projectId ?? ""} />],
];

export function App() {
  const auth = useAuth();
  const { path } = useLocation();
  const publicPage = path === "/login" || path === "/signup";

  if (auth.state === "checking")
    return (
      <Centered>
        <Loading label="Checking your session" />
      </Centered>
    );
  if (auth.state === "unreachable") {
    return (
      <Centered>
        <ErrorNote error={auth.error} onRetry={auth.retry} />
      </Centered>
    );
  }
  if (auth.state === "signed-out") {
    if (path === "/signup") return <AuthPage mode="signup" />;
    if (path === "/login") return <AuthPage mode="login" />;
    return <Redirect to="/login" />;
  }
  if (publicPage || path === "/") return <Home />;
  if (path === "/projects") return <ProjectsPage />;

  for (const [pattern, page] of PROJECT_ROUTES) {
    const params = matchPath(pattern, path);
    if (params?.projectId) {
      return <Shell projectId={params.projectId}>{page(params)}</Shell>;
    }
  }
  const projectRoot = matchPath("/p/:projectId", path);
  if (projectRoot?.projectId) return <Redirect to={`/p/${projectRoot.projectId}/traces`} />;
  return <NotFound />;
}

/** Signed in at "/": go to the first project, or create one. */
function Home() {
  const projects = useResource("projects", (signal) =>
    api.get("/api/projects", projectList, signal),
  );
  if (projects.state === "loading")
    return (
      <Centered>
        <Loading />
      </Centered>
    );
  if (projects.state === "error") {
    return (
      <Centered>
        <ErrorNote error={projects.error} onRetry={projects.reload} />
      </Centered>
    );
  }
  const first = projects.data.data[0];
  return <Redirect to={first ? `/p/${first.id}/traces` : "/projects"} />;
}

function NotFound() {
  return (
    <Centered>
      <h1 className="font-bold text-[28px]">There's nothing at this address</h1>
      <p className="mt-2 text-graphite">The link may be wrong, or the page may have moved.</p>
      <Link to="/">
        <Button variant="primary" className="mt-6" tabIndex={-1}>
          Go to your projects
        </Button>
      </Link>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6">
      {children}
    </main>
  );
}
