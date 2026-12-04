// The side panel (docs/specs/14 §2.7): `aside.side-panel` beside `main` on wide screens, a drawer over it between
// 721 and 1100px, a full-height sheet on phones; three tabs (Threads, Ask, Details), "Open full width" and
// "Close the panel". Its state and the page's registration live in lib/sidePanel.ts; the provider gives the
// store the router and the project, and decides whether a new page starts with the panel open.
import { useLayoutEffect, useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useCurrentProject, useMe } from "../hooks";
import { knownProject, subscribeScope } from "../lib/scope";
import { shellScope } from "../lib/shell";
import {
  closePanel,
  decidePanel,
  endPanelExit,
  followPanelParam,
  pageRegistered,
  panelDecides,
  panelVersion,
  panelView,
  providePanelTabs,
  selectPanelTab,
  setPanelFallback,
  setPanelFull,
  setPanelNavigator,
  subscribePanel,
  takePanelFocus,
  togglePanel,
  usePanelState,
  type PanelRegistration,
  type PanelTab,
} from "../lib/sidePanel";
import { AskTab } from "./ask/AskTab";
import { useReadingMode } from "./ReadingMode";
import { Details } from "./panel/Details";
import { ThreadsTab } from "./threads/ThreadsTab";
import { Button, ColumnHandle, COLUMNS_QUERY, Sheet, Tabs, tabId, useMediaQuery, usePhone } from "./ui";

// The Threads and Ask tabs' content (spec 15), one line each; a tab whose line holds no content is not shown.
const threadsTab: ((r: PanelRegistration) => ReactNode) | null = (r) => <ThreadsTab scope={r.scope} targets={r.targets} lead={r.threadsLead} after={r.threadsAfter} transcript={r.transcript} />; // [panel:threads]
const askTab: ((r: PanelRegistration) => ReactNode) | null = (r) => <AskTab context={r.context} targets={r.targets} />; // [panel:ask]

providePanelTabs({ threads: threadsTab !== null, ask: askTab !== null });

const LABELS: Record<PanelTab, string> = { threads: "Threads", ask: "Ask", details: "Details" };
const PANEL_ID = "side-panel";

/** Gives the panel's store the router and the page's project, and opens or closes the panel for each new page:
 * as `?panel=` says, else by default for the page's kind (lib/sidePanel.ts `defaultOpen`). */
