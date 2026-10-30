import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { api, sharedReader, type Me, type Reader, type SharedInfo } from "./api";
import { clearPageFacts, setPageFacts } from "./lib/feedback";
import { documentTitle, type TitlePart } from "./lib/shell";

export interface AsyncState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  reload: () => void;
}

/** Run `load` whenever `deps` change; stale responses are dropped. */
export function useAsync<T>(load: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> {
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let live = true;
    setState((s) => ({ data: s.data, loading: true }));
    loadRef.current().then(
      (data) => live && setState({ data, loading: false }),
      (error: unknown) => live && setState({ error: error instanceof Error ? error : new Error(String(error)), loading: false }),
    );
    return () => {
      live = false;
    };
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}

export const MeContext = createContext<Me | undefined>(undefined);
export const useMe = () => useContext(MeContext);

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

/** Where the run and sample pages read from: the API, or the share link's endpoints. */
export function useReader(): Reader {
  const share = useShare();
  const token = share?.token;
  return useMemo(() => (token ? sharedReader(token) : api), [token]);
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

export function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== "undefined" && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}
