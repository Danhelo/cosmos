// The app's frame (docs/specs/14 §2, §5.3): the skip link, the sidebar (or the rail, or the phone bar), `main`
// and the side panel, with the providers every page uses; the focused shell; and the review layout, which has
// no sidebar, no panel and no agents.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router-dom";
import type { Me } from "../api";
import { useCurrentProject, useMe, useShell, useVisit } from "../hooks";
import { knownProject, subscribeScope } from "../lib/scope";
import { isReadingPage, loadSidebarModes, saveSidebarModes, shellLayout, shellScope, type SidebarModes } from "../lib/shell";
import { useOpenSky } from "../lib/sky";
import { AccountMenu, ThemeToggle } from "./AccountMenu";
import { PageOutlet } from "./ErrorBoundary";
import { FeedbackProvider, useOpenFeedback } from "./Feedback";
import { Palette, PaletteProvider } from "./Palette";
import { PhoneBar } from "./PhoneBar";
import { ReadingKeys, useReadingMode } from "./ReadingMode";
import { ShortcutsProvider } from "./Shortcuts";
import { PanelProvider, SidePanel } from "./SidePanel";
import { Brand, Sidebar, SidebarOverlay, type SidebarScope } from "./Sidebar";
import { COLUMNS_QUERY, ToastProvider, useMediaQuery, usePhone } from "./ui";

export { Brand } from "./Sidebar";
export { ThemeToggle } from "./AccountMenu";

function SkipLink() {
  return (
    <a className="skip-link" href="#main">
      Skip to content
    </a>
  );
}

/** The focused shell: the mark, the theme and who is signed in around one centred column, under the open sky. */
function FocusedChrome({ me }: { me: Me | undefined }) {
  useOpenSky();
  const openFeedback = useOpenFeedback();
  return (
    <div className="app app-focused">
      <SkipLink />
      <header className="topbar topbar-focused">
        <Link to="/" className="brand" aria-label="cosmos home">
          <Brand size={18} />
        </Link>
        <span className="push" />
        <div className="topbar-end">
          <ThemeToggle />
          {me ? <AccountMenu me={me} focused /> : null}
        </div>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        <PageOutlet onFeedback={openFeedback} />
      </main>
    </div>
  );
}

/** The review layout (blind review, a judge audit's item): the skip link and a full-width `main` only; spec 17
 * draws each page's header. The palette works there, in its review state; the shell sends no request. The sky is
 * open. */
function ReviewChrome() {
  useOpenSky();
  const openFeedback = useOpenFeedback();
  return (
    <PaletteProvider review>
      <div className="app app-review">
        <SkipLink />
        <main id="main" className="main" tabIndex={-1}>
          <PageOutlet onFeedback={openFeedback} />
        </main>
      </div>
      <Palette />
    </PaletteProvider>
  );
}

/** The app's frame: the sidebar (wide or the rail; the phone bar at 720px and under), `main` and the side panel. */
function AppChrome({ me }: { me: Me | undefined }) {
  const { pathname } = useLocation();
  const openFeedback = useOpenFeedback();
  const { slug: current } = useCurrentProject();
  // project scope: a project's pages (when the caller is in it) and its runs', samples' and studies' pages once
  // their project is known (lib/shell.ts, lib/scope.ts); on the inbox and settings the current project, unmarked
  const known = useSyncExternalStore(subscribeScope, () => knownProject(pathname));
  const scope = shellScope(pathname, me, known, current);
  const sidebar: SidebarScope = { project: scope.project ?? scope.sticky, pending: scope.pending, marked: !!scope.project };
  const shell = useShell(scope.pending ? undefined : sidebar.project);
  useVisit(scope.project);

  const phone = usePhone();
  const wide = useMediaQuery(COLUMNS_QUERY);
  const reading = isReadingPage(pathname);
  const { shown: readingMode } = useReadingMode();
  const [modes, setModes] = useState<SidebarModes>(loadSidebarModes);
  const [overlay, setOverlay] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const kind = reading ? "reading" : "other";
  const mode = phone ? "phone" : wide ? modes[kind] : "rail";
  const toggle = () => {
    if (!wide) return setOverlay(true);
    const next = { ...modes, [kind]: mode === "wide" ? "rail" : "wide" };
    setModes(next);
    saveSidebarModes(next);
  };
  const closeOverlay = useCallback(() => {
    setOverlay(false);
    toggleRef.current?.focus({ preventScroll: true });
  }, []);
  // the overlay belongs to the tablet's rail: a window that grows past 1100px or shrinks to a phone drops it, so
  // it does not open again by itself on the way back
  useEffect(() => {
    if (wide || phone) setOverlay(false);
  }, [wide, phone]);

  return (
    <PaletteProvider>
      <PanelProvider>
        <div className="app" data-nav={mode} data-reading={reading ? "" : undefined} data-reading-mode={readingMode ? "" : undefined}>
          <SkipLink />
          {mode === "phone" ? (
            <PhoneBar me={me} scope={sidebar} shell={shell} />
          ) : (
            <Sidebar me={me} rail={mode === "rail"} scope={sidebar} shell={shell} expand={mode === "rail"} onToggle={toggle} toggleRef={toggleRef} />
          )}
          {mode === "rail" && !wide ? (
            <SidebarOverlay open={overlay} onClose={closeOverlay}>
              {(navRef) => <Sidebar me={me} rail={false} overlay scope={sidebar} shell={shell} expand={false} onToggle={closeOverlay} onNavigate={closeOverlay} navRef={navRef} />}
            </SidebarOverlay>
          ) : null}
          <main id="main" className="main" tabIndex={-1}>
            <PageOutlet onFeedback={openFeedback} />
          </main>
          <SidePanel />
        </div>
        <Palette />
      </PanelProvider>
    </PaletteProvider>
  );
}

export function Layout() {
  const me = useMe();
  const { pathname } = useLocation();
  const layout = shellLayout(pathname, me);
  return (
    // toasts ("Saved", "Copied", "Token created", deletes) and the shared confirmation behind useConfirm()
    <ToastProvider>
      <FeedbackProvider>
        <ShortcutsProvider>
          {/* above the three chromes, so leaving the documents for blind review also ends reading mode */}
          <ReadingKeys />
          {layout === "focused" ? <FocusedChrome me={me} /> : layout === "review" ? <ReviewChrome /> : <AppChrome me={me} />}
        </ShortcutsProvider>
      </FeedbackProvider>
    </ToastProvider>
  );
}
