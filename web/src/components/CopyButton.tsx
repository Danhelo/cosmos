import { useState } from "react";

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

const LINK_ICON = (
  <svg className="copy-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

/** A copy button; with `icon`, narrow screens show only a link icon (the label stays for screen readers). */
export function CopyButton({ text, label = "Copy", className = "", icon = false }: { text: string | (() => string); label?: string; className?: string; icon?: boolean }) {
  const [copied, setCopied] = useState(false);
  const click = async () => {
    const ok = await copyText(typeof text === "function" ? text() : text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <button type="button" className={`btn btn-ghost btn-small ${className}${icon ? " copy-with-icon" : ""}`} onClick={click} aria-live="polite" title={icon ? label : undefined}>
      {icon ? LINK_ICON : null}
      <span className="copy-label">{copied ? "Copied" : label}</span>
    </button>
  );
}
