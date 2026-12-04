// The app shell (docs/SPEC.md "v2: Projects › Frontend routes", docs/specs/14 §5.3): which pages belong to one
// project, which frame a page gets, the sidebar's places, the sections of the account, site admin and project
// settings shells, what waits for a site admin, and document titles built from a page's crumbs. Pure except the
// sidebar mode's load and save, which touch localStorage inside try/catch.
import type { Me } from "../api";
import { isSiteAdmin, projectFromPath, projectPath, roleIn } from "./projects";
import { scopeKey } from "./scope";

/** Pages about one project: its own pages (`/p/<slug>/...`), its runs', samples' and studies' pages and their
 * report views and pages.
 * Everywhere else (the projects page, inbox, account settings, site admin, transcript compare) the sidebar
 * shows the current project with no place marked, or "Projects". */
export function inProjectScope(pathname: string): boolean {
  return /^\/(p|runs|samples|studies|pages)\/./.test(pathname);
}

export interface ShellScope {
  /** The project the sidebar shows (its switcher, places and pinned runs); undefined: "Projects". */
  project?: string;
  /** Not known yet (a run's, sample's or study's page still loading): placeholders, never another project's
   * places. */
  pending: boolean;
  /** Outside any project's scope, the project the sidebar keeps (the inbox, settings, the guide and transcript
   * compare): the current project, with no place marked, so opening the Inbox does not take the places away. */
  sticky?: string;
}

/** Pages whose sidebar keeps the current project's places (none marked). */
const STICKY = /^\/(inbox|compare)\/?$|^\/(settings|guide)(\/|$)/;

/**
 * The project of the page in view, for the sidebar: the one `/p/<slug>/...` names when the caller is in it;
 * on a run's, sample's or study's page the one it belongs to (`known`, from `lib/scope.ts`: undefined until the
 * page has read it, null when it could not); on the inbox, settings, the guide and `/compare` the `current`
 * project (`useCurrentProject()`) as `sticky`; nothing elsewhere.
 */
export function shellScope(pathname: string, me: Me | undefined, known: string | null | undefined, current?: string): ShellScope {
  if (!inProjectScope(pathname)) {
    return STICKY.test(pathname) && current && roleIn(me, current) ? { pending: false, sticky: current } : { pending: false };
  }
  if (!me) return { pending: true };
  if (pathname.startsWith("/p/")) {
    const slug = projectFromPath(pathname);
    return { project: roleIn(me, slug) ? slug : undefined, pending: false };
  }
  // an address under /runs, /samples or /studies that is no run's, sample's or study's page (the not-found page,
  // a study's review pages)
  if (!scopeKey(pathname)) return { pending: false };
  if (known === undefined) return { pending: true };
  return { project: known && roleIn(me, known) ? known : undefined, pending: false };
}

const FOCUSED_PATHS = new Set(["/oauth/consent", "/projects/new"]);

/** Which frame a page has: the app's (sidebar, side panel), the focused one (the brand, the theme and the
 * person's menu around one centred column) or the review layout (no sidebar, no panel, no agents: blind review
 * and the judge audit's item, spec 17 draws their header). */
export type ShellLayout = "app" | "focused" | "review";

const REVIEW_PATHS = [/^\/studies\/[^/]+\/review(\/samples\/[^/]+)?\/?$/, /^\/p\/[^/]+\/review\/[^/]+\/[^/]+\/?$/];

export function shellLayout(pathname: string, me: Me | undefined): ShellLayout {
  if (REVIEW_PATHS.some((re) => re.test(pathname))) return "review";
  if (FOCUSED_PATHS.has(pathname) || (pathname === "/" && !!me && !me.projects.length)) return "focused";
  return "app";
}

/**
 * Pages in the focused shell: an app asking for access, a project request, and the welcome page of someone who
 * is in no project yet. `/setup` has a focused shell of its own (it works before anyone can sign in).
 */
