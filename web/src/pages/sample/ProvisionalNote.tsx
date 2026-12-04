// A provisional sample of a live run (docs/specs/21-live-runs.md §1, §5.1): the note under the sample's header
// that says it is still running (or not heard from since its run stalled, or finished while its run runs, or was
// kept by a run closed as partial) and what it lacks until the run's files are uploaded, with the messages that
// arrived since the transcript was drawn.
import type { RunDetail, SampleDetail } from "../../api";
import { Button, Callout } from "../../components/ui";
import { plural } from "../../lib/format";
import { newMessages, provisionalNote, provisionalState } from "../../lib/liveRun";

/** The sample's messages over all its branches (each branch's count, as the sample detail gives it). */
export function messageTotal(sample: Pick<SampleDetail, "branches">): number {
  return sample.branches.reduce((sum, b) => sum + b.messages, 0);
}

/**
 * Nothing for a sample parsed from its run's files. `seen` is the message total the transcript was drawn with;
 * when more have arrived, "Show them" draws the transcript again (`onShow`). The transcript never moves by
 * itself: a reader scrolled up keeps their place.
 */
export function ProvisionalNote({ sample, run, seen, onShow }: { sample: SampleDetail; run: RunDetail | null; seen: number; onShow: () => void }) {
  const state = provisionalState(sample.live_state, run);
  if (!state) return null;
  const note = provisionalNote(state);
  const fresh = state === "partial" ? 0 : newMessages(seen, messageTotal(sample));
  return (
    <Callout tone={state === "partial" || state === "stalled" ? "notice" : "info"} role="status" title={note.title} className="sample-provisional">
      <p>{note.body}</p>
      {fresh ? (
        <p className="sample-provisional-new">
          <span>
            <span className="num">{plural(fresh, "new message")}</span> since the transcript was drawn.
          </span>
          <Button variant="secondary" size="sm" onClick={onShow}>
            Show them
          </Button>
        </p>
      ) : null}
    </Callout>
  );
}
