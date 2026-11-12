import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useCurrentProject } from "../hooks";
import { createKeyReader, isTyping, SHARED_ACTIONS, shortcutPage, shownShortcuts, type Action, type FocusTarget, type ShortcutGroup } from "../lib/keys";
import { chord, openPalette } from "../lib/palette";
import { projectPath, runsPath } from "../lib/projects";
import { Dialog } from "./ui";

/** The window event `openShortcutHelp` sends; the ShortcutsProvider opens the `?` overlay on it. */
const HELP_EVENT = "cosmos:shortcut-help";

/** What takes Esc before the selected range does: the kit's popovers and menus (Compare with…, ⋯, the toolbar's
 * Options, the sidebar's menus), the bell's panel and the side panel. */
const ESC_OWNERS = "details.popover, details.bell, .side-panel, [role='menu'], [role='listbox']";

/** Opens the `?` overlay from anywhere (the account menu, the palette), outside the shortcuts' React tree. */
export function openShortcutHelp(): void {
  window.dispatchEvent(new Event(HELP_EVENT));
}

/** What a page does on each shortcut it handles. */
export type ShortcutHandlers = Partial<Record<Action, () => void>>;

interface Registry {
  register: (handlers: MutableRefObject<ShortcutHandlers>) => () => void;
  openHelp: () => void;
}

const ShortcutContext = createContext<Registry | null>(null);

/**
 * Handle shortcuts while the calling component is mounted (and `enabled`). The newest registration that
 * handles a key wins, so a page's handlers override the defaults (`go.run` on a sample page opens its run).
 * The handlers may change on every render; only the latest ones run.
 */
export function useShortcuts(handlers: ShortcutHandlers, enabled = true): void {
  const registry = useContext(ShortcutContext);
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    if (!registry || !enabled) return;
    return registry.register(ref);
  }, [registry, enabled]);
}

/** Opens the `?` overlay (for a visible "keyboard shortcuts" hint). */
export function useShortcutHelp(): () => void {
  return useContext(ShortcutContext)?.openHelp ?? (() => undefined);
}

/** `g s` and `g i` within a run: the project's search and interventions, filtered to the run. */
export function runShortcuts(navigate: (to: string) => void, project: string | undefined, run: string | undefined): ShortcutHandlers {
  if (!project || !run) return {};
  const q = `?run=${encodeURIComponent(run)}`;
  return {
    "go.search": () => navigate(projectPath(project, `/search${q}`)),
    "go.interventions": () => navigate(projectPath(project, `/interventions${q}`)),
  };
}

/** The page's own search box (`data-shortcut="search"`), when it has one. */
function focusSearch(): boolean {
  const box = document.querySelector<HTMLInputElement>("main [data-shortcut='search']");
  if (!box) return false;
  box.focus();
  box.select();
  return true;
}

/**
 * Listens for shortcuts on the whole app and shows the `?` overlay. `shared`: a share link's pages, where only
 * reading keys work (`SHARED_ACTIONS`: nothing leads outside the link, nothing writes) and there is no
 * Help menu with Send feedback to point to.
 */
export function ShortcutsProvider({ children, shared = false }: { children: ReactNode; shared?: boolean }) {
  const navigate = useNavigate();
  const { slug } = useCurrentProject();
  const stack = useRef<MutableRefObject<ShortcutHandlers>[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpRef = useRef(helpOpen);
  helpRef.current = helpOpen;
  const registry = useMemo<Registry>(
    () => ({
      register: (handlers) => {
        stack.current.push(handlers);
        return () => {
          stack.current = stack.current.filter((h) => h !== handlers);
        };
      },
      openHelp: () => setHelpOpen(true),
    }),
    [],
  );

  const sharedRef = useRef(shared);
  sharedRef.current = shared;
  const defaults = useRef<ShortcutHandlers>({});
  defaults.current = shared
    ? { help: () => setHelpOpen((open) => !open) }
    : {
        help: () => setHelpOpen((open) => !open),
        // the page's own search box, else the palette
        search: () => {
          if (!focusSearch()) openPalette();
        },
        "go.home": () => navigate(slug ? projectPath(slug) : "/"),
        "go.run": () => navigate(slug ? runsPath(slug) : "/"),
        "go.search": () => navigate(slug ? projectPath(slug, "/search") : "/"),
        "go.interventions": () => navigate(slug ? projectPath(slug, "/interventions") : "/"),
      };

  useEffect(() => {
    const open = () => setHelpOpen(true);
    window.addEventListener(HELP_EVENT, open);
    return () => window.removeEventListener(HELP_EVENT, open);
  }, []);

  useEffect(() => {
    const read = createKeyReader();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTyping(event.target as FocusTarget | null)) return;
      const action = read(event, event.timeStamp || Date.now());
      if (!action || (sharedRef.current && !SHARED_ACTIONS.has(action))) return;
      // Esc belongs to what has focus first: a menu or a popover (its button or its panel) closes on it, and the
      // selected range stays. Only popovers: a disclosure (a rail block, the JSON tree) has no Esc of its own.
      // The popover may already be closed here (its own Esc listener runs first), so `[open]` is not asked.
      if (action === "range.clear" && (event.target as Element | null)?.closest?.(ESC_OWNERS)) return;
      // An open dialog (the comment sheet, this overlay) owns the keyboard; `?` still closes the overlay.
      if (document.querySelector("dialog[open]")) {
        if (action === "help" && helpRef.current) {
          event.preventDefault();
          setHelpOpen(false);
        }
        return;
      }
      const own = [...stack.current].reverse().find((h) => h.current[action]);
      const handler = own?.current[action] ?? defaults.current[action];
      if (!handler) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <ShortcutContext.Provider value={registry}>
      {children}
      <ShortcutHelp open={helpOpen} shared={shared} onClose={() => setHelpOpen(false)} />
    </ShortcutContext.Provider>
  );
}

const GROUPS: ShortcutGroup[] = ["Transcript", "Samples", "Run grid", "Blind review", "Write-up", "Go to", "Help"];

/** One key, or a chord (`Shift+J`: two keys with a plus between them). */
function Key({ name }: { name: string }) {
  const parts = name.length > 1 && name.includes("+") ? name.split("+") : [name];
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={part}>
          {i ? <span className="keys-plus">+</span> : null}
          <kbd>{part}</kbd>
        </Fragment>
      ))}
    </>
  );
}

