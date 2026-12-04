// The command palette (docs/specs/14 §2.6, §5.4): one input that searches, goes to, runs the page's actions and
// asks an agent about what is on screen. Its own <dialog> opened with showModal (not the kit Dialog: no title
// bar, its own width, a full-height sheet on phones); the page behind is inert while it is open. ⌘K / Ctrl+K
// and ⌘J / Ctrl+J are read here, before the other shortcuts.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, type FindResult } from "../api";
import { useCurrentProject, useMe, useShell } from "../hooks";
import {
  appActions,
  chord,
  closePalette,
  isApple,
  keepSelection,
  moveSelection,
  mountPalette,
  pageActions,
  paletteAsk,
  paletteGroups,
  paletteState,
  safeHref,
  serverRows,
  usePaletteStore,
  openPalette,
  askAgentKey,
  type PaletteRow,
} from "../lib/palette";
import { GUIDE_AGENTS_PATH, GUIDE_GLOSSARY_PATH, GUIDE_PATH } from "../lib/guide";
import { projectFromPath, projectPath } from "../lib/projects";
import { isReading, useReading } from "../lib/reading";
import { readRecent } from "../lib/recent";
import { knownProject, subscribeScope } from "../lib/scope";
import { places, shellScope } from "../lib/shell";
import { closePanel, openPanel, usePanelState, type AskContext, type PanelTab } from "../lib/sidePanel";
import { loadTheme, switchTheme } from "../lib/theme";
import { signOut } from "./AccountMenu";
import { copyFailed, copyText } from "./CopyButton";
import { useOpenFeedback } from "./Feedback";
import { openShortcutHelp } from "./Shortcuts";
import { ProjectAvatar } from "./Projects";
import { Avatar, Icon, Kbd, useToast } from "./ui";

/** The find call waits this long after typing stops (2+ characters); the messages count longer (3+). */
const FIND_MS = 120;
const COUNT_MS = 250;

const ReviewContext = createContext(false);

/** The tab ⌘J and the palette's panel row open: Threads when the page shows it, else the first it has. */
function panelTab(available: PanelTab[]): PanelTab {
  return available.includes("threads") ? "threads" : (available[0] ?? "details");
}

/** Whether a dialog other than the palette (and the panel's own sheet) is open: it owns the keyboard. */
function otherDialogOpen(): boolean {
  return [...document.querySelectorAll("dialog[open]")].some((d) => !d.classList.contains("palette") && !d.classList.contains("panel-sheet"));
}

/** ⌘K / Ctrl+K toggles the palette, also while typing and while it is open; ⌘J / Ctrl+J closes the palette
 * first, then opens or closes the side panel where the page has one. Neither does anything while another dialog
 * is open; ⌘J does nothing in the review layout. One capture-phase listener, ahead of the shortcuts' guards. */
export function useGlobalChords(review = false): void {
  const panel = usePanelState();
  const panelRef = useRef(panel);
  panelRef.current = panel;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(isApple ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key !== "k" && key !== "j") return;
      if (otherDialogOpen()) return;
      if (key === "k") {
        event.preventDefault();
        if (paletteState().open) closePalette();
        else openPalette();
        return;
      }
      const { open, tab, available } = panelRef.current;
      if (review || !available.length) return;
      event.preventDefault();
      closePalette();
      // reading mode hides an open panel: ⌘J shows it as it was (and ends the mode)
      if (open && !isReading()) closePanel();
      else openPanel(open ? tab : panelTab(available));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [review]);
}

/** Holds the palette for the app and review layouts (`review`: the palette's review state). */
export function PaletteProvider({ children, review = false }: { children: ReactNode; review?: boolean }) {
  useEffect(mountPalette, []);
  return <ReviewContext.Provider value={review}>{children}</ReviewContext.Provider>;
}

/** The palette: mounted once in the frame, its dialog drawn while open. It reads the chords here, inside the
 * frame's PanelProvider, so ⌘J sees the page's panel. */
