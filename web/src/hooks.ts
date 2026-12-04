import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { api, sharedReader, type Me, type Reader, type SharedInfo, type ShellData } from "./api";
import { clearPageFacts, setPageFacts } from "./lib/feedback";
import { documentTitle, type TitlePart } from "./lib/shell";

export interface AsyncState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  reload: () => void;
}

/** Whether two dependency lists are the same (as React compares them). */
export function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
}

export interface AsyncOptions {
  /**
   * Keep showing the last data while the next deps load (a list whose filter or page changed, a tab's other
   * branch), instead of none. Off by default: a page shown for a new entity (another run, sample or study)
   * must not show the last one's data meanwhile.
   */
  keepPrevious?: boolean;
}

/**
 * Run `load` whenever `deps` change, and again on `reload()`. `load` gets an AbortSignal that aborts when the deps
 * change, on reload and on unmount: pass it to the API so a page that is left stops downloading, and a stale
 * answer is dropped either way. On the render where `deps` change, the last deps' error is already gone and, unless
 * `keepPrevious`, so is their data (`loading` is true until the new answer is in). A reload keeps the data it has.
 */
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[], options: AsyncOptions = {}): AsyncState<T> {
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean; deps?: readonly unknown[] }>({ loading: true });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const depsRef = useRef(deps);
  depsRef.current = deps;

  useEffect(() => {
    const controller = new AbortController();
    const asked = depsRef.current;
    setState((s) => ({ ...s, error: undefined, loading: true }));
    loadRef.current(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ data, loading: false, deps: asked });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ error: error instanceof Error ? error : new Error(String(error)), loading: false, deps: asked });
      },
    );
    return () => controller.abort();
    // the caller's deps decide when to load again (as a hook's deps do); `load` is read from a ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const stale = state.deps !== undefined && !sameDeps(state.deps, deps);
  return {
    data: stale && !options.keepPrevious ? undefined : state.data,
    error: stale ? undefined : state.error,
    loading: stale || state.loading,
    reload,
  };
}

export const MeContext = createContext<Me | undefined>(undefined);
export const useMe = () => useContext(MeContext);
/** Whether the app has heard who is signed in (or that it could not ask). Pages wait for it (`PageOutlet`), so
 * nothing that depends on who reads (Resolve, a tag's remove button, "on your machine") is drawn as a guess and
 * then redrawn, moving what is under it. True outside the signed-in app (a share link). */
export const MeKnownContext = createContext(true);
export const useMeKnown = () => useContext(MeKnownContext);

/** A page opened through a share link (`/s/<token>`): read-only, limited to what the link shows. */
export interface Share {
  token: string;
  info: SharedInfo;
  /** The app's root on this page (`/s/<token>`): what in-app paths are prefixed with outside the router. */
  base: string;
}

export const ShareContext = createContext<Share | null>(null);
/** The share link this page was opened through, or null for members. */
export const useShare = () => useContext(ShareContext);

/** A reader that replaces the API for what is under it: a judge audit's blind frame reads one item so. */
export const ReaderContext = createContext<Reader | null>(null);

/** Where the run and sample pages read from: the API, the share link's endpoints, or a blind frame's item. */
export function useReader(): Reader {
  const share = useShare();
  const own = useContext(ReaderContext);
  const token = share?.token;
  return useMemo(() => own ?? (token ? sharedReader(token) : api), [own, token]);
}

/** Re-fetch `/api/me` (after something changes the caller's projects); resolves once the answer is in. */
export const ReloadMeContext = createContext<() => Promise<void>>(() => Promise.resolve());
export const useReloadMe = () => useContext(ReloadMeContext);

export interface CurrentProject {
  /** The project being looked at: the URL's, the run's, or the last one opened. */
  slug: string | undefined;
  enter: (slug: string) => void;
}

export const ProjectContext = createContext<CurrentProject>({ slug: undefined, enter: () => undefined });
export const useCurrentProject = () => useContext(ProjectContext);

/** Mark `slug` as the project being looked at (the switcher, the nav and the remembered last project). */
export function useEnterProject(slug: string | undefined): void {
  const { enter } = useCurrentProject();
  useEffect(() => {
    if (slug) enter(slug);
  }, [slug, enter]);
}

/** Close a <details> menu on a click outside it, on Escape, and after following a link inside it. */
export function useDismiss<T extends HTMLDetailsElement>(): RefObject<T> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const el = ref.current;
      if (!el?.open) return;
      const target = event.target as Node | null;
      if (target && el.contains(target) && !(target instanceof Element && target.closest("a"))) return;
      el.open = false;
    };
    const onKey = (event: KeyboardEvent) => {
      const el = ref.current;
      if (!el?.open || event.key !== "Escape") return;
      el.open = false;
      el.querySelector("summary")?.focus();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return ref;
}

/** Tell the feedback dialog what this page shows beyond its URL (a sample's run and project). */
export function usePageFacts(run: string | undefined, project: string | undefined): void {
  const { pathname } = useLocation();
  useEffect(() => {
    setPageFacts(pathname, { run, project });
    return () => clearPageFacts(pathname);
  }, [pathname, run, project]);
}

/**
 * Title the document after the page and where it sits: its own name, then its crumbs from the nearest to the
 * farthest ("Members · Settings · Red team · cosmos"; `lib/shell.ts` `documentTitle`). Pass the crumbs the
 * page's header shows; a crumb with `title: false` (a level such as "Runs") stays out of the title.
 */
export function useDocumentTitle(title: string, crumbs?: readonly TitlePart[]): void {
  const text = documentTitle(title, crumbs);
  useEffect(() => {
    document.title = text;
  }, [text]);
}

/**
 * The sidebar's counts, agents and pinned runs for `slug` (`/shell`): fetched when the project changes and when a
 * run is pinned or unpinned anywhere (`cosmos:pins-changed`, sent by `api.pin`). Undefined while it loads, when
 * it failed and without a project, so the sidebar never shows another project's counts.
 */
export function useShell(slug: string | undefined): ShellData | undefined {
  const [state, setState] = useState<{ slug: string; data: ShellData }>();
  useEffect(() => {
    if (!slug) return;
    let live = true;
    const load = () =>
      api.shell(slug).then(
        (data) => live && setState({ slug, data }),
        () => live && setState((s) => (s?.slug === slug ? s : undefined)),
      );
    void load();
    window.addEventListener("cosmos:pins-changed", load);
    return () => {
      live = false;
      window.removeEventListener("cosmos:pins-changed", load);
    };
  }, [slug]);
  return state && state.slug === slug ? state.data : undefined;
}

const VISIT_EVERY_MS = 5 * 60_000;
const VISIT_FOCUS_MS = 60_000;

/** Record the person's visit to `slug` (spec 14 §4.2): on entering it, every 5 minutes while the tab is
 * visible, and when the window gets focus (at most once a minute). Nothing without a project. */
export function useVisit(slug: string | undefined): void {
  useEffect(() => {
    if (!slug) return;
    let last = 0;
    const visit = () => {
      last = Date.now();
      void api.visit(slug).catch(() => undefined);
    };
    visit();
    const timer = window.setInterval(() => document.visibilityState === "visible" && visit(), VISIT_EVERY_MS);
    const onFocus = () => Date.now() - last >= VISIT_FOCUS_MS && visit();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [slug]);
}
