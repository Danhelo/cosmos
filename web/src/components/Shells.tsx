// The shells with a section nav (docs/SPEC.md "v2: Projects › Frontend routes", "Shells"): the person's account
// settings (`/settings/*`), site admin (`/admin/*`, and the GitHub App's page for site admins) and a project's
// settings. The nav sits at the left of the page frame and turns into a select on phones (the kit's SectionNav).
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useDocumentTitle, useMe } from "../hooks";
import { GUIDE_SECTIONS } from "../lib/guide";
import { isSiteAdmin } from "../lib/projects";
import { ACCOUNT_SECTIONS, adminAttention, adminSections, type Section } from "../lib/shell";
import { ShellOutlet } from "./ErrorBoundary";
import { useOpenFeedback } from "./Feedback";
import { Loading } from "./States";
import { Avatar, cx, EmptyState, Icon, SectionNav, Skeleton } from "./ui";

/** A page with a section nav at its left; `head` names what the nav belongs to (hidden on phones). `children`
 * (the route's outlet when there are none) go under a ShellOutlet, so the nav stays while a section loads. */
export function ShellFrame({ head, label, sections, wide = false, children }: { head?: ReactNode; label: string; sections: Section[]; wide?: boolean; children?: ReactNode }) {
  const { pathname } = useLocation();
  const openFeedback = useOpenFeedback();
  return (
    <div className="page page-shell">
      <aside className="shell-nav">
        {head ? <div className="shell-nav-head">{head}</div> : null}
        <SectionNav items={sections} label={label} current={pathname} />
      </aside>
      <div className={cx("shell-body", wide && "shell-body-wide")}>
        <ShellOutlet onFeedback={openFeedback}>{children}</ShellOutlet>
      </div>
    </div>
  );
}

/** `/settings/*`: notifications, connected apps (and connecting one), API tokens, the person's feedback. */
export function AccountShell() {
  const me = useMe();
  return (
    <ShellFrame
      label="Account settings"
      sections={ACCOUNT_SECTIONS}
      head={
        me ? (
          <>
            <Avatar kind="user" login={me.login} src={me.avatar_url} size={20} />
            <span>{me.login}</span>
          </>
        ) : (
          <Skeleton variant="text" rows={1} className="shell-nav-skeleton" />
        )
      }
    />
  );
}

/** `/guide/*`: Getting started and Connect an agent, for anyone signed in. */
export function GuideShell() {
  return (
    <ShellFrame
      label="Guide"
      sections={GUIDE_SECTIONS}
      head={
        <>
          <Icon name="help" size={14} />
          <span>Guide</span>
        </>
      }
    />
  );
}

/** `/admin/*`: the server's storage, users, projects and requests, feedback, setup and GitHub App. */
export function AdminShell({ children }: { children?: ReactNode }) {
  const me = useMe();
  const { pathname } = useLocation();
  if (!me) {
    return (
      <div className="page">
        <Loading rows={6} />
      </div>
    );
  }
  if (!isSiteAdmin(me)) return <SiteAdminsOnly />;
  return (
    <ShellFrame
      label="Site admin"
      sections={adminSections(adminAttention(me))}
      // the feedback inbox is a list and a report side by side
      wide={pathname.startsWith("/admin/feedback")}
      head={
        <>
          <Icon name="gear" size={14} />
          <span>Site admin</span>
        </>
      }
    >
      {children}
    </ShellFrame>
  );
}

function SiteAdminsOnly() {
  useDocumentTitle("Site admins only");
  return (
    <div className="page page-reading">
      <EmptyState variant="page" icon="gear" heading="h1" title="Site admins only">
        These pages manage the whole server. A site admin can make you one.
      </EmptyState>
    </div>
  );
}

/** A page that is also a site admin section (the GitHub App's `/github/setup`): in the site admin shell for
 * site admins, a reading page for everyone else. */
export function AdminSectionOrPage({ children }: { children: ReactNode }) {
  const me = useMe();
  if (isSiteAdmin(me)) return <AdminShell>{children}</AdminShell>;
  return <div className="page page-reading">{children}</div>;
}