export function isFocusedPage(pathname: string, me: Me | undefined): boolean {
  return shellLayout(pathname, me) === "focused";
}

/** Reading pages (a sample, transcript compare, a report and a page): the sidebar starts as the rail and the sky
 * stays still. `/pages/new` and a page's editor are not. */
export function isReadingPage(pathname: string): boolean {
  return /^\/samples\/[^/]+\/?$|^\/compare\/?$|^\/runs\/[^/]+\/reports(\/|$)/.test(pathname) || (/^\/pages\/[^/]+\/?$/.test(pathname) && !/^\/pages\/new\/?$/.test(pathname));
}

/** The sidebar's places: six, less Studies and Interventions in a project that has none (a plain Inspect one). */
export type PlaceId = "home" | "studies" | "runs" | "interventions" | "highlights" | "agents";

export interface Place {
  id: PlaceId;
  label: string;
  icon: "home" | "flask" | "grid" | "swap" | "highlighter" | "orbit";
  to: string;
  /** Shown at the right when given (studies and agents hide 0). */
  count?: number;
}

/** What the places count (`/shell`'s `counts`); unknown while it loads or when it failed. */
export interface PlaceCounts {
  studies: number;
  runs: number;
  agents: number;
  /** Interventions recorded in the project's runs (orbit_audit); absent from an older server. */
  interventions?: number;
}

/**
 * The places of project `slug`. Studies and Interventions are framework places (L2 studies, orbit_audit's
 * ops): once the counts say the project has none they are left out, so an Inspect project's sidebar holds only
 * what it can show. While the counts load every place is listed.
 */
export function places(slug: string, counts?: PlaceCounts): Place[] {
  const hidden = new Set<PlaceId>([...(counts && counts.studies === 0 ? ["studies" as const] : []), ...(counts?.interventions === 0 ? ["interventions" as const] : [])]);
  return ([
    { id: "home", label: "Home", icon: "home", to: projectPath(slug) },
    { id: "studies", label: "Studies", icon: "flask", to: projectPath(slug, "/studies"), count: counts?.studies || undefined },
    { id: "runs", label: "Runs", icon: "grid", to: projectPath(slug, "/runs"), count: counts?.runs },
    { id: "interventions", label: "Interventions", icon: "swap", to: projectPath(slug, "/interventions") },
    { id: "highlights", label: "Highlights", icon: "highlighter", to: projectPath(slug, "/highlights") },
    { id: "agents", label: "Agents", icon: "orbit", to: projectPath(slug, "/agents"), count: counts?.agents || undefined },
  ] satisfies Place[]).filter((p) => !hidden.has(p.id));
}

/** The place `pathname` is in, in a project's scope: Runs also on a run's and a sample's page and on a judge
 * audit's page, Studies on a study's page, and on a report view or a page the place of its run or study.
 * Undefined on a project page that is no place (settings, search) and outside a project's scope. */