export function PanelProvider({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const me = useMe();
  const { slug: current } = useCurrentProject();
  const known = useSyncExternalStore(subscribeScope, () => knownProject(pathname));
  // shown on pages in a project's scope only: not on the inbox, settings, the guide or /compare
  const scope = shellScope(pathname, me, known, current);
  const project = scope.project;
  useSyncExternalStore(subscribePanel, panelVersion);

  useLayoutEffect(() => {
    setPanelNavigator((mutate) => {
      const params = new URLSearchParams(window.location.search);
      mutate(params);
      const query = params.toString();
      navigate({ pathname: window.location.pathname, search: query ? `?${query}` : "", hash: window.location.hash }, { replace: true });
    });
    return () => setPanelNavigator(null);
  }, [navigate]);
  useLayoutEffect(() => setPanelFallback(project, scope.pending), [project, scope.pending]);
  useLayoutEffect(() => () => setPanelFallback(undefined), []);

  // after the page's own registration (a child's layout effect runs first): a new page, or a page whose kind
  // became known, decides once (`panelDecides`)
  const decided = useRef({ pathname: "", registered: false });
  useLayoutEffect(() => {
    const registered = pageRegistered();
    if (!panelDecides(decided.current, pathname, registered)) return;
    decided.current = { pathname, registered };
    decidePanel(window.location.search, window.innerWidth);
  });
  useLayoutEffect(() => followPanelParam(search), [search]);
  return <>{children}</>;
}

/** The page header's toggle (`PageHeader`'s `aside` slot); not shown where the page fills no tab. */
export function PanelToggle() {
  const { open, available } = usePanelState();
  // reading mode hides an open panel: it is not expanded then, and a press shows it
  const { shown: reading } = useReadingMode();
  if (!available.length) return null;
  return <Button variant="ghost" icon="panel-right" iconOnly aria-label="Side panel" title="Side panel" aria-expanded={open && !reading} className="panel-toggle" onClick={togglePanel} />;
}

/** A text field that holds text keeps its own Esc (spec 15's composer). */
function filledField(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value !== "";
  return target instanceof HTMLElement && target.isContentEditable && (target.textContent ?? "") !== "";
}

export function SidePanel() {
  useSyncExternalStore(subscribePanel, panelVersion);
  const view = panelView();
  const phone = usePhone();
  const wide = useMediaQuery(COLUMNS_QUERY);
  const asideRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const shown = view.available.length > 0 && (view.open || (view.leaving && !phone));

  // closing: inert at once, then unmounted when the exit ends, or at once when there is none (reduced motion)
  useLayoutEffect(() => {
    const aside = asideRef.current;
    aside?.toggleAttribute("inert", view.leaving);
    if (!view.leaving) return;
    if (!aside || phone) return endPanelExit();
    if (typeof aside.getAnimations !== "function" || aside.getAnimations().length === 0) endPanelExit();
  }, [view.leaving, phone]);

  // focus moves in when the viewer opened the panel: to a targeted Details section's summary; opened with a
  // question or a target, to the element the tab marks `[data-panel-autofocus]`; else to the selected tab
  const sheetOpen = useRef(false);
  useEffect(() => {
    if (!view.open) {
      sheetOpen.current = false;
      return;
    }
    const taken = takePanelFocus();
    const target = taken.target;
    // the phone's sheet is modal and takes focus whenever it opens (also from the URL): the selected tab gets it
    const focus = taken.focus || (phone && !sheetOpen.current ? "tab" : false);
    sheetOpen.current = phone;
    const root = frameRef.current;
    if (!root || (!focus && !target)) return;
    const tab = root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const found = target ? root.querySelector<HTMLElement>(`#${CSS.escape(target)}`) : null;
    if (found) {
      if (found instanceof HTMLDetailsElement) found.open = true;
      found.scrollIntoView({ block: "nearest" });
    }
    if (!focus) return;
    const summary = found instanceof HTMLDetailsElement ? found.querySelector<HTMLElement>(":scope > summary") : null;
    const marked = focus === "marked" ? root.querySelector<HTMLElement>("[data-panel-autofocus]") : null;
    (summary ?? marked ?? tab)?.focus({ preventScroll: true });
  });

  if (!view.available.length) return null;
  const reg = view.reg!;
  const body = (() => {
    if (view.tab === "details") return <Details sections={reg.details ?? []} />;
    if (view.held) return reg.hold;
    return view.tab === "threads" ? threadsTab?.(reg) : askTab?.(reg);
  })();
  const items = view.available.map((id) => ({ id, label: LABELS[id], count: id === "threads" ? view.count : undefined }));
  const content = (sheet: boolean) => (
    <div ref={frameRef} className="side-panel-frame">
      <div className="side-panel-head">
        <Tabs items={items} value={view.tab} onChange={selectPanelTab} label="Side panel" panelId={PANEL_ID} />
        <span className="side-panel-tools">
          {sheet ? null : (
            <Button
              variant="ghost"
              size="sm"
              icon="expand"
              iconOnly
              aria-label={view.full ? "Return to the side" : "Open full width"}
              title={view.full ? "Return to the side" : "Open full width"}
              aria-pressed={view.full}
              onClick={() => setPanelFull(!view.full)}
            />
          )}
          <Button variant="ghost" size="sm" icon="x" iconOnly aria-label="Close the panel" title="Close the panel" onClick={closePanel} />
        </span>
      </div>
      <div className="side-panel-body" role="tabpanel" id={`${PANEL_ID}-${view.tab}`} aria-labelledby={tabId(PANEL_ID, view.tab)}>
        {body}
      </div>
    </div>
  );

  if (phone) {
    return (
      <Sheet open={view.open} onClose={closePanel} title="Side panel" className="panel-sheet">
        <div
          onKeyDown={(e) => {
            // a filled text field keeps Esc: the sheet stays open
            if (e.key === "Escape" && filledField(e.target)) e.preventDefault();
          }}
        >
          {content(true)}
        </div>
      </Sheet>
    );
  }
  if (!shown) return null;
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || filledField(e.target)) return;
    e.preventDefault();
    closePanel();
  };
  return (
    <>
      {!wide && view.open ? <div className="side-panel-scrim" aria-hidden="true" onClick={closePanel} /> : null}
      <aside
        ref={asideRef}
        id="side-panel-column"
        className="side-panel"
        aria-label="Side panel"
        data-mode={wide ? "side" : "drawer"}
        data-full={view.full ? "" : undefined}
        data-closing={view.leaving ? "" : undefined}
        onKeyDown={onKeyDown}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && view.leaving) endPanelExit();
        }}
      >
        {wide && !view.full ? <ColumnHandle kind="panel" controls="side-panel-column" /> : null}
        {/* the outline's level under the page's h1: the panel's groups are h3, a comment's own headings h4 (as in the sheet, whose title is its h2) */}
        <h2 className="sr-only">Side panel</h2>
        {content(false)}
      </aside>
    </>
  );
}