export function Palette() {
  const review = useContext(ReviewContext);
  useGlobalChords(review);
  const me = useMe();
  const { pathname } = useLocation();
  const { slug: current } = useCurrentProject();
  const known = useSyncExternalStore(subscribeScope, () => knownProject(pathname));
  const scope = shellScope(pathname, me, known, current);
  // Go to and the server's rows follow the sidebar's project; the Ask row needs a page in a project's scope (it
  // opens that page's panel). The review layout sends no request: its places come from the path or the
  // current project.
  const project = review ? (projectFromPath(pathname) ?? current) : (scope.project ?? scope.sticky);
  const shell = useShell(review || scope.pending ? undefined : project);
  usePaletteStore();
  const { open, text } = paletteState();
  if (!open) return null;
  return <PaletteDialog review={review} project={project} askProject={review ? undefined : scope.project} shell={shell} initial={text} />;
}

interface DialogProps {
  review: boolean;
  project: string | undefined;
  askProject: string | undefined;
  shell: ReturnType<typeof useShell>;
  initial: string;
}

/** The theme in effect: the stored choice, or the system's under Auto. */
function themeInEffect(): "light" | "dark" {
  const choice = loadTheme();
  if (choice !== "system") return choice;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function optionId(id: string): string {
  return `palette-opt-${id.replace(/[^\w-]/g, "_")}`;
}

function PaletteDialog({ review, project, askProject, shell, initial }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const me = useMe();
  const toast = useToast();
  const openFeedback = useOpenFeedback();
  const panel = usePanelState();
  // reading mode hides an open panel: the row opens it then
  const reading = useReading();
  const [text, setText] = useState(initial);
  const [found, setFound] = useState<{ q: string; result: FindResult } | null>(null);
  const [messages, setMessages] = useState<{ q: string; total: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    inputRef.current?.focus();
    return () => {
      // back to what opened it, unless what the chosen row did has taken focus elsewhere (a dialog it opened)
      if (dialog?.open) dialog.close();
      const now = document.activeElement;
      if (!now || now === document.body || dialog?.contains(now)) opener.current?.focus({ preventScroll: true });
    };
  }, []);

  // the server's rows, for 2+ characters after 120 ms, and the messages count, for 3+ after 250 ms; an answer
  // to older text is dropped when it lands
  const q = text.trim();
  useEffect(() => {
    if (review || !project || q.length < 2) return;
    let live = true;
    const run = /^\/runs\/([^/]+)/.exec(pathname)?.[1];
    const find = window.setTimeout(() => {
      api.find(project, q, run ? decodeURIComponent(run) : undefined).then(
        (result) => live && setFound({ q, result }),
        () => undefined,
      );
    }, FIND_MS);
    const count = q.length < 3 ? 0 : window.setTimeout(() => {
      api.search({ project, q, limit: 1 }).then(
        (result) => live && typeof result.total === "number" && setMessages({ q, total: result.total }),
        () => undefined,
      );
    }, COUNT_MS);
    return () => {
      live = false;
      window.clearTimeout(find);
      window.clearTimeout(count);
    };
  }, [review, project, q, pathname]);

  const theme = loadTheme();
  const effect = themeInEffect();
  const hasPanel = !review && panel.available.length > 0;
  // the page's Ask subject comes with its panel registration (spec 14 §5.5: `context.label`)
  const context = (panel as { context?: AskContext }).context;
  const recentRows = useMemo<PaletteRow[]>(() => {
    if (review) return [];
    const samples = readRecent()
      .filter((r) => !project || !r.project || r.project === project)
      .slice(0, 5)
      .map<PaletteRow>((r) => ({ id: `recent:${r.id}`, label: r.title, secondary: r.runName || r.run || undefined, icon: "clock", kind: "sample", to: `/samples/${r.id}` }));
    const pinned = (shell?.pinned ?? []).map<PaletteRow>((p) => ({ id: `pinned:${p.slug}`, label: p.name || p.slug, icon: "pin", kind: "run", to: `/runs/${encodeURIComponent(p.slug)}` }));
    return [...samples, ...pinned];
  }, [review, project, shell]);

  const goto: PaletteRow[] = [
    ...(project ? places(project, shell?.counts).map<PaletteRow>((p) => ({ id: `place:${p.id}`, label: p.label, icon: p.icon, kind: "place", to: p.to })) : []),
    { id: "inbox", label: "Inbox", icon: "bell", kind: "place", to: "/inbox" },
    { id: "settings", label: "Settings", icon: "user", kind: "place", to: "/settings/notifications" },
    { id: "my-feedback", label: "My feedback", icon: "clock", kind: "place", to: "/settings/feedback" },
    { id: "guide", label: "Getting started", keywords: ["guide", "help", "tour", "upload"], icon: "bulb", kind: "place", to: GUIDE_PATH },
    { id: "guide-agents", label: "Connect an agent", keywords: ["guide", "mcp", "claude", "help"], icon: "terminal", kind: "place", to: GUIDE_AGENTS_PATH },
    { id: "glossary", label: "Glossary", keywords: ["guide", "help", "terms", "definitions", "words"], icon: "help", kind: "place", to: GUIDE_GLOSSARY_PATH },
    ...(project ? [{ id: "project-settings", label: "Project settings", icon: "gear", kind: "place", to: projectPath(project, "/settings") } satisfies PaletteRow] : []),
    ...(me?.projects ?? []).map<PaletteRow>((p) => ({ id: `project:${p.slug}`, label: p.name, keywords: [p.slug], project: p.slug, kind: "project", to: projectPath(p.slug) })),
  ];

  const builtins: PaletteRow[] = [
    effect === "dark"
      ? { id: "theme-light", label: "Switch to the light theme", icon: "sun", kind: "action", run: () => switchTheme("light") }
      : { id: "theme-dark", label: "Switch to the dark theme", icon: "moon", kind: "action", run: () => switchTheme("dark") },
    ...(theme !== "system" ? [{ id: "theme-system", label: "Follow the system theme", icon: "monitor", kind: "action", run: () => switchTheme("system") } satisfies PaletteRow] : []),
    ...(hasPanel
      ? [
          panel.open && !reading
            ? ({ id: "panel", label: "Close the side panel", icon: "panel-right", kind: "action", kbd: chord("J"), run: () => closePanel() } satisfies PaletteRow)
            : ({ id: "panel", label: "Open the side panel", icon: "panel-right", kind: "action", kbd: chord("J"), run: () => openPanel(panel.open ? panel.tab : panelTab(panel.available)) } satisfies PaletteRow),
        ]
      : []),
    { id: "feedback", label: "Send feedback", icon: "comment", kind: "action", run: openFeedback },
    {
      id: "copy-link",
      label: "Copy the link to this page",
      icon: "link",
      kind: "action",
      run: () => {
        const href = window.location.href;
        void copyText(href).then((ok) => toast(ok ? "Copied" : copyFailed(href)));
      },
    },
    { id: "sign-out", label: "Sign out", icon: "log-out", kind: "action", run: () => void signOut() },
  ];

  const ask = paletteAsk({ project: askProject, agents: shell?.agents, review, held: panel.held, subject: context?.label ?? "this project" });
  const server = project && found?.q === q ? serverRows(project, q, found.result, messages?.q === q ? messages.total : null) : project && messages?.q === q ? serverRows(project, q, null, messages.total) : [];
  const groups = paletteGroups({ text, review, ask, recent: recentRows, goto, pageActions: pageActions(), appActions: appActions(), builtins, server });
  const rows = groups.flatMap((g) => g.rows);
  const current = keepSelection(groups, selected, text);
  const active = rows.find((r) => r.id === current);

  useEffect(() => {
    if (!current) return;
    listRef.current?.querySelector(`#${CSS.escape(optionId(current))}`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const choose = (row: PaletteRow, newTab = false) => {
    if (row.still || row.disabled) return;
    const target = row.to ?? row.href;
    if (newTab && target) {
      window.open(target, "_blank", "noopener,noreferrer");
      return;
    }
    closePalette();
    opener.current?.focus({ preventScroll: true });
    if (row.ask) {
      const { agent, text: question } = row.ask;
      if (askProject && agent.handle !== ask?.agent.handle) {
        try {
          window.localStorage.setItem(askAgentKey(askProject), agent.handle);
        } catch {
          // storage unavailable: the Ask tab picks its own default
        }
      }
      if (question) openPanel("ask", undefined, { ask: { text: question, send: true } });
      else openPanel("ask");
      return;
    }
    if (row.run) row.run();
    else if (row.to) navigate(row.to);
    else if (row.href && safeHref(row.href)) {
      if (row.href.startsWith("/")) navigate(row.href);
      else window.open(row.href, "_blank", "noopener,noreferrer");
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const move = ({ ArrowDown: "down", ArrowUp: "up", Home: "home", End: "end" } as const)[event.key as "ArrowDown" | "ArrowUp" | "Home" | "End"];
    if (move) {
      event.preventDefault();
      setSelected(moveSelection(groups, current, move));
    } else if (event.key === "Enter" && active) {
      event.preventDefault();
      choose(active, isApple ? event.metaKey : event.ctrlKey);
    }
  };

  // Tab stays in the dialog: the input, then "? all shortcuts" (when shown), then back
  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const stops = [inputRef.current, ref.current?.querySelector<HTMLElement>(".palette-help")].filter((el): el is HTMLElement => !!el && el.getClientRects().length > 0);
    if (!stops.length) return;
    event.preventDefault();
    const at = stops.indexOf(document.activeElement as HTMLElement);
    stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]!.focus();
  };

  return (
    <dialog
      ref={ref}
      className="palette"
      aria-label="Search or ask"
      onCancel={(event) => {
        event.preventDefault();
        closePalette();
      }}
      onClose={() => closePalette()}
      onKeyDown={onDialogKeyDown}
      onClick={(event) => event.target === ref.current && closePalette()}
    >
      <div className="palette-frame">
        <div className="palette-search">
          <Icon name="search" />
          <input
            ref={inputRef}
            className="palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={active ? optionId(active.id) : undefined}
            aria-autocomplete="list"
            aria-label="Search or ask"
            placeholder="Search, go to, or ask…"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setSelected(null);
            }}
            onKeyDown={onKeyDown}
          />
          <Kbd className="palette-esc">esc</Kbd>
        </div>
        <ul id="palette-list" ref={listRef} className="palette-list" role="listbox" aria-label="Search or ask">
          {groups.map((group) => (
            <PaletteGroupRows key={group.id} label={group.label} rows={group.rows} selected={current} onSelect={setSelected} onChoose={choose} />
          ))}
        </ul>
        <div className="palette-foot">
          <span>
            <Kbd>↑↓</Kbd> move
          </span>
          <span>
            <Kbd>↵</Kbd> open
          </span>
          {hasPanel ? (
            <span>
              <Kbd>{chord("J")}</Kbd> side panel
            </span>
          ) : null}
          <button
            type="button"
            className="palette-help"
            onClick={() => {
              closePalette();
              openShortcutHelp();
            }}
          >
            <span className="mono">?</span> all shortcuts
          </button>
        </div>
      </div>
    </dialog>
  );
}

