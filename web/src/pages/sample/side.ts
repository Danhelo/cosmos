// Where the sample page shows its threads and details (docs/specs/18 §5.2, §5.3): `openSide(tab, target)` opens
// spec 14's side panel on a members' page and the rail on a share link, and `SampleBarSlot` is the sample
// bar's right-hand slot, where the Transcript tab puts its view controls.
import { createContext, useCallback, useContext } from "react";
import { useShare } from "../../hooks";
import { currentRegistration, openPanel, type PanelTab } from "../../lib/sidePanel";
import { useRail, type RailTab } from "./rail";

/** The sample bar's slot (`div.sample-bar-slot`), null where there is none (a blind frame). */
export const SampleBarSlot = createContext<HTMLElement | null>(null);

export const useSampleBarSlot = (): HTMLElement | null => useContext(SampleBarSlot);

/** The rail's tab for a panel tab: the rail has Notes for the threads, and no Ask. */
export function railTab(tab: PanelTab): RailTab {
  return tab === "details" ? "details" : "notes";
}

/**
 * `openSide(tab, target?)`, the same signature as spec 14's `openPanel`: `target` is a Details section id, an
 * element id inside the Threads tab (`sample-highlights`) or a thread key. A members' page whose sample has
 * registered the panel opens it; a share link (no panel there) and a page that has not registered it yet show
 * the rail's tab instead and bring the target into view.
 */
export function useOpenSide(): (tab: PanelTab, target?: string) => void {
  const share = useShare();
  const rail = useRail();
  return useCallback(
    (tab: PanelTab, target?: string) => {
      if (!share && currentRegistration()?.kind === "sample") openPanel(tab, target);
      else rail.show(railTab(tab), target);
    },
    [share, rail],
  );
}
