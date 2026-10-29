// The feedback button and its dialog (docs/specs/07-feedback.md): a bug, an idea or a question from any page,
// with the page details shown, part by part, before they are sent.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ApiError, api, type FeedbackContext as ReportContext, type FeedbackKind } from "../api";
import { useCurrentProject, useMe, useReloadMe } from "../hooks";
import {
  KINDS,
  MAX_BODY,
  MAX_SCREENSHOT_BYTES,
  base64Bytes,
  clientErrors,
  collectContext,
  contextParts,
  factsFor,
  pageContext,
  withoutParts,
  type Environment,
} from "../lib/feedback";
import { formatBytes } from "../lib/format";

/** Dispatched on `window` after a report is sent, so a page listing reports can reload. */
export const FEEDBACK_SENT = "cosmos:feedback-sent";

const OpenFeedback = createContext<() => void>(() => undefined);
/** Open the feedback dialog. */
export const useOpenFeedback = () => useContext(OpenFeedback);

const VERSION: string | undefined = import.meta.env.VITE_COSMOS_VERSION || undefined;
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

export function KindIcon({ kind, size = 14 }: { kind: FeedbackKind; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": true, className: "kind-icon" } as const;
  const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  if (kind === "bug") {
    return (
      <svg {...common}>
        <path {...stroke} d="M5.5 4.5a2.5 2.5 0 0 1 5 0M4.5 6.5h7v3a3.5 3.5 0 0 1-7 0zM8 7v5.5M2.5 6l2 1M13.5 6l-2 1M2 10h2.5M14 10h-2.5M3 14l2-1.6M13 14l-2-1.6" />
      </svg>
    );
  }
  if (kind === "idea") {
    return (
      <svg {...common}>
        <path {...stroke} d="M6 12.5h4M6.5 14.5h3M8 1.5a4.5 4.5 0 0 0-2.6 8.2c.4.3.6.7.6 1.2v.1h4v-.1c0-.5.2-.9.6-1.2A4.5 4.5 0 0 0 8 1.5z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle {...stroke} cx="8" cy="8" r="6.3" />
      <path {...stroke} d="M6.3 6.2a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.8.6-.8 1.1v.4" />
      <circle cx="8" cy="11.6" r=".8" fill="currentColor" />
    </svg>
  );
}

function FeedbackIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" className="feedback-icon">
      <path d="M2.5 3.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H7l-3 2.5V11H3.5a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M5.5 5.8h5M5.5 8h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** The header's Feedback button (an icon and a label; on phones the user menu has it instead). */
export function FeedbackButton() {
  const open = useOpenFeedback();
  return (
    <button type="button" className="btn btn-ghost btn-small feedback-button" onClick={open} aria-label="Feedback" title="Report a bug, share an idea or ask a question">
      <FeedbackIcon />
      <span className="feedback-label">Feedback</span>
    </button>
  );
}

function currentTheme(): string {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === "light" || chosen === "dark") return chosen;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function environment(serverVersion: string | undefined): Environment {
  return {
    appVersion: VERSION,
    serverVersion,
    userAgent: navigator.userAgent,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    pixelRatio: window.devicePixelRatio,
    theme: currentTheme(),
    errors: clientErrors.list(),
  };
}

/**
 * A PNG of what the reporter sees (the viewport), without the dialog itself. html-to-image is loaded only
 * now, so it does not grow the main bundle; images from other sites are left out (the page's CSP would
 * refuse to fetch them anyway).
 */
async function takeScreenshot(skip: Element | null): Promise<string> {
  const { toPng } = await import("html-to-image");
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const keep = (node: HTMLElement) => {
    if (node === skip) return false;
    if (node instanceof HTMLImageElement) {
      const src = node.currentSrc || node.src;
      return src.startsWith("data:") || new URL(src, window.location.href).origin === window.location.origin;
    }
    return true;
  };
  const shoot = (pixelRatio: number) =>
    toPng(document.body, {
      width,
      height,
      pixelRatio,
      skipFonts: true,
      cacheBust: false,
      imagePlaceholder: PIXEL,
      backgroundColor: getComputedStyle(document.body).backgroundColor,
      filter: keep,
      style: { transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)`, transformOrigin: "0 0" },
    });
  const png = await shoot(Math.min(window.devicePixelRatio || 1, 2));
  return base64Bytes(png) > MAX_SCREENSHOT_BYTES ? shoot(1) : png;
}

/** What went wrong sending, in words the reporter can act on. Their text stays in the dialog. */
function sendError(error: unknown): string {
  if (!(error instanceof ApiError)) return "cosmos could not be reached. Your text is kept: try again in a moment.";
  if (error.status === 429) return "You have sent 10 reports in the last hour. Your text is kept: please send it a little later.";
  if (error.status === 413) return "The screenshot is over 5 MB. Untick it and send again.";
  return error.message;
}

type Shot = { state: "off" } | { state: "taking" } | { state: "ready"; png: string } | { state: "failed"; message: string };

function FeedbackDialog({ open, opened, onClose, onClosed }: { open: boolean; opened: number; onClose: () => void; onClosed: () => void }) {
  const me = useMe();
  const reloadMe = useReloadMe();
  const location = useLocation();
  const { slug } = useCurrentProject();
  const ref = useRef<HTMLDialogElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  // The draft (kind and text) outlives closing the dialog; the page details are read afresh at each open.
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [body, setBody] = useState("");
  const [context, setContext] = useState<ReportContext>({});
  const [details, setDetails] = useState(true);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [shot, setShot] = useState<Shot>({ state: "off" });
  const shotTicket = useRef(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<number>();

  const page = useRef({ location, slug, version: me?.version });
  page.current = { location, slug, version: me?.version };
  // A layout effect, so the dialog never shows the previous page's details, even for a frame.
  useLayoutEffect(() => {
    if (!opened) return;
    const { location: at, slug: project, version } = page.current;
    setContext(collectContext(pageContext(at, project, factsFor(at.pathname)), environment(version)));
    setRemoved(new Set());
    shotTicket.current += 1;
    setShot({ state: "off" });
    setError(undefined);
    setSent(undefined);
  }, [opened]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      textRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);
  useEffect(() => {
    if (sent !== undefined) doneRef.current?.focus();
  }, [sent]);

  const parts = useMemo(() => contextParts(context), [context]);
  const shown = parts.filter((part) => !removed.has(part.key));
  const label = KINDS.find((k) => k.kind === kind)!;

  const toggleShot = async (on: boolean) => {
    const ticket = (shotTicket.current += 1);
    if (!on) return setShot({ state: "off" });
    setShot({ state: "taking" });
    try {
      const png = await takeScreenshot(ref.current);
      if (ticket !== shotTicket.current) return;
      const bytes = base64Bytes(png);
      setShot(bytes > MAX_SCREENSHOT_BYTES ? { state: "failed", message: `The screenshot is ${formatBytes(bytes)}, over the 5 MB limit. Send without it.` } : { state: "ready", png });
    } catch {
      if (ticket !== shotTicket.current) return;
      setShot({ state: "failed", message: "This browser could not take a screenshot of the page. Send without it, or describe what you see." });
    }
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = body.trim();
    if (!text || sending || shot.state === "taking") return;
    setSending(true);
    setError(undefined);
    try {
      const sentContext = details ? withoutParts(context, removed) : {};
      const res = await api.sendFeedback({ kind, body: text, context: sentContext, screenshot: shot.state === "ready" ? shot.png : undefined });
      // Errors that went with this report are not sent again with the next one.
      if (sentContext.errors?.length) clientErrors.clear();
      setSent(res.id);
      setBody("");
      shotTicket.current += 1;
      setShot({ state: "off" });
      window.dispatchEvent(new CustomEvent(FEEDBACK_SENT, { detail: res.id }));
      void reloadMe();
    } catch (e) {
      setError(sendError(e));
    } finally {
      setSending(false);
    }
  };

  const remove = (key: string) => setRemoved((prev) => new Set(prev).add(key));
  const nearLimit = body.length > MAX_BODY - 500;

  return (
    <dialog
      ref={ref}
      className="fb-dialog"
      aria-labelledby="fb-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        onClose();
        onClosed();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {sent !== undefined ? (
        <div className="fb-done" role="status">
          <svg className="fb-done-mark" width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
            <circle cx="22" cy="22" r="20" />
            <path d="M13.5 22.5l6 6 11-12" />
          </svg>
          <h2 id="fb-title">Thanks, we got it</h2>
          <p className="muted">
            Report <span className="mono">#{sent}</span> is with the cosmos admins. You can follow its status in <Link to="/settings/feedback" onClick={onClose}>My feedback</Link>.
          </p>
          <div className="fb-done-actions">
            <button type="button" className="btn" onClick={() => setSent(undefined)}>
              Send another
            </button>
            <button type="button" className="btn btn-primary" ref={doneRef} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form className="fb-form" onSubmit={submit} noValidate>
          <header className="fb-head">
            <div>
              <h2 id="fb-title">Send feedback</h2>
              <p className="muted small">Report a bug, share an idea or ask a question. The cosmos admins read every report.</p>
            </div>
            <button type="button" className="btn btn-ghost fb-close" onClick={onClose} aria-label="Close" title="Close (Esc)">
              <CloseIcon />
            </button>
          </header>

          <div className="fb-scroll">
            <fieldset className="fb-kinds">
              <legend className="sr-only">What kind of feedback</legend>
              {KINDS.map((k) => (
                <label key={k.kind} className={`fb-kind fb-kind-${k.kind}${kind === k.kind ? " active" : ""}`}>
                  <input type="radio" name="feedback-kind" value={k.kind} checked={kind === k.kind} onChange={() => setKind(k.kind)} />
                  <KindIcon kind={k.kind} />
                  {k.label}
                </label>
              ))}
            </fieldset>

            <label htmlFor="fb-body" className="sr-only">
              Your {label.label.toLowerCase()}
            </label>
            <textarea
              id="fb-body"
              ref={textRef}
              className="fb-text"
              rows={5}
              maxLength={MAX_BODY}
              placeholder={label.placeholder}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
              }}
            />
            {nearLimit ? (
              <p className={`small fb-count${body.length >= MAX_BODY ? " error-text" : " muted"}`} aria-live="polite">
                {body.length.toLocaleString()} / {MAX_BODY.toLocaleString()} characters
              </p>
            ) : null}

            <section className="fb-section" aria-labelledby="fb-details-label">
              <div className="fb-section-head">
                <label className="check" id="fb-details-label">
                  <input type="checkbox" checked={details} onChange={(e) => setDetails(e.target.checked)} />
                  Include page details
                </label>
                {details ? <span className="muted small">{shown.length ? `${shown.length} of ${parts.length}, sent as listed` : "none left"}</span> : null}
              </div>
              {details ? (
                <>
                  {shown.length ? (
                    <ul className="fb-parts" aria-label="Page details that will be sent">
                      {shown.map((part) => (
                        <li key={part.key} className={part.key.startsWith("error:") ? "fb-part-error" : undefined}>
                          <span className="fb-part-label">{part.label}</span>
                          <span className="fb-part-value mono" title={part.title ?? part.value}>
                            {part.value}
                          </span>
                          <button type="button" className="fb-remove" onClick={() => remove(part.key)} aria-label={`Do not send ${part.label.toLowerCase()}`} title="Do not send this">
                            <CloseIcon size={12} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="small muted fb-note">Nothing from the page will be sent.</p>
                  )}
                  {removed.size ? (
                    <p className="small muted fb-note">
                      {removed.size} left out.{" "}
                      <button type="button" className="link-button" onClick={() => setRemoved(new Set())}>
                        Put back
                      </button>
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="small muted fb-note">Only your text{shot.state === "ready" ? " and the screenshot" : ""} will be sent.</p>
              )}
            </section>

            <section className="fb-section" aria-label="Screenshot">
              <label className="check">
                <input type="checkbox" checked={shot.state !== "off"} disabled={shot.state === "taking"} onChange={(e) => void toggleShot(e.target.checked)} />
                Attach a screenshot
              </label>
              {shot.state === "taking" ? (
                <p className="small muted fb-note fb-taking" role="status">
                  <span className="fb-spinner" aria-hidden="true" /> Taking a screenshot of the page…
                </p>
              ) : null}
              {shot.state === "ready" ? (
                <figure className="fb-shot">
                  <img src={shot.png} alt="The screenshot that will be sent" />
                  <figcaption className="small muted">
                    {formatBytes(base64Bytes(shot.png))} · seen by the cosmos admins only, never put in a GitHub issue
                  </figcaption>
                </figure>
              ) : null}
              {shot.state === "failed" ? <p className="error-text small fb-note">{shot.message}</p> : null}
            </section>
          </div>

          <footer className="fb-foot">
            {error ? (
              <p className="error-text fb-error" role="alert">
                {error}
              </p>
            ) : (
              <span className="muted small fb-hint">Ctrl+Enter sends</span>
            )}
            <div className="fb-actions">
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={!body.trim() || sending || shot.state === "taking"}>
                {sending ? "Sending…" : "Send"}
              </button>
            </div>
          </footer>
        </form>
      )}
    </dialog>
  );
}

/** Puts the feedback dialog on the page and gives every component a way to open it. */
export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(0);
  const trigger = useRef<HTMLElement | null>(null);
  const show = useCallback(() => {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpened((n) => n + 1);
    setOpen(true);
  }, []);
  const hide = useCallback(() => setOpen(false), []);
  // Once the dialog is closed: back where the reporter was, the button or the user menu it was in.
  const restore = useCallback(() => {
    const back = trigger.current;
    const target = back?.isConnected && back.offsetParent ? back : document.querySelector<HTMLElement>(".user-menu > summary");
    target?.focus({ preventScroll: true });
  }, []);
  return (
    <OpenFeedback.Provider value={show}>
      {children}
      <FeedbackDialog open={open} opened={opened} onClose={hide} onClosed={restore} />
    </OpenFeedback.Provider>
  );
}
