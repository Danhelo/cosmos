// Print (docs/specs/redesign/RULINGS.md, seventh round): a write-up, a Markdown report, an image or a page prints as
// light paper whatever the theme (styles/print.css), with one source line at its end. The pure parts: what that
// line says and which report views offer the Print command. components/Print.tsx is the DOM side.

export const PRINT_ACTION_ID = "doc.print";

/** The parameters the source line leaves out: what opens the side panel, a thread, a comment or an ask, which say
 * where the reader was, not what the document is. */
export const PRINT_DROP = ["panel", "thread", "comment", "ask"] as const;

/** The source line at the end of the paper: `cosmos · <address>` without the hash or PRINT_DROP. A share link's
 * address is its token, so paper that leaves the team says `cosmos · shared link` and never the address. */
export function printSource(p: { origin: string; pathname: string; search: string; shared: boolean }): string {
  if (p.shared) return "cosmos · shared link";
  // the kept parameters as written, in order (URLSearchParams would encode them again)
  const drop = new Set<string>(PRINT_DROP);
  const kept = p.search
    .replace(/^\?/, "")
    .split("&")
    .filter((pair) => pair && !drop.has(decodeName(pair.split("=")[0]!)));
  const search = kept.join("&");
  return `cosmos · ${p.origin}${p.pathname}${search ? `?${search}` : ""}`;
}

function decodeName(name: string): string {
  try {
    return decodeURIComponent(name.replace(/\+/g, " "));
  } catch {
    return name;
  }
}

/** Whether a report view offers Print: a Markdown report or an image, never while veiled. An uploaded HTML page is
 * sandboxed and cannot be printed from cosmos; `Open in a new tab` prints it. */
export function printable(view: { veiled?: boolean; kind?: "markdown" | "image" | "html" } | null | undefined): boolean {
  if (!view || view.veiled) return false;
  return view.kind === "markdown" || view.kind === "image";
}
