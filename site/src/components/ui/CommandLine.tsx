// Written for this site: a command with a copy button. No 21st.dev code is used here.
import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

type CommandLineProps = {
  text: string;
  /** Show a shell prompt before the command. */
  prompt?: boolean;
  className?: string;
};

/** One command in mono with a copy button. Every command on the page uses this. */
export function CommandLine({ text, prompt, className }: CommandLineProps) {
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
    <div
      className={cn(
        "flex items-center gap-1 rounded-2xl border border-line bg-surface py-1 pl-5 pr-1 sm:pl-6",
        className,
      )}
    >
      <code className="flex min-w-0 flex-1 gap-3 py-2.5 font-mono text-[13px] leading-[1.6] text-fg">
        {prompt && (
          <span aria-hidden="true" className="select-none text-muted">
            $
          </span>
        )}
        <span className="min-w-0 break-words">{text}</span>
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? "Copied" : `Copy command: ${text}`}
        className={cn(
          "relative grid size-11 shrink-0 cursor-pointer place-items-center rounded-xl text-fg-2",
          "transition-[background-color,color,transform] duration-200 ease-out-soft",
          "hover:bg-surface-3 hover:text-fg focus-visible:rounded-xl active:scale-[0.94] motion-reduce:transition-none",
        )}
      >
        <Copy
          aria-hidden="true"
          size={16}
          strokeWidth={1.75}
          className={cn(
            "absolute transition-[opacity,transform] duration-200 ease-out-soft motion-reduce:transition-none",
            copied && "scale-75 opacity-0",
          )}
        />
        <Check
          aria-hidden="true"
          size={16}
          strokeWidth={2}
          className={cn(
            "absolute text-ok transition-[opacity,transform] duration-200 ease-out-soft motion-reduce:transition-none",
            !copied && "scale-75 opacity-0",
          )}
        />
      </button>
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}
