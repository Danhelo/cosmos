import { useMemo, type ReactElement } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, ApiError, type SharedInfo } from "../api";
import { ThemeToggle } from "../components/AccountMenu";
import { PageOutlet } from "../components/ErrorBoundary";
import { ReadingKeys, useReadingMode } from "../components/ReadingMode";
import { Brand } from "../components/Sidebar";
import { ShortcutsProvider } from "../components/Shortcuts";
import { Loading } from "../components/States";
import { Button, ButtonLink, buttonClass, Callout, EmptyState, ToastProvider } from "../components/ui";
import { ShareContext, useAsync, useDocumentTitle, useShare, type Share } from "../hooks";
import { formatDate } from "../lib/format";
import { inShareScope, landingPath, sharedWhat } from "../lib/share";
import { ReportPage, RunPage, SamplePage, StudyPage } from "./lazy";

const GONE = "This link is no longer available";

/** The header and banner of a shared page: no navigation, no account, only the theme toggle. */
function SharedLayout() {
  const share = useShare();
  const info = share?.info;
  const { shown: readingMode } = useReadingMode();
  return (
    <div className="app app-shared" data-reading-mode={readingMode ? "" : undefined}>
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
      <main id="main" className="main" tabIndex={-1}>
        {info ? <SharedBanner info={info} /> : null}
        {/* reading keys only: j / k, Shift+J / K, Esc, n / p, [ / ], 1-5, c (threads with comments), y, f and ? */}
        <ShortcutsProvider shared>
          <ReadingKeys />
          <PageOutlet />
        </ShortcutsProvider>
      </main>
    </div>
  );
}

/** What the page is: an info Callout at the top of the page, with who shared it, until when, and what it shows. */
function SharedBanner({ info }: { info: SharedInfo }) {
  return (
    <div className="shared-banner-wrap" aria-label="About this shared page" role="region">
      <Callout tone="info" icon="link" role="note" className="shared-banner">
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
        <span className="shared-scope">{sharedWhat(info)}</span>
      </Callout>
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
          drawing="away"
          heading="h1"
          className="shared-gone"
          title="Too many requests through share links"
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
          drawing="away"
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
        drawing="away"
        heading="h1"
        title="This page is not part of the shared link"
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
      {/* "Link copied" and the like, as on members' pages */}
      <ToastProvider>
        <Routes>
          <Route element={<SharedLayout />}>
            <Route index element={<Navigate to={landing} replace />} />
            <Route path="runs/:slug" element={<InScope page={<RunPage />} />} />
            <Route path="samples/:id" element={<InScope page={<SamplePage />} />} />
            <Route path="studies/:slug" element={<InScope page={<StudyPage />} />} />
            <Route path="runs/:slug/reports/*" element={<InScope page={<ReportPage />} />} />
            <Route path="pages/:id" element={<InScope page={<ReportPage mode="page" />} />} />
            <Route path="*" element={<OutsideLink />} />
          </Route>
        </Routes>
      </ToastProvider>
    </ShareContext.Provider>
  );
}
