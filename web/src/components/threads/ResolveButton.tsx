import { forwardRef } from "react";
import { Button } from "../ui";

/** A 12px check; `draw` draws it once (M15, a path with pathLength 1). */
export function DrawnCheck({ draw = false }: { draw?: boolean }) {
  return (
    <svg className="thread-check" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 8.5l3.2 3L13 4.5" pathLength={1} className={draw ? "check-draw" : undefined} />
    </svg>
  );
}

/** "Resolve" on an open thread, "Reopen" on a resolved one (docs/specs/15 §2.4 item 1, §2.5). */
export const ResolveButton = forwardRef<HTMLButtonElement, { resolved: boolean; busy?: boolean; onClick: () => void }>(function ResolveButton({ resolved, busy = false, onClick }, ref) {
  return (
    <Button ref={ref} variant="secondary" size="sm" icon={resolved ? undefined : "check"} className="thread-resolve" keepFocus disabled={busy} onClick={onClick}>
      {resolved ? "Reopen" : "Resolve"}
    </Button>
  );
});
