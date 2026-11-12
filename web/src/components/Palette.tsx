// The command palette (docs/specs/14 §2.6). Package 14-B lands the frame's names as a stub; package 14-C builds
// the palette, its provider and the global chords (⌘K, ⌘J).
import type { ReactNode } from "react";

/** Holds the palette's state for the app and review layouts. Stub until 14-C: renders its children. */
export function PaletteProvider({ children }: { children: ReactNode; review?: boolean }) {
  return <>{children}</>;
}

/** The palette's `<dialog>`. Stub until 14-C: nothing. */
export function Palette() {
  return null;
}

/** ⌘K / Ctrl+K and ⌘J / Ctrl+J, read before the other shortcuts. Stub until 14-C. */
export function useGlobalChords(): void {}