function PaletteGroupRows({ label, rows, selected, onSelect, onChoose }: { label: string; rows: PaletteRow[]; selected: string | null; onSelect: (id: string) => void; onChoose: (row: PaletteRow, newTab?: boolean) => void }) {
  return (
    <>
      <li className="palette-head" role="presentation">
        {label}
      </li>
      {rows.map((row) =>
        row.still ? (
          <li key={row.id} className="palette-row palette-still" role="option" aria-disabled="true" aria-selected="false" id={optionId(row.id)}>
            <span className="palette-icon" aria-hidden="true" />
            <span className="palette-label">{row.label}</span>
          </li>
        ) : (
          <li
            key={row.id}
            id={optionId(row.id)}
            className="palette-row"
            role="option"
            aria-selected={row.id === selected}
            aria-disabled={row.disabled || undefined}
            title={row.label}
            onMouseMove={() => row.id !== selected && !row.disabled && onSelect(row.id)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => onChoose(row, isApple ? event.metaKey : event.ctrlKey)}
          >
            <span className="palette-icon" aria-hidden="true">
              {row.ask ? <Avatar kind="user" login={row.ask.agent.handle} src={row.ask.agent.avatar_url} size={20} className="palette-agent" /> : row.project ? <ProjectAvatar slug={row.project} size="sm" /> : row.icon ? <Icon name={row.icon} /> : null}
            </span>
            <span className="palette-text">
              <span className="palette-label">{row.label}</span>
              {row.secondary ? <span className="palette-secondary">{row.secondary}</span> : null}
            </span>
            <span className="palette-kind">{row.id === selected ? <Kbd>↵</Kbd> : row.kbd ? <Kbd>{row.kbd}</Kbd> : row.kind}</span>
          </li>
        ),
      )}
    </>
  );
}
