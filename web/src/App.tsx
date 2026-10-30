import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { Link, Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";
import { api, type Me } from "./api";
import { Layout } from "./components/Layout";
import { Empty, Loading } from "./components/States";
import { MeContext, ProjectContext, ReloadMeContext, useAsync, useCurrentProject, useDocumentTitle, useEnterProject, useMe } from "./hooks";
import { loadLastProject, pickProject, projectFromPath, projectPath, roleIn, saveLastProject } from "./lib/projects";
import { AdminFeedbackPage } from "./pages/AdminFeedbackPage";
import { AdminPage } from "./pages/AdminPage";
import { AdminProjectsPage } from "./pages/AdminProjectsPage";
import { ConnectAgentPage } from "./pages/ConnectAgentPage";
import { ConnectedAppsPage } from "./pages/ConnectedAppsPage";
import { ConsentPage } from "./pages/ConsentPage";
import { GitHubSetupPage } from "./pages/GitHubSetupPage";
import { HighlightsPage } from "./pages/HighlightsPage";
import { HomePage } from "./pages/HomePage";
import { InboxPage } from "./pages/InboxPage";
import { InterventionsPage } from "./pages/InterventionsPage";
import { MyFeedbackPage } from "./pages/MyFeedbackPage";
import { NotFound } from "./pages/NotFound";
import { NotificationSettingsPage } from "./pages/NotificationSettingsPage";
import { ProjectSettingsPage } from "./pages/ProjectSettingsPage";
import { RequestProjectPage } from "./pages/RequestProjectPage";
import { RunComparePage } from "./pages/RunComparePage";
import { RunPage } from "./pages/RunPage";
import { RunsPage } from "./pages/RunsPage";
import { SamplePage } from "./pages/SamplePage";
import { SearchPage } from "./pages/SearchPage";
import { SetupPage } from "./pages/SetupPage";
import { TokensPage } from "./pages/TokensPage";
import { TranscriptComparePage } from "./pages/TranscriptComparePage";

/** The kit's gallery (`/dev/kit`): only dev and mock builds have the route, so production bundles carry none of it. */
const DevKitPage =
  import.meta.env.DEV || import.meta.env.VITE_MOCK === "1" ? lazy(() => import("./pages/DevKitPage").then((m) => ({ default: m.DevKitPage }))) : null;

/** `/p/:project/*`: only for projects the caller can open (the API would 404 anyway). */
function ProjectGate() {
  const { project = "" } = useParams();
  const me = useMe();
  const role = roleIn(me, project);
  useEnterProject(role ? project : undefined);
  if (!me) return <div className="page"><Loading rows={6} /></div>;
  if (!role) return <ProjectNotFound />;
  return <Outlet />;
}

/** Titled here, not in the gate: the gate's effect runs after its page's (a parent's effects run after its
 * children's), so a title set by the gate would replace the page's own after every navigation into a project. */
function ProjectNotFound() {
  useDocumentTitle("Project not found");
  return (
    <div className="page page-narrow">
      <Empty title="Project not found.">
        <p>It does not exist, or you are not a member. A project admin can invite you.</p>
        <p>
          <Link to="/">See your projects</Link>
        </p>
      </Empty>
    </div>
  );
}

/** `/interventions`, `/search` and `/highlights` without a project: the current project's page, same query. */
function ToCurrentProject({ page }: { page: "interventions" | "search" | "highlights" }) {
  const me = useMe();
  const location = useLocation();
  const { slug } = useCurrentProject();
  if (!me) return <div className="page"><Loading rows={6} /></div>;
  if (!slug) return <Navigate to="/" replace />;
  return <Navigate to={projectPath(slug, `/${page}${location.search}`)} replace />;
}

/** `/setup` stands alone: it works before anyone can sign in, so it never asks for `/api/me` (whose 401
 * would send the browser to the sign-in it is setting up). */
export function App() {
  const { pathname } = useLocation();
  return pathname === "/setup" ? <SetupPage /> : <SignedInApp />;
}

function SignedInApp() {
  const initial = useAsync(() => api.me(), []);
  const [fresh, setFresh] = useState<Me>();
  const me = fresh ?? initial.data;
  const reloadMe = useCallback(() => api.me().then(setFresh, () => undefined), []);
  const location = useLocation();
  const [last, setLast] = useState(loadLastProject);
  const enter = useCallback((slug: string) => {
    setLast((prev) => (prev === slug ? prev : slug));
    saveLastProject(slug);
  }, []);
  const inPath = projectFromPath(location.pathname);
  const slug = me ? (roleIn(me, inPath) ? inPath : pickProject(me.projects, last)?.slug) : (inPath ?? last ?? undefined);
  const project = useMemo(() => ({ slug, enter }), [slug, enter]);
  return (
    <MeContext.Provider value={me}>
      <ReloadMeContext.Provider value={reloadMe}>
        <ProjectContext.Provider value={project}>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<HomePage />} />
              <Route path="p/:project" element={<ProjectGate />}>
                <Route index element={<RunsPage />} />
                <Route path="interventions" element={<InterventionsPage />} />
                <Route path="search" element={<SearchPage />} />
                <Route path="highlights" element={<HighlightsPage />} />
                <Route path="settings" element={<ProjectSettingsPage />} />
                <Route path="settings/:tab" element={<ProjectSettingsPage />} />
              </Route>
              <Route path="projects/new" element={<RequestProjectPage />} />
              <Route path="github/setup" element={<GitHubSetupPage />} />
              <Route path="runs/:slug" element={<RunPage />} />
              <Route path="runs/:slug/compare" element={<RunComparePage />} />
              <Route path="samples/:id" element={<SamplePage />} />
              <Route path="compare" element={<TranscriptComparePage />} />
              <Route path="interventions" element={<ToCurrentProject page="interventions" />} />
              <Route path="search" element={<ToCurrentProject page="search" />} />
              <Route path="highlights" element={<ToCurrentProject page="highlights" />} />
              <Route path="inbox" element={<InboxPage />} />
              <Route path="settings/notifications" element={<NotificationSettingsPage />} />
              <Route path="settings/tokens" element={<TokensPage />} />
              <Route path="settings/agents/connect" element={<ConnectAgentPage />} />
              <Route path="settings/connected-apps" element={<ConnectedAppsPage />} />
              <Route path="oauth/consent" element={<ConsentPage />} />
              <Route path="settings/feedback" element={<MyFeedbackPage />} />
              <Route path="admin" element={<AdminPage />} />
              <Route path="admin/projects" element={<AdminProjectsPage />} />
              <Route path="admin/feedback" element={<AdminFeedbackPage />} />
              <Route path="admin/feedback/:id" element={<AdminFeedbackPage />} />
              {DevKitPage ? (
                <Route
                  path="dev/kit"
                  element={
                    <Suspense fallback={<div className="page"><Loading rows={6} /></div>}>
                      <DevKitPage />
                    </Suspense>
                  }
                />
              ) : null}
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </ProjectContext.Provider>
      </ReloadMeContext.Provider>
    </MeContext.Provider>
  );
}
