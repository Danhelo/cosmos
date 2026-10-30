import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "./cx";
import { ConfirmDialog, type ConfirmOptions } from "./Dialog";

export type ToastInput = {
  message: ReactNode;
  /** An action button, for example Undo. */
  action?: { label: string; onClick: () => void };
  /** How long it stays, in ms (default 4000). */
  duration?: number;
};
type Toast = ToastInput & { id: number };

type Ui = { toast: (t: ToastInput | string) => void; confirm: (o: ConfirmOptions) => Promise<boolean> };
const UiContext = createContext<Ui | null>(null);

const MAX = 3;

/**
 * Mounts the toasts (bottom right, or bottom centre on phones; at most three; polite) and the shared
 * confirmation dialog behind `useConfirm()`. Mounted once per app shell.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  // one timer per toast on screen, oldest first (a Map keeps insertion order)
  const timers = useRef(new Map<number, number>());
  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
  }, []);
  const toast = useCallback(
    (input: ToastInput | string) => {
      const t: Toast = { ...(typeof input === "string" ? { message: input } : input), id: next.current++ };
      setToasts((list) => [...list, t].slice(-MAX));
      timers.current.set(t.id, window.setTimeout(() => dismiss(t.id), t.duration ?? 4000));
      // the toasts pushed out by this one go now: stop their timers too
      for (const id of [...timers.current.keys()].slice(0, -MAX)) {
        window.clearTimeout(timers.current.get(id));
        timers.current.delete(id);
      }
    },
    [dismiss],
  );
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const [asking, setAsking] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setAsking({ ...o, resolve })), []);
  const answer = (ok: boolean) => {
    asking?.resolve(ok);
    setAsking(null);
  };

  const ui = useMemo(() => ({ toast, confirm }), [toast, confirm]);
  return (
    <UiContext.Provider value={ui}>
      {children}
      <div className="toasts" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div key={t.id} className={cx("toast")} role="status">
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
      <ConfirmDialog open={asking !== null} title={asking?.title ?? ""} body={asking?.body} confirmLabel={asking?.confirmLabel} danger={asking?.danger} typeToConfirm={asking?.typeToConfirm} onCancel={() => answer(false)} onConfirm={() => answer(true)} />
    </UiContext.Provider>
  );
}

/** `toast("Saved")` or `toast({ message, action })`. Outside a ToastProvider it does nothing. */
export function useToast(): Ui["toast"] {
  return useContext(UiContext)?.toast ?? noop;
}

/** `if (await confirm({ title, body, confirmLabel })) …`. Outside a ToastProvider it falls back to window.confirm. */
export function useConfirm(): Ui["confirm"] {
  return useContext(UiContext)?.confirm ?? fallbackConfirm;
}

const noop = () => undefined;
const fallbackConfirm = async (o: ConfirmOptions) => window.confirm(typeof o.title === "string" ? o.title : "Are you sure?");
