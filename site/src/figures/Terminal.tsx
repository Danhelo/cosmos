// Written for this site: real commands as a terminal block, each line a button that copies it. No 21st.dev code is used here.
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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

const swap = "transition-[opacity,transform] duration-200 ease-out-soft motion-reduce:transition-none";

/**
 * A terminal block on the page colour. Each line is a button: pressing it copies the command (never the
 * `$`), and the prompt turns into a tick for a moment. Lines never wrap; on a narrow screen the block
 * scrolls sideways inside itself, so the page never does.
 */
export function Terminal({ lines, className }: { lines: readonly string[]; className?: string }) {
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
    <div className={cn("min-w-0 rounded-[14px] border border-line bg-bg", className)}>
      <div className="overflow-x-auto overscroll-x-contain py-2">
        <ul className="w-max min-w-full">
          {lines.map((line, i) => (
            <li key={line}>
              <button
                type="button"
                onClick={() => copy(i)}
                aria-label={`Copy command: ${line}`}
                className={cn(
                  "flex min-h-11 w-full cursor-pointer items-center gap-3 px-5 py-2 text-left whitespace-pre",
                  "font-mono text-[13px] leading-[1.6] text-fg sm:text-[14px]",
                  "transition-colors duration-200 ease-out-soft hover:bg-fg/[0.04] motion-reduce:transition-none",
                  // Inside the scrolling block the ring is drawn within the line, so the block never clips it.
                  "focus-visible:rounded-[10px] focus-visible:outline-offset-[-4px]",
                )}
              >
                <span aria-hidden="true" className="relative inline-flex w-[1ch] shrink-0 justify-center select-none">
                  <span className={cn("inline-block text-muted", swap, copied === i && "scale-75 opacity-0")}>$</span>
                  <Check
                    size={14}
                    strokeWidth={2.25}
                    className={cn("absolute top-1/2 left-1/2 -translate-1/2 text-ok", swap, copied !== i && "scale-75 opacity-0")}
                  />
                </span>
                <span>{line}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <span role="status" className="sr-only">
        {copied !== null ? "Copied" : ""}
      </span>
    </div>
  );
}
