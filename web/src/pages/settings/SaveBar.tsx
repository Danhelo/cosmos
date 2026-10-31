import { useRef } from "react";
import { Feedback } from "../../components/Forms";
import { Button, cx } from "../../components/ui";

/**
 * The end of a settings form. While nothing changed, a secondary Save that does nothing yet; once the form is
 * dirty, a bar that sticks to the bottom of the window while the form is in view: "Unsaved changes · Discard ·
 * Save". The form's submit handler saves; `onDiscard` puts the saved values back (focus then goes to the form's
 * first field).
 */
export function SaveBar({ dirty, busy, blocked = false, label = "Save changes", onDiscard, error }: {
  dirty: boolean;
  busy: boolean;
  /** Something in the form is invalid: Save stays off (the field says why). */
  blocked?: boolean;
  label?: string;
  onDiscard: () => void;
  error?: string;
}) {
  const bar = useRef<HTMLDivElement>(null);
  // Discard goes with the changes and Save turns off: keep the keyboard in the form, on its first field once
  // the saved values are back (a row added since the save is gone by then)
  const discard = () => {
    onDiscard();
    window.setTimeout(() => bar.current?.closest("form")?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled)")?.focus());
  };
  return (
    <div ref={bar} className={cx("save-bar", dirty && "save-bar-dirty")}>
      {dirty ? (
        <span className="save-bar-note" role="status">
          Unsaved changes
        </span>
      ) : null}
      {dirty ? (
        <Button variant="ghost" size="sm" onClick={discard} disabled={busy}>
          Discard
        </Button>
      ) : null}
      <Button type="submit" variant={dirty ? "primary" : "secondary"} size="sm" loading={busy} disabled={!dirty || blocked}>
        {busy ? "Saving…" : label}
      </Button>
      <Feedback error={error} />
    </div>
  );
}
