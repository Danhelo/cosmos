// Print's DOM side (lib/print.ts holds the pure parts; styles/print.css draws the paper): the prepare step around
// every print, installed once by main.tsx; the Print command of a document's ⋯ menu and the palette; the source
// line at the end of the paper; a time that reads as a date on paper.
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useShare } from "../hooks";
import { formatDate, timeAgo } from "../lib/format";
import { chord, usePaletteActions } from "../lib/palette";
import { PRINT_ACTION_ID, printSource } from "../lib/print";

/** The longest the command waits for the document's images before it prints anyway. */
const IMAGE_WAIT_MS = 2000;

/** Readies the page for paper: lazy images load now, and the `<details>` marked `data-print-open` (a margin's
 * `n more checks`) open; returns the images. Each `<details>` it opens is remembered, so `afterprint` closes
 * exactly those. */
function prepare(): HTMLImageElement[] {
  const images = [...document.querySelectorAll<HTMLImageElement>('#main img[loading="lazy"]')];
  for (const img of images) img.loading = "eager";
  for (const details of document.querySelectorAll<HTMLDetailsElement>("details[data-print-open]:not([open])")) {
    details.open = true;
    opened.add(details);
  }
  return [...document.querySelectorAll<HTMLImageElement>("#main img")];
}

const opened = new Set<HTMLDetailsElement>();
let installed = false;

/** The prepare step for any print, the menu's or the browser's own (⌘P): once for the whole app, share links
 * included. */
export function installPrintPrep(): void {
  if (installed) return;
  installed = true;
  window.addEventListener("beforeprint", () => void prepare());
  window.addEventListener("afterprint", () => {
    for (const details of opened) details.open = false;
    opened.clear();
  });
}

/** Prints the page once its images are in (or after IMAGE_WAIT_MS). */
export async function printDocument(): Promise<void> {
  const images = prepare();
  const decoded = Promise.allSettled(images.map((img) => img.decode()));
  await Promise.race([decoded, new Promise((resolve) => window.setTimeout(resolve, IMAGE_WAIT_MS))]);
  window.print();
}

/** The document's Print command, in the palette and its ⋯ menu, while `enabled`. It runs after the menu has
 * closed and given focus back to ⋯. */
export function usePrintAction(enabled: boolean): void {
  usePaletteActions(enabled ? [{ id: PRINT_ACTION_ID, label: "Print", kbd: chord("P"), overflow: true, run: () => window.setTimeout(() => void printDocument(), 0) }] : []);
}

/** The paper's last line: where the document lives (never a share link's address, which holds its token). */
export function PrintSource(): ReactNode {
  const { pathname, search } = useLocation();
  const shared = !!useShare();
  return <p className="print-only print-source">{printSource({ origin: window.location.origin, pathname, search, shared })}</p>;
}

/** A time as the screen says it ("3d ago") and, on paper, where that would go stale, as a date. */
export function PrintedTime({ at }: { at: string | null | undefined }): ReactNode {
  return (
    <>
      <span className="screen-only">{timeAgo(at)}</span>
      <span className="print-only">{formatDate(at)}</span>
    </>
  );
}
