import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "./cx";
import { ConfirmDialog, type ConfirmOptions } from "./Dialog";
import { Icon } from "./Icon";

export type ToastInput = {
  message: ReactNode;
  /** An action button, for example Undo. */
  action?: { label: string; onClick: () => void };
  /** How long it stays, in ms (default 4000; 6000 with an action). The time stops while the pointer or the
   * keyboard focus is on the toasts. */
  duration?: number;
  /** `ok` adds a check ("Saved"); `danger` a failure's icon ("Copy failed"), and it is announced at once
   * (role alert) instead of politely. Without a tone the toast is a plain note. */
  tone?: "ok" | "danger";
};
type Toast = ToastInput & { id: number };

type Ui = { toast: (t: ToastInput | string) => void; confirm: (o: ConfirmOptions) => Promise<boolean> };
const UiContext = createContext<Ui | null>(null);

const MAX = 3;
const DURATION = 4000;
const DURATION_ACTION = 6000;
/** When a toast comes back after a pause, it stays at least this long. */
const MIN_LEFT = 1500;

/**
 * Mounts the toasts (bottom right, or bottom centre on phones; at most three; polite) and the shared
 * confirmation dialog behind `useConfirm()`. Mount it once per app shell (Layout, SharedApp); one mounted
 * inside another passes through to the outer one, so there is never a second stack.
 *
 * While a modal dialog is open the page behind it is inert (hidden from screen readers too), so the toasts
 * move into the topmost open dialog: they show above its backdrop, their action can be clicked, and they are
 * announced. Inside a phone's bottom sheet they sit at the top of the screen, off the sheet's buttons.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const outer = useContext(UiContext);
  return outer ? <>{children}</> : <ToastRoot>{children}</ToastRoot>;
}

function ToastRoot({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  // one timer per toast on screen, and when it ends; a Map keeps them oldest first
  const timers = useRef(new Map<number, { timer: number; ends: number; left: number }>());
  const paused = useRef(false);
  const hovered = useRef(false);
  const host = useTopModal();

  const stop = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t) window.clearTimeout(t.timer);
    timers.current.delete(id);
  }, []);
  const dismiss = useCallback(
    (id: number) => {
      setToasts((list) => list.filter((t) => t.id !== id));
      stop(id);
    },
    [stop],
  );
  const start = useCallback(
    (id: number, ms: number) => {
      const old = timers.current.get(id);
      if (old) window.clearTimeout(old.timer);
      const timer = paused.current ? 0 : window.setTimeout(() => dismiss(id), ms);
      timers.current.set(id, { timer, ends: Date.now() + ms, left: ms });
    },
    [dismiss],
  );
  const toast = useCallback(
    (input: ToastInput | string) => {
      const t: Toast = { ...(typeof input === "string" ? { message: input } : input), id: next.current++ };
      const ms = t.duration ?? (t.action ? DURATION_ACTION : DURATION);
      setToasts((list) => {
        // the same note again ("Copied" twice) replaces the one on screen instead of stacking
        const same = typeof t.message === "string" && !t.action ? list.filter((o) => o.message === t.message && !o.action && o.tone === t.tone) : [];
        for (const o of same) stop(o.id);
        const kept = [...list.filter((o) => !same.includes(o)), t];
        // the toasts pushed out by this one go now: stop their timers too
        for (const o of kept.slice(0, -MAX)) stop(o.id);
        return kept.slice(-MAX);
      });
      start(t.id, ms);
    },
    [start, stop],
  );
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((t) => window.clearTimeout(t.timer));
  }, []);

  // the pointer or the focus on the toasts stops the clock; leaving them starts it again with what was left
  const pause = useCallback(() => {
    if (paused.current) return;
    paused.current = true;
    const now = Date.now();
    for (const t of timers.current.values()) {
      window.clearTimeout(t.timer);
      t.left = Math.max(t.ends - now, 0);
    }
  }, []);
  const resume = useCallback(() => {
    if (!paused.current) return;
    paused.current = false;
    for (const [id, t] of [...timers.current]) start(id, Math.max(t.left, MIN_LEFT));
  }, [start]);

  const [asking, setAsking] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const pending = useRef<((ok: boolean) => void) | null>(null);
  const confirm = useCallback(
    (o: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        // a second question while one is open: the first one is answered "no"
        pending.current?.(false);
        pending.current = resolve;
        setAsking({ ...o, resolve });
      }),
    [],
  );
  const answer = (ok: boolean) => {
    asking?.resolve(ok);
    if (pending.current === asking?.resolve) pending.current = null;
    setAsking(null);
  };
  useEffect(() => () => pending.current?.(false), []);

  const ui = useMemo(() => ({ toast, confirm }), [toast, confirm]);
  const stack = (
    <div
      className="toasts"
      aria-live="polite"
      aria-relevant="additions"
      onMouseEnter={() => {
        hovered.current = true;
        pause();
      }}
      onMouseLeave={() => {
        hovered.current = false;
        if (!document.activeElement?.closest(".toasts")) resume();
      }}
      onFocus={pause}
      onBlur={(e) => {
        if (!hovered.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) resume();
      }}
    >
      {toasts.map((t) => (
        <div key={t.id} className={cx("toast", t.tone && `toast-${t.tone}`)} role={t.tone === "danger" ? "alert" : undefined}>
          {t.tone ? <Icon name={t.tone === "danger" ? "octagon-x" : "circle-check"} className="toast-icon" /> : null}
          <span className="toast-message">{t.message}</span>
          {t.action ? (
            <button
              type="button"
              className="toast-action link-button"
              onClick={() => {
                t.action!.onClick();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
  return (
    <UiContext.Provider value={ui}>
      {children}
      {typeof document === "undefined" ? null : createPortal(stack, host ?? document.body)}
      <ConfirmDialog
        open={asking !== null}
        title={asking?.title ?? ""}
        body={asking?.body}
        confirmLabel={asking?.confirmLabel}
        danger={asking?.danger}
        typeToConfirm={asking?.typeToConfirm}
        onCancel={() => answer(false)}
        onConfirm={() => answer(true)}
      />
    </UiContext.Provider>
  );
}

/** The topmost open modal dialog, kept up to date as dialogs open and close; null when none is open. */
function useTopModal(): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const find = () => setHost(topModal());
    find();
    // only the `open` attribute: cheap, whatever else the page changes
    const observer = new MutationObserver(find);
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
    return () => observer.disconnect();
  }, []);
  return host?.isConnected ? host : null;
}

function topModal(): HTMLElement | null {
  const open = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter((d) => {
    try {
      return d.matches(":modal");
    } catch {
      return false;
    }
  });
  return open[open.length - 1] ?? null;
}

/**
 * `toast("Saved")` or `toast({ message, action, tone })`: a short note at the bottom of the screen, for what an
 * action did ("Copied", "Saved as …", "Token created", "Deleted" with Undo). Outside a ToastProvider it does
 * nothing.
 */
export function useToast(): Ui["toast"] {
  return useContext(UiContext)?.toast ?? noop;
}

/**
 * `if (await confirm({ title, body, confirmLabel })) …`: the kit's ConfirmDialog (the consequence, Cancel and
 * a danger primary; `typeToConfirm` for the worst ones), answered true or false. Focus goes back to the
 * control that asked. Outside a ToastProvider it falls back to window.confirm.
 */
export function useConfirm(): Ui["confirm"] {
  return useContext(UiContext)?.confirm ?? fallbackConfirm;
}

const noop = () => undefined;
const fallbackConfirm = async (o: ConfirmOptions) => window.confirm(typeof o.title === "string" ? o.title : "Are you sure?");
