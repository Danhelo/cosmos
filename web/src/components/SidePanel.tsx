// The side panel (docs/specs/14 §2.7). Package 14-B lands the frame's names as a stub; package 14-D builds the
// panel, its provider and its Details tab, and spec 15 fills Threads and Ask.
import type { ReactNode } from "react";

/** Holds the panel's state and the page's registration. Stub until 14-D: renders its children. */
export function PanelProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/** `aside.side-panel` beside `main`. Stub until 14-D: nothing. */
export function SidePanel() {
  return null;
}
