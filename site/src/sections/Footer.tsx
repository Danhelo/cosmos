// Written for this site: two commands that copy on click, and the project links. No 21st.dev code is used here.
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { commands } from "@/lib/facts";
import { links } from "@/lib/links";
import { cn } from "@/lib/utils";

const footerLinks = [
  { label: "Orbit", href: links.orbit },
  { label: "Inspect", href: links.inspect },
  { label: "GitHub", href: links.rover },
] as const;

const swap = "transition-[opacity,transform] duration-200 ease-out-soft motion-reduce:transition-none";

/** A command as plain mono text. Pressing it copies it, and the prompt turns into a tick for a moment. */
function Command({ text }: { text: string }) {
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
    <li className="min-w-0 sm:shrink-0">
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy command: ${text}`}
        className={cn(
          "group -mx-3 flex min-h-11 max-w-full cursor-pointer sm:max-w-none sm:shrink-0 items-baseline gap-2.5 rounded-full px-3 py-2.5",
          "text-left font-mono text-[12px] leading-[1.6] text-fg-2 sm:text-[13px]",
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
        <span className="min-w-0 break-words min-[380px]:whitespace-nowrap">{text}</span>
      </button>
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </li>
  );
}

export function Footer() {
  return (
    <footer id="start" className="bg-bg pb-[12vh]">
      <div className="mx-auto w-full max-w-[1120px] px-6">
        <div className="flex flex-col gap-y-6 border-t border-line pt-10 lg:flex-row lg:items-baseline lg:justify-between lg:gap-x-10">
          <ul className="m-0 flex min-w-0 list-none flex-col gap-x-10 p-0 sm:flex-row sm:flex-wrap">
            <Command text={commands.audit} />
            <Command text={commands.upload} />
          </ul>
          <nav aria-label="Projects" className="-mx-3 flex shrink-0 flex-wrap lg:justify-end">
            {footerLinks.map((link) => (
              <a
                key={link.label}
                href={link.href}
                className="inline-flex min-h-11 items-center rounded-full px-3 text-[14px] leading-none text-fg-2 transition-colors duration-200 ease-out-soft hover:text-fg motion-reduce:transition-none"
              >
                {link.label}
              </a>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  );
}
