// Written for this site: the command that runs an audit, and the project links. No 21st.dev code is used here.
// (The upload command sits beside the cosmos button, just above, so it is not repeated here.)
import { Command } from "@/figures/Command";
import { commands } from "@/lib/facts";
import { links } from "@/lib/links";

const footerLinks = [
  { label: "Orbit", href: links.orbit },
  { label: "Inspect", href: links.inspect },
  { label: "GitHub", href: links.rover },
] as const;

export function Footer() {
  return (
    <footer id="start" className="bg-bg pb-[12vh]">
      <div className="mx-auto w-full max-w-[1120px] px-6">
        <div className="flex flex-col gap-y-6 border-t border-line pt-10 lg:flex-row lg:items-baseline lg:justify-between lg:gap-x-10">
          <Command text={commands.audit} />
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
