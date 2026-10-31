import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui/Icon";
import { useToast } from "./ui/Toast";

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
 * A copy button: "Copied" in place for a moment, or a toast saying the copy failed (inside a ToastProvider).
 * With `icon`, narrow screens show only a link icon (the label stays for screen readers).
 */
export function CopyButton({ text, label = "Copy", className = "", icon = false }: { text: string | (() => string); label?: string; className?: string; icon?: boolean }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const click = async () => {
    const ok = await copyText(typeof text === "function" ? text() : text);
    if (ok) {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    } else {
      toast({ message: "Copy failed: select the text and copy it yourself", tone: "danger" });
    }
  };
  return (
    <button type="button" className={`btn btn-ghost btn-small ${className}${icon ? " copy-with-icon" : ""}`} onClick={click} aria-live="polite" title={icon ? label : undefined}>
      {icon ? <Icon name={copied ? "check" : "link"} size={14} className="copy-icon" /> : null}
      <span className="copy-label">{copied ? "Copied" : label}</span>
    </button>
  );
}
