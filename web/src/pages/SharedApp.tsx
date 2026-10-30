import { useMemo, type ReactElement } from "react";
import { Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { api, ApiError, type SharedInfo } from "../api";
import { Brand, ThemeToggle } from "../components/Layout";
import { ShortcutsProvider } from "../components/Shortcuts";
import { Loading } from "../components/States";
import { Button, ButtonLink, buttonClass, EmptyState } from "../components/ui";
import { ShareContext, useAsync, useDocumentTitle, useShare, type Share } from "../hooks";
import { formatDate } from "../lib/format";
import { inShareScope, landingPath, shareTargetLabel } from "../lib/share";
import { RunPage } from "./RunPage";
import { SamplePage } from "./SamplePage";

const GONE = "This link is no longer available";

/** The header and banner of a shared page: no navigation, no account, only the theme toggle. */
function SharedLayout() {
  const share = useShare();
  const info = share?.info;
  return (
    <div className="app app-shared">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <div className="topbar-start">
          <span className="brand">
            <Brand />
          </span>
          {info ? (
            <>
              <span className="topbar-slash" aria-hidden="true">
                /
              </span>
              <span className="shared-project clip" title={info.project.name}>
                {info.project.name}
              </span>
            </>
          ) : null}
        </div>
        <span className="push" />
        <div className="topbar-end">
          <ThemeToggle />
        </div>
      </header>
      {info ? <SharedBanner info={info} /> : null}
      <main id="main" className="main" tabIndex={-1}>
        {/* reading keys only: j / k, n / p, [ / ], c (threads with comments) and ? */}
        <ShortcutsProvider shared>
          <Outlet />
        </ShortcutsProvider>
      </main>
    </div>
  );
}

function SharedBanner({ info }: { info: SharedInfo }) {
  return (
    <div className="shared-banner" role="note" aria-label="About this shared page">
      <svg className="shared-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <span className="shared-text">
        {info.shared_by ? (
          <>
            Shared by <strong>{info.shared_by}</strong>
          </>
        ) : (
          "Shared"
        )}
        {" · "}
        {info.expires_at ? (
          <>
            expires <time dateTime={info.expires_at}>{formatDate(info.expires_at)}</time>
          </>
        ) : (
          "does not expire"
        )}
        {" · "}
        <span className="nowrap">read-only</span>
      </span>
      <span className="muted shared-scope">{shareTargetLabel(info.target_type, info.target_id)}</span>
    </div>
  );
}

/** What a link that does not open shows: the same for every reason (expired, revoked, removed, unknown), and
 * the same page as the server's when the link fails before the app loads (api/app.py GONE_PAGE). */
function SharedGone({ error, retry }: { error: Error; retry: () => void }) {
  useDocumentTitle(GONE);
  const busy = error instanceof ApiError && error.status === 429;
  return (
    <div className="page page-reading">
      {busy ? (
        <EmptyState
          variant="page"
          icon="link"
          heading="h1"
          className="shared-gone"
          title="Too many requests through share links."
          action={
            <Button size="sm" onClick={retry}>
              Try again
            </Button>
          }
        >
          Wait a moment, then try again.
        </EmptyState>
      ) : (
        <EmptyState
          variant="page"
          icon="link"
          heading="h1"
          className="shared-gone"
          title={GONE}
          action={
            // the server's page: a member signs in to find it in the project (a full page load, not the app's router)
            <a className={buttonClass({ size: "sm" })} href="/auth/login?next=/">
              Sign in to cosmos
            </a>
          }
        >
          It expired, was revoked, or what it showed was removed. Ask the person who shared it for a new link.
        </EmptyState>
      )}
    </div>
  );
}

/** A path the link does not reach: say so, and lead back to what it shows. */
function OutsideLink() {
  useDocumentTitle("Not part of this link");
  return (
    <div className="page page-reading">
      <EmptyState
        variant="page"
        icon="link"
        heading="h1"
        title="This page is not part of the shared link."
        action={
          <ButtonLink to="/" size="sm">
            Open what was shared
          </ButtonLink>
        }
      >
        The link shows one run, sample or branch, and the pages inside it.
      </EmptyState>
    </div>
  );
}

/** `page` when the link reaches the address (`inShareScope`: another run, another sample or another branch
 * than the link's is outside it), else the page that says so. */
function InScope({ page }: { page: ReactElement }) {
  const share = useShare();
  const { pathname, search } = useLocation();
  return share && inShareScope(share.info, `${pathname}${search}`) ? page : <OutsideLink />;
}

/**
 * The app on `/s/<token>/...` (the router's basename): what one share link shows to anyone holding it, with
 * the run and sample pages in their read-only mode. It never asks who is signed in.
 */
export function SharedApp({ token }: { token: string }) {
  const info = useAsync(() => api.sharedInfo(token), [token]);
  const share = useMemo<Share | null>(() => (info.data ? { token, info: info.data, base: `/s/${token}` } : null), [token, info.data]);
  if (info.error && !info.data) {
    return (
      <ShareContext.Provider value={null}>
        <Routes>
          <Route element={<SharedLayout />}>
            <Route path="*" element={<SharedGone error={info.error} retry={info.reload} />} />
          </Route>
        </Routes>
      </ShareContext.Provider>
    );
  }
  if (!share) {
    return (
      <div className="page">
        <Loading rows={8} />
      </div>
    );
  }
  const landing = landingPath(share.info);
  return (
    <ShareContext.Provider value={share}>
      <Routes>
        <Route element={<SharedLayout />}>
          <Route index element={<Navigate to={landing} replace />} />
          <Route path="runs/:slug" element={<InScope page={<RunPage />} />} />
          <Route path="samples/:id" element={<InScope page={<SamplePage />} />} />
          <Route path="*" element={<OutsideLink />} />
        </Route>
      </Routes>
    </ShareContext.Provider>
  );
}
