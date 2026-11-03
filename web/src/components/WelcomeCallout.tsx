import { useState } from "react";
import { GUIDE_PATH, loadWelcomeDismissed, saveWelcomeDismissed } from "../lib/guide";
import { Button, ButtonLink, Callout, usePhone } from "./ui";

/**
 * "New to cosmos?": a pointer to Getting started on the projects and runs pages, until the viewer dismisses it
 * or opens the guide from it (remembered in this browser only, `lib/guide.ts`). Without storage it shows on
 * every page load and Dismiss hides it for that one. Dismissing it hands focus to the page's content.
 */
export function WelcomeCallout() {
  const [hidden, setHidden] = useState(loadWelcomeDismissed);
  const phone = usePhone();
  if (hidden) return null;
  const dismiss = () => {
    saveWelcomeDismissed();
    setHidden(true);
    document.getElementById("main")?.focus({ preventScroll: true });
  };
  return (
    <Callout tone="info" icon="bulb" role="note" className="welcome-callout">
      <p className="welcome-text">
        <strong>New to cosmos?</strong> Getting started shows how to upload a run, read and discuss it, and connect an agent.
        {phone ? null : " It stays in the Help menu."}
      </p>
      <div className="welcome-actions">
        <ButtonLink to={GUIDE_PATH} size="sm" onClick={saveWelcomeDismissed}>
          Getting started
        </ButtonLink>
        <Button size="sm" variant="ghost" icon="x" iconOnly aria-label="Dismiss the welcome note" className="welcome-dismiss" onClick={dismiss} />
      </div>
    </Callout>
  );
}
