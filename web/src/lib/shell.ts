// The app shell (docs/SPEC.md "v2: UI refresh", "Shell and pages"): which pages belong to one project, which
// get the focused shell, the sections of the account, site admin and project settings shells, what waits for
// a site admin, and document titles built from a page's crumbs. Pure.
import type { Me } from "../api";
import { isSiteAdmin, projectFromPath, projectPath, roleIn } from "./projects";
import { scopeKey } from "./scope";

/** Pages about one project: its own pages (`/p/<slug>/...`) and its runs' and samples' pages. Everywhere else
 * (home, inbox, account settings, site admin, transcript compare) the shell shows "All projects". */
export function inProjectScope(pathname: string): boolean {
  return /^\/(p|runs|samples)\/./.test(pathname);
}

export interface ShellScope {
  /** The project the header shows (its switcher, pages and search); undefined: "All projects". */
  project?: string;
  /** Not known yet (a run's or sample's page still loading): a placeholder, never another project's header. */
  pending: boolean;
}

/**
 * The project of the page in view, for the header: the one `/p/<slug>/...` names when the caller is in it;
 * on a run's or sample's page the one it belongs to (`known`, from `lib/scope.ts`: undefined until the page
 * has read it, null when it could not); nothing elsewhere. Never the project opened last.
 */
export function shellScope(pathname: string, me: Me | undefined, known: string | null | undefined): ShellScope {
  if (!inProjectScope(pathname)) return { pending: false };
  if (!me) return { pending: true };
  if (pathname.startsWith("/p/")) {
    const slug = projectFromPath(pathname);
    return { project: roleIn(me, slug) ? slug : undefined, pending: false };
  }
  // an address under /runs or /samples that is no run's or sample's page (the not-found page)
  if (!scopeKey(pathname)) return { pending: false };
  if (known === undefined) return { pending: true };
  return { project: known && roleIn(me, known) ? known : undefined, pending: false };
}

const FOCUSED_PATHS = new Set(["/oauth/consent", "/projects/new"]);

/**
 * Pages in the focused shell (the brand, the theme and the person's menu around one centred column): an app
 * asking for access, a project request, and the welcome page of someone who is in no project yet. `/setup`
 * has a focused shell of its own (it works before anyone can sign in).
 */
export function isFocusedPage(pathname: string, me: Me | undefined): boolean {
  return FOCUSED_PATHS.has(pathname) || (pathname === "/" && !!me && !me.projects.length);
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
    to: settingsPath(slug, s.id),
    label: s.label,
    group: s.group,
    end: s.id === "general" ? true : undefined,
    also: s.id === "general" && general ? [general] : undefined,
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
