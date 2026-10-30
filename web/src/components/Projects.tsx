import { Link } from "react-router-dom";
import type { ProjectRequest, Role } from "../api";
import { useMe } from "../hooks";
import { formatBytes } from "../lib/format";
import { projectPath, quotaPct, quotaTone } from "../lib/projects";
import { cx } from "./ui/cx";

// Eight hues that are neither amber (30 to 60 degrees) nor in the violet family (235 to 295): those two mean
// authorship. The hash picks one by position, so a project keeps its slot (262, 32 and 288 were moved out of
// those ranges; 262 went to 120, the widest gap left between the others).
const HUES = [222, 120, 158, 84, 340, 196, 12, 312];

function hue(slug: string): number {
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
}

/** A project's initial on a colour derived from its slug, so projects are easy to tell apart. */
export function ProjectAvatar({ slug, name, size = "md", className }: { slug: string; name?: string; size?: "sm" | "md" | "lg"; className?: string }) {
  const letter = (name || slug).trim().charAt(0).toUpperCase() || "?";
  return (
    <span className={cx("project-avatar", `project-avatar-${size}`, className)} style={{ ["--hue" as string]: hue(slug) }} aria-hidden="true">
      {letter}
    </span>
  );
}

const ROLE_HINT: Record<Role, string> = {
  viewer: "Can read runs and comment",
  uploader: "Can upload runs, pin them and comment",
  admin: "Manages the project's settings, members and runs",
};

export function RoleBadge({ role }: { role: Role }) {
  return (
    <span className={`badge role-badge role-${role}`} title={ROLE_HINT[role]}>
      {role}
    </span>
  );
}

const STATUS_LABEL: Record<ProjectRequest["status"], string> = { pending: "waiting for review", approved: "approved", declined: "declined" };

export function RequestStatusBadge({ status }: { status: ProjectRequest["status"] }) {
  return <span className={`badge request-${status}`}>{STATUS_LABEL[status]}</span>;
}

/** Storage used against the quota (or just the bytes when unlimited). */
export function UsageBar({ bytes, quota, compact = false }: { bytes: number; quota: number | null | undefined; compact?: boolean }) {
  const pct = quotaPct(bytes, quota);
  const label = pct === null ? `${formatBytes(bytes)} · no quota` : `${formatBytes(bytes)} of ${formatBytes(quota ?? 0)}`;
  return (
    <div className={`usage${compact ? " usage-compact" : ""}`}>
      {pct !== null ? (
        <div className="usage-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={`Storage: ${label}`}>
          <div className={`usage-fill usage-${quotaTone(pct)}`} style={{ width: `${Math.max(pct, bytes ? 1 : 0)}%` }} />
        </div>
      ) : null}
      <span className="usage-label small muted">{label}</span>
    </div>
  );
}

/** GitHub's repository glyph. */
export function RepoIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className="repo-icon">
      <path
        fill="currentColor"
        d="M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.71 1.71.75.75 0 0 1-1.07 1.05A2.5 2.5 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.71A2.5 2.5 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.09a.25.25 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z"
      />
    </svg>
  );
}

/** "Project / ..." breadcrumb start for pages outside /p/ (runs and samples keep global URLs). */
export function ProjectCrumb({ slug }: { slug: string | undefined }) {
  const me = useMe();
  if (!slug) return null;
  const name = me?.projects.find((p) => p.slug === slug)?.name ?? slug;
  return (
    <>
      <Link to={projectPath(slug)} className="crumb-project">
        <ProjectAvatar slug={slug} name={name} size="sm" />
        {name}
      </Link>
      {" / "}
    </>
  );
}