function Keys({ keys, join = "/" }: { keys: string[]; join?: "/" | "–" | " " }) {
  return (
    <span className="keys">
      {keys.map((k, i) => (
        <Fragment key={k}>
          {i > 0 && join !== " " ? <span className="keys-sep">{join}</span> : null}
          {k.split(" ").map((part, j) => (
            <Fragment key={part}>
              {j ? <span className="keys-then">then</span> : null}
              <Key name={part} />
            </Fragment>
          ))}
        </Fragment>
      ))}
    </span>
  );
}

/** A key as this platform writes it: ⌘ on Apple platforms, Ctrl elsewhere. */
function platformKey(key: string): string {
  return key.startsWith("⌘") && key.length > 1 ? chord(key.slice(1)) : key;
}

/** The `?` overlay: every shortcut of this kind of page, grouped, and where to send feedback (members' pages:
 * the account menu). */
function ShortcutHelp({ open, shared, onClose }: { open: boolean; shared: boolean; onClose: () => void }) {
  const { pathname, search } = useLocation();
  const shown = shownShortcuts(shortcutPage(pathname, search), shared);
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" icon="help" size={680} className="keys-dialog">
      <div className="keys-body">
        <div className="keys-groups">
          {GROUPS.filter((group) => shown.some((s) => s.group === group)).map((group) => (
            <section key={group} className="keys-group" aria-labelledby={`keys-${group.replace(/\W/g, "")}`}>
              <h3 id={`keys-${group.replace(/\W/g, "")}`}>{group}</h3>
              <dl>
                {shown.filter((s) => s.group === group).map((s) => (
                  <div key={s.label} className="keys-row">
                    <dt>
                      <Keys keys={s.keys.map(platformKey)} join={s.join} />
                    </dt>
                    <dd>{s.label}</dd>
                  </div>
                ))}
                {group === "Transcript" ? (
                  <div className="keys-row">
                    <dt>
                      <span className="keys">
                        <kbd>Shift</kbd>
                        <span className="keys-then">+ click</span>
                        <kbd>#</kbd>
                      </span>
                    </dt>
                    <dd>Select messages from the focused one to the clicked one, for a range link or comment</dd>
                  </div>
                ) : null}
              </dl>
            </section>
          ))}
        </div>
        <ul className="small muted keys-foot">
          <li>
            Shortcuts are off while you type in a text box
            {!shared ? (
              <>
                ; there <kbd>Ctrl</kbd> + <kbd>Enter</kbd> (<kbd>⌘</kbd> + <kbd>Enter</kbd> on a Mac) saves the comment, highlight or feedback
              </>
            ) : null}
            .
          </li>
          {!shared ? (
            <li>
              In a comment, <kbd>@</kbd> lists the project&apos;s people and agents: <kbd>↑</kbd> <kbd>↓</kbd> pick one, <kbd>Enter</kbd> or <kbd>Tab</kbd> puts it in; a mentioned agent answers in the thread. Comments take Markdown.
            </li>
          ) : null}
          {!shared ? (
            <li>
              Feedback: <strong>Send feedback</strong> in your account menu (on a phone, in Menu) sends a report with the page you are on.
            </li>
          ) : null}
        </ul>
      </div>
    </Dialog>
  );
}
