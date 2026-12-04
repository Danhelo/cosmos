import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";
import { api, type Me } from "./api";
import { Layout } from "./components/Layout";
import { AccountShell, AdminSectionOrPage, AdminShell, GuideShell } from "./components/Shells";
import { Loading } from "./components/States";
import { ButtonLink, EmptyState } from "./components/ui";
import { MeContext, ProjectContext, ReloadMeContext, useAsync, useCurrentProject, useDocumentTitle, useEnterProject, useMe } from "./hooks";
import { loadLastProject, pickProject, projectFromPath, projectPath, roleIn, runsRedirect, saveLastProject } from "./lib/projects";
import { AdminFeedbackPage } from "./pages/AdminFeedbackPage";
import { AdminPage, AdminUsersPage } from "./pages/AdminPage";
import { AdminProjectsPage } from "./pages/AdminProjectsPage";
import { AddAgentPage } from "./pages/agents/AddAgentPage";
import { AgentPage } from "./pages/agents/AgentPage";
import { AgentsPage } from "./pages/agents/AgentsPage";
import { ConnectAgentPage } from "./pages/ConnectAgentPage";
import { ConnectedAppsPage } from "./pages/ConnectedAppsPage";
import { ConsentPage } from "./pages/ConsentPage";
import { GitHubSetupPage } from "./pages/GitHubSetupPage";
import { GuideAgentsPage } from "./pages/GuideAgentsPage";
import { GuideGlossaryPage } from "./pages/GuideGlossaryPage";
import { GuidePage } from "./pages/GuidePage";
import { HighlightsPage } from "./pages/HighlightsPage";
import { HomePage } from "./pages/HomePage";
import { InboxPage } from "./pages/InboxPage";
import { InterventionsPage } from "./pages/InterventionsPage";
import { JudgeAuditItemPage, JudgeAuditPage } from "./pages/JudgeAuditPage";
import { MyFeedbackPage } from "./pages/MyFeedbackPage";
import { NotFound } from "./pages/NotFound";
import { NotificationSettingsPage } from "./pages/NotificationSettingsPage";
import { PageEditor } from "./pages/PageEditor";
import { ProjectSettingsPage } from "./pages/ProjectSettingsPage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { ReportPage } from "./pages/ReportPage";
import { RequestProjectPage } from "./pages/RequestProjectPage";
import { RunComparePage } from "./pages/RunComparePage";
import { RunPage } from "./pages/RunPage";
import { StudiesPage } from "./pages/StudiesPage";
import { StudyPage } from "./pages/StudyPage";
import { StudyReviewFramePage } from "./pages/StudyReviewFramePage";
import { StudyReviewPage } from "./pages/StudyReviewPage";
import { RunsPage } from "./pages/RunsPage";
import { SamplePage } from "./pages/SamplePage";
import { SearchPage } from "./pages/SearchPage";
import { AdminServerPage, SetupPage } from "./pages/SetupPage";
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
    <div className="page page-reading">
      <EmptyState
        variant="page"
        drawing="away"
        heading="h1"
        title="Project not found"
        action={
          <ButtonLink to="/" size="sm">
            Back to your projects
          </ButtonLink>
        }
      >
        It does not exist, or you are not a member.
      </EmptyState>
    </div>
  );
}

/** `/p/:project`: Home, unless the query carries a runs filter (a link from before Home, `/p/x?pr=12`), which goes
 * on to the runs list with the same query. */
function ProjectHome() {
  const { project = "" } = useParams();
  const { search } = useLocation();
  const runs = runsRedirect(project, search);
  return runs ? <Navigate to={runs} replace /> : <HomePage />;
}

/** `/interventions`, `/search`, `/highlights`, `/runs`, `/studies` and `/agents` without a project: the current
 * project's page, same query. */
function ToCurrentProject({ page }: { page: "interventions" | "search" | "highlights" | "runs" | "studies" | "agents" }) {
  const me = useMe();
  const location = useLocation();
  const { slug } = useCurrentProject();
  if (!me) return <div className="page"><Loading rows={6} /></div>;
  if (!slug) return <Navigate to="/" replace />;
  return <Navigate to={projectPath(slug, `/${page}${location.search}`)} replace />;
}

