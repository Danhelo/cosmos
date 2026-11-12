// The command palette's actions and words (docs/specs/14 §2.6, §5.5). Package 14-B lands these signatures as a
// stub so the shell and the pages can call them; package 14-C builds them (the action stack and registry, the
// scoring, the Ask row's agent).
import type { ShellAgent } from "../api";
import type { IconName } from "../components/ui";

export interface PaletteAction {
  id: string;
  label: string;
  keywords?: string[];
  icon?: IconName;
  kbd?: string;
  run?: () => void;
  to?: string;
  href?: string;
  disabled?: boolean;
  /** Also listed in the page's ⋯ menu (usePageOverflowActions). */
  overflow?: boolean;
}

/** A page's actions, while it is mounted (a stack, newest page first). Stub until 14-C. */
export function usePaletteActions(_actions: PaletteAction[]): void {}

/** App-wide actions from a feature, keyed by `source` (registering again replaces them); returns unregister.
 * Stub until 14-C. */
export function registerPaletteActions(_source: string, _actions: PaletteAction[]): () => void {
  return () => undefined;
}

/** The registered actions with `overflow`, the page's then the app's. Stub until 14-C. */
export function usePageOverflowActions(): PaletteAction[] {
  return [];
}

/** Opens the palette, with `text` typed. Stub until 14-C. */
export function openPalette(_text?: string): void {}

/** Whether typed text reads as a question for the Ask row. Stub until 14-C. */
export function looksLikeQuestion(_q: string): boolean {
  return false;
}

/** How well `label` matches `q`: 3 prefix, 2 word prefix, 1 substring, 0. Stub until 14-C. */
export function score(_label: string, _q: string): number {
  return 0;
}

/** The agent the Ask row asks in `project`. Stub until 14-C. */
export function askAgent(_project: string, _agents: ShellAgent[]): ShellAgent | undefined {
  return undefined;
}

/** `@handle ` at the start of the text picks that agent. Stub until 14-C. */
export function parseAsk(text: string, _agents: ShellAgent[]): { agent?: ShellAgent; text: string } {
  return { text };
}

function platform(): string {
  if (typeof navigator === "undefined") return "";
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return data?.platform ?? navigator.platform ?? "";
}

/** Apple platforms show ⌘ for the palette's and the panel's chords; the rest Ctrl. */
export const isApple: boolean = /mac|iphone|ipad|ipod/i.test(platform());
