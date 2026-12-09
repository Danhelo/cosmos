// Real commands as a terminal block, each line a button that copies it. The window and the typing sequence are
// 21st.dev's Terminal (components/ui/SequenceTerminal.tsx); the copy buttons are this site's.
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  Terminal as Window,
  TypingAnimation,
} from "@/components/ui/SequenceTerminal";
import { cn } from "@/lib/utils";

/** Copies `text`, falling back to a hidden field and the old command when the clipboard is refused. Returns whether it worked. */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    const ok = document.execCommand("copy");
    field.remove();
    return ok;
  }
}

const swap =
  "transition-[opacity,transform] duration-200 ease-out-soft motion-reduce:transition-none";

/**
 * A terminal block on the page colour. Each line is a button: pressing it copies the command (never the
 * `$`), and the prompt turns into a tick for a moment. On a phone a long command wraps inside its line (the
 * whole command is still what is copied), so nothing is cut off at the frame's edge and the page never scrolls
 * sideways.
 */
export function Terminal({
  lines,
  className,
}: {
  lines: readonly string[];
  className?: string;
}) {
  const [copied, setCopied] = useState<number | null>(null);
  const timer = useRef<number>();

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async (i: number) => {
    if (!(await copyText(lines[i]))) return;
    setCopied(i);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 1600);
  };

  return (
    <div className={cn("min-w-0", className)}>
      <Window>
        {lines.map((line, i) => (
          <div key={line}>
            <button
              type="button"
              onClick={() => copy(i)}
              aria-label={`Copy command: ${line}`}
              className={cn(
                "flex min-h-11 w-full cursor-pointer items-start gap-3 px-5 py-2.5 text-left max-[480px]:px-4",
                "font-mono text-[13px] leading-[1.6] text-fg sm:text-[14px]",
                "transition-colors duration-200 ease-out-soft hover:bg-fg/[0.04] motion-reduce:transition-none",
                // Inside the scrolling block the ring is drawn within the line, so the block never clips it.
                "focus-visible:rounded-[10px] focus-visible:outline-offset-[-4px]",
              )}
            >
              <span
                aria-hidden="true"
                className="relative inline-flex h-[1.6em] w-[1ch] shrink-0 items-center justify-center select-none"
              >
                <span
                  className={cn(
                    "inline-block text-muted",
                    swap,
                    copied === i && "scale-75 opacity-0",
                  )}
                >
                  $
                </span>
                <Check
                  size={14}
                  strokeWidth={2.25}
                  className={cn(
                    "absolute top-1/2 left-1/2 -translate-1/2 text-ok",
                    swap,
                    copied !== i && "scale-75 opacity-0",
                  )}
                />
              </span>
              <TypingAnimation
                duration={22}
                className="min-h-[1.6em] min-w-0 flex-1 whitespace-pre max-[480px]:whitespace-pre-wrap max-[480px]:[overflow-wrap:anywhere]"
              >
                {line}
              </TypingAnimation>
            </button>
          </div>
        ))}
      </Window>
      <span role="status" className="sr-only">
        {copied !== null ? "Copied" : ""}
      </span>
    </div>
  );
}
