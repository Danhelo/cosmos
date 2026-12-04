// Written for this site: a command as a plain line that copies when pressed, the footer's pattern. No 21st.dev code is used here.
import { Check } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

const swap = "transition-[opacity,transform] duration-200 ease-out-soft motion-reduce:transition-none";

/** A command as plain mono text. Pressing it copies it, and the prompt turns into a tick for a moment. */
export function Command({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>();

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // No clipboard permission: fall back to a hidden field and the old command.
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("readonly", "");
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.appendChild(field);
      field.select();
      const ok = document.execCommand("copy");
      field.remove();
      if (!ok) return;
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className={cn("min-w-0", className)}>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy command: ${text}`}
        className={cn(
          "-mx-3 flex min-h-11 max-w-[calc(100%+24px)] cursor-pointer items-baseline gap-2.5 rounded-full px-3 py-2.5",
          "text-left font-mono text-[13px] leading-[1.6] text-fg-2",
          "transition-colors duration-200 ease-out-soft hover:text-fg motion-reduce:transition-none",
        )}
      >
        <span aria-hidden="true" className="relative inline-block w-[1ch] shrink-0 select-none">
          <span className={cn("inline-block text-muted", swap, copied && "scale-75 opacity-0")}>$</span>
          <Check
            size={13}
            strokeWidth={2.25}
            className={cn("absolute -left-0.5 top-1/2 -translate-y-1/2 text-ok", swap, !copied && "scale-75 opacity-0")}
          />
        </span>
        {/* A line breaks between flags, never inside one. */}
        <span className="min-w-0">
          {text.split(/ (?=--)/).map((part, i) => (
            <Fragment key={i}>
              {i > 0 && " "}
              <span className="whitespace-nowrap">{part}</span>
            </Fragment>
          ))}
        </span>
      </button>
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}