/** `/p/:project/settings/agents`, the agents' old place: the Agents page (spec 15 §5.2). */
function ToAgents() {
  const { project = "" } = useParams();
  return <Navigate to={projectPath(project, "/agents")} replace />;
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
              <Route index element={<ProjectsPage />} />
              <Route path="p/:project" element={<ProjectGate />}>
                <Route index element={<ProjectHome />} />
                <Route path="runs" element={<RunsPage />} />
                <Route path="studies" element={<StudiesPage />} />
                <Route path="agents" element={<AgentsPage />} />
                <Route path="agents/new" element={<AddAgentPage />} />
                <Route path="agents/:handle" element={<AgentPage />} />
                <Route path="settings/agents" element={<ToAgents />} />
                <Route path="interventions" element={<InterventionsPage />} />
                <Route path="search" element={<SearchPage />} />
                <Route path="highlights" element={<HighlightsPage />} />
                <Route path="review/:audit" element={<JudgeAuditPage />} />
                <Route path="review/:audit/:item" element={<JudgeAuditItemPage />} />
                <Route path="settings" element={<ProjectSettingsPage />} />
                <Route path="settings/:tab" element={<ProjectSettingsPage />} />
              </Route>
              <Route path="projects/new" element={<RequestProjectPage />} />
              <Route
                path="github/setup"
                element={
                  <AdminSectionOrPage>
                    <GitHubSetupPage />
                  </AdminSectionOrPage>
                }
              />
              <Route path="runs/:slug" element={<RunPage />} />
              <Route path="studies/:slug" element={<StudyPage />} />
              <Route path="studies/:slug/review" element={<StudyReviewPage />} />
              <Route path="studies/:slug/review/samples/:id" element={<StudyReviewFramePage />} />
              <Route path="runs/:slug/compare" element={<RunComparePage />} />
              <Route path="runs/:slug/reports/*" element={<ReportPage />} />
              <Route path="pages/:id" element={<ReportPage mode="page" />} />
              <Route path="pages/new" element={<PageEditor />} />
              <Route path="pages/:id/edit" element={<PageEditor />} />
              <Route path="samples/:id" element={<SamplePage />} />
              <Route path="compare" element={<TranscriptComparePage />} />
              <Route path="interventions" element={<ToCurrentProject page="interventions" />} />
              <Route path="search" element={<ToCurrentProject page="search" />} />
              <Route path="highlights" element={<ToCurrentProject page="highlights" />} />
              <Route path="runs" element={<ToCurrentProject page="runs" />} />
              <Route path="studies" element={<ToCurrentProject page="studies" />} />
              <Route path="agents" element={<ToCurrentProject page="agents" />} />
              <Route path="inbox" element={<InboxPage />} />
              <Route path="settings" element={<AccountShell />}>
                <Route index element={<Navigate to="/settings/notifications" replace />} />
                <Route path="notifications" element={<NotificationSettingsPage />} />
                <Route path="connected-apps" element={<ConnectedAppsPage />} />
                <Route path="agents/connect" element={<ConnectAgentPage />} />
                <Route path="tokens" element={<TokensPage />} />
                <Route path="feedback" element={<MyFeedbackPage />} />
                <Route path="*" element={<NotFound inShell />} />
              </Route>
              <Route path="guide" element={<GuideShell />}>
                <Route index element={<GuidePage />} />
                <Route path="agents" element={<GuideAgentsPage />} />
                <Route path="glossary" element={<GuideGlossaryPage />} />
                <Route path="*" element={<NotFound inShell />} />
              </Route>
              <Route path="oauth/consent" element={<ConsentPage />} />
              <Route path="admin" element={<AdminShell />}>
                <Route index element={<AdminPage />} />
                <Route path="users" element={<AdminUsersPage />} />
                <Route path="projects" element={<AdminProjectsPage />} />
                <Route path="feedback" element={<AdminFeedbackPage />} />
                <Route path="feedback/:id" element={<AdminFeedbackPage />} />
                <Route path="server" element={<AdminServerPage />} />
                <Route path="*" element={<NotFound inShell />} />
              </Route>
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
