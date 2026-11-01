import { useLayoutEffect, useRef } from "react";
import { Feedback } from "../../components/Forms";
import { Button, cx } from "../../components/ui";

const FIELD = "input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled)";

// A Discard that remounts its form (the settings tabs bump a key, so every field takes the saved value again)
// leaves this flag for the new form's bar, which then focuses its own first field
let focusAfterDiscard = false;

function focusFirstField(bar: HTMLElement | null): void {
  bar?.closest("form")?.querySelector<HTMLElement>(FIELD)?.focus();
}

/**
 * The end of a settings form. While nothing changed, a secondary Save that does nothing yet; once the form is
 * dirty, a bar that sticks to the bottom of the window while the form is in view: "Unsaved changes · Discard ·
 * Save". The form's submit handler saves; `onDiscard` puts the saved values back (focus then goes to the form's
 * first field). Save stays focusable while it is off, so the keyboard stays on it after a save.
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
  useLayoutEffect(() => {
    if (!focusAfterDiscard) return;
    focusAfterDiscard = false;
    focusFirstField(bar.current);
  }, []);
  // Discard goes with the changes and Save turns off: keep the keyboard in the form, on its first field once
  // the saved values are back (a row added since the save is gone by then)
  const discard = () => {
    focusAfterDiscard = true;
    onDiscard();
    window.setTimeout(() => {
      // the form was not remounted: this bar is still in the page
      if (!focusAfterDiscard) return;
      focusAfterDiscard = false;
      if (bar.current?.isConnected) focusFirstField(bar.current);
    });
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
      <Button type="submit" variant={dirty ? "primary" : "secondary"} size="sm" loading={busy} disabled={!dirty || blocked} keepFocus>
        {busy ? "Saving…" : label}
      </Button>
      <Feedback error={error} />
    </div>
  );
}
