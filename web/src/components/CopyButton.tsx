import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui/Icon";
import { useToast, type ToastInput } from "./ui/Toast";

/**
 * The toast for a copy the browser refused: the cause, and the text in a read-only field that selects itself
 * when it gets focus, so it can still be copied by hand. It stays 12 s (the clock stops while it has focus).
 */
export function copyFailed(value: string): ToastInput {
  return {
    tone: "danger",
    duration: 12000,
    message: (
      <>
        Couldn't copy: the browser blocked the clipboard. Copy it from here:
        <input className="toast-copy-field" readOnly value={value} aria-label="The text to copy" spellCheck={false} onFocus={(e) => e.currentTarget.select()} />
      </>
    ),
  };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/**
 * A copy button: "Copied" with a check in place for a moment (M19: both labels share one grid cell, so the
 * button keeps its width), or a toast saying the copy failed (inside a ToastProvider) with the text in a
 * read-only field, selected when it gets focus, so it can still be copied by hand (most copy buttons copy a
 * link that is not on the page). With `icon`, narrow screens show only a link icon (the
 * label stays for screen readers).
 */
export function CopyButton({ text, label = "Copy", context, className = "", icon = false }: {
  text: string | (() => string);
  label?: string;
  /** What is copied, for screen readers, where the same button repeats ("to message #3"): read after the label. */
  context?: string;
  className?: string;
  icon?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const click = async () => {
    const value = typeof text === "function" ? text() : text;
    const ok = await copyText(value);
    if (ok) {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    } else {
      toast(copyFailed(value));
    }
  };
  return (
    <button type="button" className={`btn btn-ghost btn-small ${className}${icon ? " copy-with-icon" : ""}`} onClick={click} aria-live="polite" title={icon ? label : undefined}>
      {icon ? <Icon name={copied ? "check" : "link"} size={14} className="copy-icon" /> : null}
      <span className="copy-label copy-stack">
        <span aria-hidden={copied ? "true" : undefined}>{label}</span>
        <span aria-hidden={copied ? undefined : "true"}>
          <Icon name="check" size={14} />
          Copied
        </span>
      </span>
      {context && !copied ? <span className="sr-only"> {context}</span> : null}
    </button>
  );
}
