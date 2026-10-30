import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useCurrentProject } from "../hooks";
import { createKeyReader, isTyping, SHORTCUTS, type Action, type FocusTarget, type ShortcutGroup } from "../lib/keys";
import { projectPath } from "../lib/projects";

/**
 * Whether the app has the Feedback button of docs/specs/07-feedback.md (in the header, and "Send feedback" in
 * the user menu on phones): the `?` overlay points to it only then.
 * TODO(integrator): with spec 07 merged, set this to true (or drop it and let the sentence open the dialog
 * through spec 07's `useOpenFeedback()`); browser_check.cjs fails while the two disagree.
 */
const FEEDBACK_BUTTON = false;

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

/** The page's own search box (`data-shortcut="search"`), else the header's. */
function focusSearch(): boolean {
  const box = document.querySelector<HTMLInputElement>("main [data-shortcut='search']") ?? document.querySelector<HTMLInputElement>("#global-search");
  if (!box) return false;
  box.focus();
  box.select();
  return true;
}

/** Listens for shortcuts on the whole app and shows the `?` overlay. */
export function ShortcutsProvider({ children }: { children: ReactNode }) {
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

  const defaults = useRef<ShortcutHandlers>({});
  defaults.current = {
    help: () => setHelpOpen((open) => !open),
    search: () => {
      focusSearch();
    },
    "go.run": () => navigate(slug ? projectPath(slug) : "/"),
    "go.search": () => navigate(slug ? projectPath(slug, "/search") : "/"),
    "go.interventions": () => navigate(slug ? projectPath(slug, "/interventions") : "/"),
  };

  useEffect(() => {
    const read = createKeyReader();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTyping(event.target as FocusTarget | null)) return;
      const action = read(event, event.timeStamp || Date.now());
      if (!action) return;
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
      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </ShortcutContext.Provider>
  );
}

const GROUPS: ShortcutGroup[] = ["Transcript", "Samples", "Go to", "Help"];

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="keys">
      {keys.map((k, i) => (
        <Fragment key={k}>
          {i ? <span className="keys-sep">/</span> : null}
          {k.split(" ").map((part, j) => (
            <Fragment key={part}>
              {j ? <span className="keys-then">then</span> : null}
              <kbd>{part}</kbd>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </span>
  );
}

/** The `?` overlay: every shortcut, grouped, and where to send feedback (once there is a Feedback button). */
function ShortcutHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      opener.current?.focus({ preventScroll: true });
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="keys-dialog"
      aria-labelledby="keys-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="keys-body">
        <div className="keys-head">
          <h2 id="keys-title">Keyboard shortcuts</h2>
          <button type="button" className="btn btn-ghost btn-small push" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="keys-groups">
          {GROUPS.map((group) => (
            <section key={group} className="keys-group" aria-labelledby={`keys-${group.replace(/\W/g, "")}`}>
              <h3 id={`keys-${group.replace(/\W/g, "")}`}>{group}</h3>
              <dl>
                {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                  <div key={s.action} className="keys-row">
                    <dt>
                      <Keys keys={s.keys} />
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
        <p className="small muted keys-foot">
          Shortcuts are off while you type in a text box.
          {FEEDBACK_BUTTON ? (
            <>
              {" "}
              Found a bug, or missing something? The <strong>Feedback</strong> button in the header (<strong>Send feedback</strong> in the user menu on phones) sends a report with the page you are on; it has no shortcut, so it never opens by accident.
            </>
          ) : null}
        </p>
      </div>
    </dialog>
  );
}
