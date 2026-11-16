// The veil (spec 17 §2.3): while a member is reviewing a study blind (`blind` "open"), a place that would show its
// conclusions shows this box instead. One press records the reveal (`POST /api/studies/{slug}/reveal`) and lifts
// every veil of the page: the caller reloads what it shows in `onShown`. Specs 14, 16 and 18 use it with the
// labels spec 17 gives for their place; none of them decides whether to show it (the server's `seen` does).
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { START_FAILED, blindReviewPath } from "../lib/blind";
import { useBlindClick } from "./BlindReview";
import { Button, Icon } from "./ui";

/** The veil's line under its actions when a press failed: the reveal's, or blind review's start. */
const SHOW_FAILED = "Couldn't show them. Try again.";

export function Veil({ study, label, button, blindLink = false, onShown }: { study: string; label: string; button: string; blindLink?: boolean; onShown: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const show = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await api.revealStudy(study);
    } catch {
      setFailed(SHOW_FAILED);
      setBusy(false);
      return;
    }
    setBusy(false);
    onShown();
  };
  const continueBlind = useBlindClick(study, null, () => setFailed(START_FAILED));
  return (
    <div className="study-veil">
      <Icon name="lock" className="study-veil-lock" />
      <div className="study-veil-body">
        <p className="study-veil-label">{label}</p>
        <div className="study-veil-actions">
          <Button onClick={show} loading={busy}>
            {button}
          </Button>
          {blindLink ? (
            <Link to={blindReviewPath(study)} className="study-veil-blind" onClick={continueBlind}>
              Continue blind review
            </Link>
          ) : null}
        </div>
        {failed ? (
          <p role="alert" className="error-text study-veil-error">
            {failed}
          </p>
        ) : null}
        <p className="study-veil-note">Later answers are not blind.</p>
      </div>
    </div>
  );
}
