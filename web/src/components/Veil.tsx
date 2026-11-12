// The veil (spec 17 §2.3): before a member has seen a study's conclusions, a place that would show them shows
// this box instead. One press records the reveal (`POST /api/studies/{slug}/reveal`) and lifts every veil of the
// page: the caller reloads what it shows in `onShown`. Specs 14, 16 and 18 use it with the labels spec 17 gives
// for their place; none of them decides whether to show it (the server's `seen` does).
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Button, Icon } from "./ui";

export function Veil({ study, label, button, blindLink = false, onShown }: { study: string; label: string; button: string; blindLink?: boolean; onShown: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const show = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await api.revealStudy(study);
    } catch {
      setFailed(true);
      setBusy(false);
      return;
    }
    setBusy(false);
    onShown();
  };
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
            <Link to={`/studies/${encodeURIComponent(study)}/review`} className="study-veil-blind">
              Review them blind first
            </Link>
          ) : null}
        </div>
        {failed ? (
          <p role="alert" className="error-text study-veil-error">
            Couldn't show them. Try again.
          </p>
        ) : null}
        <p className="study-veil-note">Later answers are not blind.</p>
      </div>
    </div>
  );
}
