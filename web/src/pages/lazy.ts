// The route pages, each loaded the first time it is shown, so the first visit downloads only the shell and
// the page it opens (a share link's viewer, one transcript). The app's routes (App.tsx) and the shared link's
// (SharedApp.tsx) both take their pages from here: a page imported directly anywhere else would be in the
// first download again. Layout's outlet (components/ErrorBoundary.tsx `PageOutlet`) shows the loading rows
// while a page's code arrives and the "new version" notice when it cannot.
import { lazy } from "react";

export const AdminFeedbackPage = lazy(() => import("./AdminFeedbackPage").then((m) => ({ default: m.AdminFeedbackPage })));
export const AdminPage = lazy(() => import("./AdminPage").then((m) => ({ default: m.AdminPage })));
export const AdminUsersPage = lazy(() => import("./AdminPage").then((m) => ({ default: m.AdminUsersPage })));
export const AdminProjectsPage = lazy(() => import("./AdminProjectsPage").then((m) => ({ default: m.AdminProjectsPage })));
export const AddAgentPage = lazy(() => import("./agents/AddAgentPage").then((m) => ({ default: m.AddAgentPage })));
export const AgentPage = lazy(() => import("./agents/AgentPage").then((m) => ({ default: m.AgentPage })));
export const AgentsPage = lazy(() => import("./agents/AgentsPage").then((m) => ({ default: m.AgentsPage })));
export const ConnectAgentPage = lazy(() => import("./ConnectAgentPage").then((m) => ({ default: m.ConnectAgentPage })));
export const ConnectedAppsPage = lazy(() => import("./ConnectedAppsPage").then((m) => ({ default: m.ConnectedAppsPage })));
export const ConsentPage = lazy(() => import("./ConsentPage").then((m) => ({ default: m.ConsentPage })));
export const GitHubSetupPage = lazy(() => import("./GitHubSetupPage").then((m) => ({ default: m.GitHubSetupPage })));
export const GuideAgentsPage = lazy(() => import("./GuideAgentsPage").then((m) => ({ default: m.GuideAgentsPage })));
export const GuideGlossaryPage = lazy(() => import("./GuideGlossaryPage").then((m) => ({ default: m.GuideGlossaryPage })));
export const GuidePage = lazy(() => import("./GuidePage").then((m) => ({ default: m.GuidePage })));
export const HighlightsPage = lazy(() => import("./HighlightsPage").then((m) => ({ default: m.HighlightsPage })));
export const HomePage = lazy(() => import("./HomePage").then((m) => ({ default: m.HomePage })));
export const InboxPage = lazy(() => import("./InboxPage").then((m) => ({ default: m.InboxPage })));
export const InterventionsPage = lazy(() => import("./InterventionsPage").then((m) => ({ default: m.InterventionsPage })));
export const JudgeAuditItemPage = lazy(() => import("./JudgeAuditPage").then((m) => ({ default: m.JudgeAuditItemPage })));
export const JudgeAuditPage = lazy(() => import("./JudgeAuditPage").then((m) => ({ default: m.JudgeAuditPage })));
export const MyFeedbackPage = lazy(() => import("./MyFeedbackPage").then((m) => ({ default: m.MyFeedbackPage })));
export const NotFound = lazy(() => import("./NotFound").then((m) => ({ default: m.NotFound })));
export const NotificationSettingsPage = lazy(() => import("./NotificationSettingsPage").then((m) => ({ default: m.NotificationSettingsPage })));
export const PageEditor = lazy(() => import("./PageEditor").then((m) => ({ default: m.PageEditor })));
export const ProjectSettingsPage = lazy(() => import("./ProjectSettingsPage").then((m) => ({ default: m.ProjectSettingsPage })));
export const ProjectsPage = lazy(() => import("./ProjectsPage").then((m) => ({ default: m.ProjectsPage })));
export const ReportPage = lazy(() => import("./ReportPage").then((m) => ({ default: m.ReportPage })));
export const RequestProjectPage = lazy(() => import("./RequestProjectPage").then((m) => ({ default: m.RequestProjectPage })));
export const RunComparePage = lazy(() => import("./RunComparePage").then((m) => ({ default: m.RunComparePage })));
export const RunPage = lazy(() => import("./RunPage").then((m) => ({ default: m.RunPage })));
export const StudiesPage = lazy(() => import("./StudiesPage").then((m) => ({ default: m.StudiesPage })));
export const StudyPage = lazy(() => import("./StudyPage").then((m) => ({ default: m.StudyPage })));
export const StudyReviewFramePage = lazy(() => import("./StudyReviewFramePage").then((m) => ({ default: m.StudyReviewFramePage })));
export const StudyReviewPage = lazy(() => import("./StudyReviewPage").then((m) => ({ default: m.StudyReviewPage })));
export const RunsPage = lazy(() => import("./RunsPage").then((m) => ({ default: m.RunsPage })));
export const SamplePage = lazy(() => import("./SamplePage").then((m) => ({ default: m.SamplePage })));
export const SearchPage = lazy(() => import("./SearchPage").then((m) => ({ default: m.SearchPage })));
export const AdminServerPage = lazy(() => import("./SetupPage").then((m) => ({ default: m.AdminServerPage })));
export const SetupPage = lazy(() => import("./SetupPage").then((m) => ({ default: m.SetupPage })));
export const TokensPage = lazy(() => import("./TokensPage").then((m) => ({ default: m.TokensPage })));
export const TranscriptComparePage = lazy(() => import("./TranscriptComparePage").then((m) => ({ default: m.TranscriptComparePage })));
