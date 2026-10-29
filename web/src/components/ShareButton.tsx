import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type ProjectDetail, type ShareLink, type ShareLinkCreated, type ShareTarget } from "../api";
import { useAsync, useShare } from "../hooks";
import { formatDate, plural, timeAgo } from "../lib/format";
import { hasRole, projectPath } from "../lib/projects";
import { defaultExpiry, expiryChoices, expiryText, rangeTargetId, shareTargetLabel, targetPath } from "../lib/share";
import { CopyButton } from "./CopyButton";
import { errorMessage, Feedback, useAction } from "./Forms";

const WHAT: Record<ShareTarget, string> = {
  run: "this run, its samples and their transcripts",
  sample: "this sample, all its branches",
  branch: "this branch's transcript",
  range: "these messages, in their sample's transcript",
};

const FILES: Record<ShareTarget, string | null> = {
  run: "Include files: the run's report and logs, and each sample's store values",
  sample: "Include the sample's store values (read from its log)",
  range: "Include the sample's store values (read from its log)",
  branch: null,
};

export interface ShareButtonProps {
  /** The run's or sample's project: loaded already (the run page), or its slug to load. */
  project: ProjectDetail | string;
  targetType: ShareTarget;
  targetId: string;
  /** A branch's dialog can narrow the link to a range of its messages. */
  rangeOf?: { sampleId: number; branch: string };
  label?: string;
  className?: string;
}

/**
 * "Share": a dialog that creates a read-only link to a run, sample, branch or range for people without an
 * account, and lists the target's live links. Uploaders and admins of a project with sharing on see it;
 * admins also while sharing is off, with where to turn it on. Never on a shared page.
 */