export function activePlace(pathname: string): PlaceId | undefined {
  const path = pathname.replace(/\/+$/, "") || "/";
  // a report view and a page: the place of the run or study they belong to (lib/scope.ts)
  if (/^\/(runs\/[^/]+\/reports|pages)\//.test(path)) {
    const parent = scopeKey(pathname);
    return parent?.startsWith("study:") ? "studies" : parent?.startsWith("run:") ? "runs" : undefined;
  }
  if (/^\/(runs|samples)\//.test(path)) return "runs";
  if (/^\/studies\/[^/]+$/.test(path)) return "studies";
  const rest = /^\/p\/[^/]+(\/.*)?$/.exec(path);
  if (!rest) return undefined;
  const sub = rest[1] ?? "";
  if (sub === "") return "home";
  if (sub === "/studies") return "studies";
  if (sub === "/runs" || /^\/review\/[^/]+$/.test(sub)) return "runs";
  if (sub === "/interventions") return "interventions";
  if (sub === "/highlights") return "highlights";
  if (sub === "/agents" || sub.startsWith("/agents/")) return "agents";
  return undefined;
}

/** The sidebar's choice above 1100px, per kind of page (`cosmos.sidebar`): the rail or the wide sidebar. */
export type SidebarMode = "rail" | "wide";
export interface SidebarModes {
  reading: SidebarMode;
  other: SidebarMode;
}
const SIDEBAR_KEY = "cosmos.sidebar";
export const SIDEBAR_DEFAULTS: SidebarModes = { reading: "rail", other: "wide" };

/** The stored choice, read field by field (anything missing or unreadable is the default). */
export function parseSidebarModes(text: string | null): SidebarModes {
  let stored: unknown = null;
  try {
    stored = text ? JSON.parse(text) : null;
  } catch {
    stored = null;
  }
  const pick = (key: keyof SidebarModes): SidebarMode => {
    const value = stored && typeof stored === "object" ? (stored as Record<string, unknown>)[key] : undefined;
    return value === "rail" || value === "wide" ? value : SIDEBAR_DEFAULTS[key];
  };
  return { reading: pick("reading"), other: pick("other") };
}

export function loadSidebarModes(): SidebarModes {
  try {
    return parseSidebarModes(window.localStorage.getItem(SIDEBAR_KEY));
  } catch {
    return SIDEBAR_DEFAULTS;
  }
}

export function saveSidebarModes(modes: SidebarModes): void {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, JSON.stringify(modes));
  } catch {
    // storage blocked: the choice lasts for this page only
  }
}

export interface Attention {
  /** Project requests waiting for a decision. */
  requests: number;
  /** Feedback reports nobody has looked at. */
  reports: number;
  total: number;
}

/** What waits for a site admin (from `/api/me`); nothing for everyone else. */
export function adminAttention(me: Me | undefined): Attention {
  if (!isSiteAdmin(me)) return { requests: 0, reports: 0, total: 0 };
  const requests = me?.pending_requests ?? 0;
  const reports = me?.new_feedback ?? 0;
  return { requests, reports, total: requests + reports };
}

/** What waits, one part per kind with the site admin section it is in: the bell's "Needs attention" row and
 * the Overview's callout show these as links. */
export function attentionParts({ requests, reports }: Attention): { text: string; to: string }[] {
  return [
    ...(requests ? [{ text: `${requests} project request${requests === 1 ? "" : "s"}`, to: "/admin/projects" }] : []),
    ...(reports ? [{ text: `${reports} new feedback report${reports === 1 ? "" : "s"}`, to: "/admin/feedback" }] : []),
  ];
}

/** "2 project requests · 1 new feedback report": what waits, in words (empty when nothing does). */
export function attentionText(attention: Attention): string {
  return attentionParts(attention)
    .map((p) => p.text)
    .join(" · ");
}

/** One section of a shell's section nav (the kit's `SectionNavItem`). */
export interface Section {
  to: string;
  label: string;
  count?: number;
  group?: string;
  end?: boolean;
  also?: string[];
  /** The count waits on someone's action (a solid accent count). */
  alert?: boolean;
}

/** The account shell (`/settings/*`). Connecting an app is a step of Connected apps, so it keeps that item. */
export const ACCOUNT_SECTIONS: Section[] = [
  { to: "/settings/notifications", label: "Notifications" },
  { to: "/settings/connected-apps", label: "Connected apps", also: ["/settings/agents/connect"] },
  { to: "/settings/tokens", label: "API tokens" },
  { to: "/settings/feedback", label: "My feedback" },
];

