import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./Button";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";

export type DialogSize = 480 | 560 | 680;

export type DialogProps = {
  open: boolean;
  /** Called on Escape, on a click on the backdrop and on the close button. */
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  /** A 28px icon tile before the title. */
  icon?: IconName;
  /** Width: 480, 560 (default) or 680. */
  size?: DialogSize;
  /** The footer's actions (Cancel as a ghost button, then the primary), at the right. */
  footer?: ReactNode;
  /**
   * Text at the footer's left: a keyboard hint (a `Kbd` of `chord("Enter")`, then "to save"), hidden on touch
   * screens, or the footer action's status or error, which stays there on touch screens when it holds
   * `role="alert"` or `role="status"` (or `.error-text`).
   */
  hint?: ReactNode;
  className?: string;
  children?: ReactNode;
};

/**
 * A modal `<dialog>` (showModal: the page behind is inert). Escape closes it and focus goes back to what opened
 * it. Under 720px it is a bottom sheet. Its content is mounted only while open.
 */
export function Dialog(props: DialogProps) {
  return <ModalDialog {...props} sheet={false} />;
}

/** The same as Dialog, always as a bottom sheet (phones' secondary panels). */
export function Sheet(props: DialogProps) {
  return <ModalDialog {...props} sheet />;
}

function ModalDialog({ open, onClose, title, subtitle, icon, size = 560, footer, hint, className, children, sheet }: DialogProps & { sheet: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const pressedBackdrop = useRef(false);
  const titleId = useId();
  const subtitleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      trigger.current?.focus({ preventScroll: true });
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={cx("dialog", `dialog-${size}`, sheet && "sheet", className)}
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // the backdrop closes it only when the press started and ended there: a text selection dragged out of a
      // field ends on the backdrop, and a press dragged from the backdrop into the frame ends inside, and either
      // click lands on the dialog itself (the common ancestor)
      onPointerDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onPointerUp={(e) => {
        if (e.target !== e.currentTarget) pressedBackdrop.current = false;
      }}
      onClick={(e) => {
        const fromBackdrop = pressedBackdrop.current;
        pressedBackdrop.current = false;
        if (e.target === e.currentTarget && fromBackdrop) onClose();
      }}
    >
      {open ? (
        <div className="dialog-frame">
          <div className="dialog-head">
            {icon ? (
              <span className="dialog-icon" aria-hidden="true">
                <Icon name={icon} />
              </span>
            ) : null}
            <div className="dialog-heading">
              <h2 id={titleId} className="dialog-title">
                {title}
              </h2>
              {subtitle ? (
                <p id={subtitleId} className="dialog-subtitle small muted">
                  {subtitle}
                </p>
              ) : null}
            </div>
            <Button variant="ghost" size="sm" icon="x" iconOnly aria-label="Close" title="Close (Esc)" className="dialog-close push" onClick={onClose} />
          </div>
          <div className="dialog-body">{children}</div>
          {footer || hint ? (
            <div className="dialog-foot">
              {hint ? <span className="dialog-hint small muted">{hint}</span> : null}
              <div className="dialog-actions push">{footer}</div>
            </div>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}

export type ConfirmOptions = {
  title: ReactNode;
  /** What happens if the person confirms. */
  body?: ReactNode;
  /** The confirm button's label (default "Confirm"). */
  confirmLabel?: string;
  /** A destructive action: the confirm button is the danger variant (default true). */
  danger?: boolean;
  /** The person must type this (a name) before the confirm button works. */
  typeToConfirm?: string;
};

/**
 * A confirmation before a destructive action: the consequence, Cancel, and a danger primary. With
 * `typeToConfirm` focus starts in the field to type in, and Enter there confirms once the name matches.
 */
export function ConfirmDialog({ open, onCancel, onConfirm, busy = false, title, body, confirmLabel = "Confirm", danger = true, typeToConfirm }: ConfirmOptions & { open: boolean; onCancel: () => void; onConfirm: () => void; busy?: boolean }) {
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) setTyped("");
  }, [open]);
  // after showModal (a layout effect), which focuses the first control (Close)
  useEffect(() => {
    if (open && typeToConfirm) input.current?.focus();
  }, [open, typeToConfirm]);
  const ready = !typeToConfirm || typed.trim() === typeToConfirm;
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      size={480}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={danger ? "danger" : "primary"} disabled={!ready} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {body}
      {typeToConfirm ? (
        <form
          className="field"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) onConfirm();
          }}
        >
          <label className="field-label" htmlFor={inputId}>
            Type <span className="mono">{typeToConfirm}</span> to confirm
          </label>
          <input ref={input} id={inputId} type="text" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </form>
      ) : null}
    </Dialog>
  );
}