export function ShareButton({ project, targetType, targetId, rangeOf, label = "Share", className = "" }: ShareButtonProps) {
  const share = useShare();
  const slug = typeof project === "string" ? project : project.slug;
  const loaded = useAsync(() => (typeof project === "string" ? api.project(project) : Promise.resolve(project)), [slug, typeof project === "string" ? null : project]);
  const [open, setOpen] = useState(false);
  const detail = loaded.data;
  if (share || !detail || !hasRole(detail.role, "uploader")) return null;
  const sharing = detail.settings.sharing ?? { enabled: false, max_days: 30 };
  const admin = hasRole(detail.role, "admin");
  if (!sharing.enabled && !admin) return null;
  return (
    <>
      <button type="button" className={`btn btn-small share-button ${className}`} aria-haspopup="dialog" onClick={() => setOpen(true)} title={sharing.enabled ? "Create a read-only link for people without an account" : "Sharing is off in this project"}>
        {label}
      </button>
      {open ? (
        <ShareDialog
          project={detail}
          enabled={sharing.enabled}
          maxDays={sharing.max_days}
          targetType={targetType}
          targetId={targetId}
          rangeOf={rangeOf}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

interface DialogProps {
  project: ProjectDetail;
  enabled: boolean;
  maxDays: number | null;
  targetType: ShareTarget;
  targetId: string;
  rangeOf?: { sampleId: number; branch: string };
  onClose: () => void;
}

function ShareDialog({ project, enabled, maxDays, targetType, targetId, rangeOf, onClose }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const trigger = useRef<Element | null>(null);
  useLayoutEffect(() => {
    trigger.current = document.activeElement;
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (trigger.current instanceof HTMLElement) trigger.current.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="share-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="share-dialog-body">
        <div className="share-dialog-head">
          <h2 id={titleId} className="panel-title">
            Share {shareTargetLabel(targetType, targetId)}
          </h2>
          <button type="button" className="btn btn-ghost btn-small push" onClick={onClose}>
            Close
          </button>
        </div>
        {enabled ? (
          <ShareForm project={project} maxDays={maxDays} targetType={targetType} targetId={targetId} rangeOf={rangeOf} onClose={onClose} />
        ) : (
          <div className="notice" role="note">
            Sharing is off in <strong>{project.name}</strong>. Turn it on in{" "}
            <Link to={projectPath(project.slug, "/settings/sharing")} onClick={onClose}>
              the project&apos;s Sharing settings
            </Link>{" "}
            to let uploaders create read-only links.
          </div>
        )}
      </div>
    </dialog>
  );
}

function ShareForm({ project, maxDays, targetType, targetId, rangeOf, onClose }: Omit<DialogProps, "enabled">) {
  const choices = expiryChoices(maxDays);
  const [days, setDays] = useState<string>(String(defaultExpiry(maxDays)));
  const [comments, setComments] = useState(false);
  const [files, setFiles] = useState(false);
  const [note, setNote] = useState("");
  const [ranged, setRanged] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [created, setCreated] = useState<ShareLinkCreated | null>(null);
  const create = useAction();
  const hintId = useId();
  const range = ranged && rangeOf ? rangeTargetId(rangeOf.sampleId, rangeOf.branch, from, to) : null;
  const type: ShareTarget = ranged && rangeOf ? "range" : targetType;
  const id = ranged && rangeOf ? range : targetId;
  // Both bounds typed but no range: it ends before it starts. One missing: the hint asks for both.
  const unbounded = ranged && (from.trim() === "" || to.trim() === "");
  const backwards = ranged && !unbounded && range === null;
  // The live links of what was shared last (a range made from a branch's dialog), else of the dialog's target.
  const listed = created ? { target_type: created.target_type, target_id: created.target_id } : { target_type: targetType, target_id: targetId };
  const links = useAsync(() => api.shareLinks(listed), [listed.target_type, listed.target_id]);
  const filesLabel = FILES[type];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!id) return;
    await create.run(async () => {
      const made = await api.createShareLink({
        target_type: type,
        target_id: id,
        expires_in_days: days === "never" ? null : Number(days),
        include_comments: comments,
        include_files: Boolean(filesLabel) && files,
        note: note.trim() || undefined,
      });
      setCreated(made);
      // A range's links load as `listed` changes to it; the dialog's own target reloads to list the new link.
      if (made.target_type === targetType && made.target_id === targetId) links.reload();
    });
  };

  if (created) {
    return (
      <>
        <div className="token-once share-once" role="status">
          <p>
            Copy this link now: it is shown once. It {expiryText(created.expires_at)}.
          </p>
          <div className="token-value">
            <code className="share-url">{created.url}</code>
            <CopyButton text={created.url} label="Copy link" />
          </div>
        </div>
        <p className="small muted">Anyone holding it reads {WHAT[created.target_type]} without signing in. Revoke it below or in the project&apos;s Sharing settings.</p>
        <LiveLinks links={links.data?.items} onChanged={links.reload} />
        <div className="share-actions">
          <button type="button" className="btn btn-small" onClick={() => setCreated(null)}>
            Create another
          </button>
          <button type="button" className="btn btn-primary btn-small" onClick={onClose}>
            Done
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <p className="small muted">
        Anyone with the link can read {WHAT[type]} without signing in, until the link expires or is revoked. Nothing else of {project.name} is reachable through it, and it never allows changes.
      </p>
      <form className="share-form" onSubmit={submit}>
        {rangeOf ? (
          <fieldset className="share-range">
            <label className="check">
              <input type="checkbox" checked={ranged} onChange={(e) => setRanged(e.target.checked)} />
              Only a range of messages
            </label>
            {ranged ? (
              <span className="share-range-bounds">
                <label className="field">
                  <span className="field-label">From #</span>
                  <input inputMode="numeric" value={from} onChange={(e) => setFrom(e.target.value.replace(/\D/g, ""))} className="filter-small" aria-invalid={backwards ? true : undefined} aria-describedby={unbounded ? hintId : undefined} />
                </label>
                <label className="field">
                  <span className="field-label">to #</span>
                  <input inputMode="numeric" value={to} onChange={(e) => setTo(e.target.value.replace(/\D/g, ""))} className="filter-small" aria-invalid={backwards ? true : undefined} aria-describedby={unbounded ? hintId : undefined} />
                </label>
              </span>
            ) : null}
            {unbounded ? (
              <p id={hintId} className="small muted share-range-hint">
                Enter the numbers (#) of the first and the last message to share.
              </p>
            ) : null}
          </fieldset>
        ) : null}
        <label className="field">
          <span className="field-label">Expires</span>
          <select value={days} onChange={(e) => setDays(e.target.value)}>
            {choices.map((c) => (
              <option key={c.label} value={c.days === null ? "never" : String(c.days)}>
                {c.days === null ? c.label : `in ${c.label}`}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} />
          Include comments (authors shown by GitHub login, without avatars)
        </label>
        {filesLabel ? (
          <label className="check">
            <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} />
            {filesLabel}
          </label>
        ) : null}
        <label className="field share-note">
          <span className="field-label">Note (members only)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Who it is for" />
        </label>
        <Feedback error={create.error ?? (backwards ? "Enter a range: the first message's number, then the last's." : undefined)} />
        <div className="share-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary btn-small" disabled={create.busy || !id}>
            {create.busy ? "Creating…" : "Create link"}
          </button>
        </div>
      </form>
      <LiveLinks links={links.data?.items} onChanged={links.reload} />
    </>
  );
}

/** Share links: who made them, until when, how often they were opened; Revoke where allowed. `showTarget`
 * (the project's list) names and links what each one shows. */
export function LiveLinks({ links, onChanged, showTarget = false }: { links: ShareLink[] | undefined; onChanged: () => void; showTarget?: boolean }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => setError(undefined), [links]);
  if (!links?.length) return null;
  const revoke = async (link: ShareLink) => {
    if (!window.confirm(`Revoke the link css_${link.prefix}_…? It stops opening at once.`)) return;
    setBusy(link.id);
    setError(undefined);
    try {
      await api.revokeShareLink(link.id);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="share-links" aria-label="Live links">
      {!showTarget ? <h3 className="sub-heading">{plural(links.length, "live link")}</h3> : null}
      <ul className="share-link-list">
        {links.map((link) => (
          <li key={link.id}>
            <div className="share-link-main">
              {showTarget ? (
                <span className="share-link-target">
                  <Link to={targetPath(link)}>{shareTargetLabel(link.target_type, link.target_id)}</Link>
                  {link.target_type !== "run" ? (
                    <span className="muted small">
                      {" "}
                      in <span className="mono">{link.run_name ?? link.run_slug}</span>
                    </span>
                  ) : link.run_name ? (
                    <span className="muted small"> ({link.run_name})</span>
                  ) : null}
                </span>
              ) : null}
              <span className="mono small">css_{link.prefix}_…</span>
              <span className="small muted">
                {link.created_by ? `by ${link.created_by.login} · ` : ""}
                <span title={formatDate(link.created_at)}>{timeAgo(link.created_at)}</span> ·{" "}
                {link.status === "revoked" && link.revoked_at ? <span className="error-inline">revoked {timeAgo(link.revoked_at)}</span> : expiryText(link.expires_at)}
              </span>
              <span className="small">
                {plural(link.views, "view")}
                {link.last_viewed_at ? <span className="muted"> · last {timeAgo(link.last_viewed_at)}</span> : null}
              </span>
              {link.include_comments || link.include_files ? (
                <span className="share-flags">
                  {link.include_comments ? <span className="badge">comments</span> : null}
                  {link.include_files ? <span className="badge">files</span> : null}
                </span>
              ) : null}
              {link.note ? <span className="small muted share-link-note">“{link.note}”</span> : null}
            </div>
            {link.can_revoke ? (
              <button type="button" className="btn btn-ghost btn-small btn-danger" disabled={busy === link.id} onClick={() => revoke(link)} aria-label={`Revoke the link css_${link.prefix}_…`}>
                Revoke
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