/** The site admin shell (`/admin/*`); the GitHub App's page (`/github/setup`) is the App's own, outside it. */
export function adminSections(attention: Attention): Section[] {
  return [
    { to: "/admin", label: "Overview", end: true },
    { to: "/admin/users", label: "Users" },
    // the counts wait on a site admin: requests to decide, new reports to triage; a report's own page
    // (`/admin/feedback/:id`) keeps Feedback open by its prefix, the phone select included
    { to: "/admin/projects", label: "Projects & requests", count: attention.requests || undefined, alert: true },
    { to: "/admin/feedback", label: "Feedback", count: attention.reports || undefined, alert: true },
    { to: "/admin/server", label: "Server" },
    { to: "/github/setup", label: "GitHub App" },
  ];
}

export const SETTINGS_TABS = ["general", "members", "repos", "storage", "health", "tags", "sharing", "agents"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

/** Each project settings section: its group, its label (also the page's title) and its path segment. */
export const SETTINGS_SECTIONS: { id: SettingsTab; group: string; label: string }[] = [
  { id: "general", group: "Project", label: "General" },
  { id: "members", group: "Project", label: "Members" },
  { id: "repos", group: "Data", label: "Repositories & CI" },
  { id: "storage", group: "Data", label: "Storage" },
  { id: "health", group: "Review", label: "Health rules" },
  { id: "tags", group: "Review", label: "Highlight tags" },
  { id: "sharing", group: "Review", label: "Sharing" },
  { id: "agents", group: "Automation", label: "Agents" },
];

/** The settings section a URL segment names (`/p/<slug>/settings/<tab>`); General when it names none. */
export function settingsTab(wanted: string | undefined): SettingsTab {
  return (SETTINGS_TABS as readonly string[]).includes(wanted ?? "") ? (wanted as SettingsTab) : "general";
}

export function settingsPath(slug: string, tab: SettingsTab): string {
  return projectPath(slug, tab === "general" ? "/settings" : `/settings/${tab}`);
}

/** The project settings shell's sections, in their groups; `repos` counts the linked repositories. `general`:
 * another path that opens General (`/settings/general`, an unknown section), so General stays marked there. */
export function settingsSections(slug: string, counts: { repos?: number } = {}, general?: string): Section[] {
  return SETTINGS_SECTIONS.map((s) => ({
    // Agents is a place of its own (the sidebar's): its entry here goes there and stays marked on its old path
    to: s.id === "agents" ? projectPath(slug, "/agents") : settingsPath(slug, s.id),
    label: s.label,
    group: s.group,
    end: s.id === "general" ? true : undefined,
    also: s.id === "general" && general ? [general] : s.id === "agents" ? [settingsPath(slug, "agents")] : undefined,
    count: s.id === "repos" ? counts.repos : undefined,
  }));
}

/** A level of where a page sits, as its document title reads it: a crumb (its label when that is text, else its
 * `title`; `title: false` leaves it out) or plain text. */
export type TitlePart = string | { label?: unknown; to?: string; title?: string | false } | null | undefined | false;

function partText(part: TitlePart): string {
  if (!part) return "";
  if (typeof part === "string") return part;
  if (part.title === false) return "";
  return part.title ?? (typeof part.label === "string" ? part.label : "");
}

/**
 * A page's document title: its own name, then its crumbs from the nearest to the farthest, then "cosmos",
 * joined with " · " ("release_team / l1 / epoch 1 · detached run · default · cosmos"). Empty parts and a part
 * that repeats the one before it are left out. The server titles link previews the same way (`api/previews.py`).
 */
export function documentTitle(title: string, crumbs: readonly TitlePart[] = []): string {
  const parts: string[] = [];
  for (const part of [title, ...[...crumbs].reverse()]) {
    const text = partText(part).trim();
    if (text && parts[parts.length - 1] !== text) parts.push(text);
  }
  return [...parts, "cosmos"].join(" · ");
}

/** The first crumb of every account settings page, and of every site admin page. */
export const ACCOUNT_CRUMB = { label: "Settings", to: "/settings/notifications" };
export const ADMIN_CRUMB = { label: "Site admin", to: "/admin" };
