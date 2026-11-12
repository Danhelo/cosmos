// The sample page's rail where there is no side panel (docs/specs/18 §2.2 "Share-link variant"): a share link,
// and a transcript shown outside the sample page (a study's Transcript tab). Notes (a share link's threads,
// spec 15's read-only list, when the link includes comments; the highlights elsewhere) and Details
// (`sampleDetails`' sections). On wide screens it sits beside the transcript; below 1100px the same two tabs
// open in one sheet.
import type { ReactNode } from "react";
import { ThreadList } from "../../components/threads/ThreadList";
import { Tabs, tabId } from "../../components/ui";
import type { RailTab } from "./rail";
import { SampleDetails, type SampleDetailsInput } from "./SampleDetails";

// moved to components/Badges.tsx; kept here for the files that still import it from the rail
export { StatusDot } from "../../components/Badges";

/** Details: `sampleDetails`' sections, as the side panel shows them. `onLeave` closes the sheet it is in before
 * one of its links shows something on the page. */
export function DetailsPanel(props: SampleDetailsInput) {
  return (
    <div className="rail-details">
      <SampleDetails {...props} />
    </div>
  );
}

/** A share link's threads on the sample, read only, in Notes (`#transcript-comments`). */
export function SharedNotes({ sampleId }: { sampleId: number }) {
  return (
    <div id="transcript-comments">
      <ThreadList readOnly scope={{ sample: sampleId }} />
    </div>
  );
}

/** The rail's two tabs and the one shown. `notes` is null where there are none to show (a shared page whose
 * link leaves comments out). */
export function SideRail({ id, tab, onTab, notes, notesCount, details }: { id: string; tab: RailTab; onTab: (tab: RailTab) => void; notes: ReactNode | null; notesCount?: number; details: ReactNode }) {
  const shown: RailTab = notes === null ? "details" : tab;
  const items = [
    ...(notes !== null ? [{ id: "notes" as const, label: "Notes", count: notesCount || undefined }] : []),
    { id: "details" as const, label: "Details" },
  ];
  return (
    <div className="side-rail">
      <Tabs items={items} value={shown} onChange={onTab} label="Sample notes and details" panelId={id} className="rail-tabs" />
      <div role="tabpanel" id={`${id}-${shown}`} aria-labelledby={tabId(id, shown)} className="rail-panel">
        {shown === "notes" ? notes : details}
      </div>
    </div>
  );
}
