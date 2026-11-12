import { useState, type FormEvent } from "react";
import { api, type ThreadTargetType } from "../../api";
import type { AskContext, ThreadTarget } from "../../lib/sidePanel";
import { Button, Dialog } from "../ui";
import { moveChoices, moveLabel } from "./ask";

/**
 * "Move to a thread" (docs/specs/15 §2.10 item 5): the page's targets as a radio list, the one fixed line that
 * says who will see what, and Move. A refusal (409) shows in the dialog with the server's words.
 */
export function MoveDialog({
  ask,
  handle,
  context,
  targets,
  onClose,
  onMoved,
}: {
  ask: number;
  handle: string;
  context: AskContext;
  targets: ThreadTarget[] | undefined;
  onClose: () => void;
  onMoved: (target: ThreadTarget) => void;
}) {
  const { choices, chosen: first } = moveChoices(targets, context);
  const [chosen, setChosen] = useState(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const target = choices[chosen];

  const move = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!target || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.moveAsk(ask, { target_type: target.target_type as ThreadTargetType, target_id: target.target_id });
      onMoved(target);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Move to a thread"
      size={480}
      className="ask-move"
      hint={
        error ? (
          <span className="error-text" role="alert">
            {error}
          </span>
        ) : undefined
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="ask-move-form" variant="primary" loading={busy} disabled={!target}>
            Move
          </Button>
        </>
      }
    >
      <form id="ask-move-form" className="ask-move-form" onSubmit={move}>
        <fieldset className="ask-move-targets">
          <legend className="sr-only">Move to a thread</legend>
          {choices.map((t, i) => (
            <label key={`${t.target_type}:${t.target_id}`} className="ask-move-target">
              <input type="radio" name="ask-move-target" checked={i === chosen} onChange={() => setChosen(i)} />
              <span className="ask-move-label" title={moveLabel(t)}>
                {moveLabel(t)}
              </span>
            </label>
          ))}
        </fieldset>
        <p className="ask-move-note">Everyone in the project will see the questions, the answers and what @{handle} read.</p>
      </form>
    </Dialog>
  );
}
