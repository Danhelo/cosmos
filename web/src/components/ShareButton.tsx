import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, type ProjectDetail, type ShareLink, type ShareLinkCreated, type ShareTarget } from "../api";
import { useAsync, useShare } from "../hooks";
import { formatDate, plural, timeAgo } from "../lib/format";
import { chord } from "../lib/palette";
import { projectPath } from "../lib/projects";
import { defaultExpiry, expiryChoices, expiryText, rangeTargetId, shareButtonMode, shareLinkLabel, shareTitle, targetPath } from "../lib/share";
import { useCloseThen } from "./closing";
import { CopyButton } from "./CopyButton";
import { errorMessage, Feedback, useAction } from "./Forms";
import { Button, cx, Dialog, Kbd, useConfirm, useToast } from "./ui";

const WHAT: Record<ShareTarget, string> = {
  run: "this run, its samples and their transcripts",
  sample: "this sample, all its branches",
  branch: "this branch's transcript",
  range: "these messages, in their sample's transcript",
};

const FILES: Record<ShareTarget, string | null> = {
  run: "Include files: the run's reports, images and logs, and each sample's store values",
  sample: "Include the sample's store values (read from its log)",
  range: "Include the sample's store values (read from its log)",
  branch: null,
};

export interface ShareButtonProps {
  /** The run's or sample's project: loaded already (the run page), or its slug to load. */
  project: ProjectDetail | string;
  targetType: ShareTarget;
  targetId: string;
  /** A branch's dialog (or a sample's with one branch) can narrow the link to a range of its messages. */
  rangeOf?: { sampleId: number; branch: string };
  /** The range a `range` link shares (the transcript's range bar): shown read-only in the dialog. */
  range?: { from: number; to: number; branch: string };
  /** Where the target is, in words, for the dialog's subtitle ("release_team / l1 / epoch 1 · branch-1"). */
  place?: ReactNode;
  label?: string;
  className?: string;
}

/** The Share button's place while the project that decides it loads: the same button, out of sight and out of
 * the Tab order, so the header does not reflow when it lands. */
export function ShareButtonHeld({ label = "Share", className = "" }: { label?: string; className?: string }) {
  return (
    <Button size="sm" className={cx("button-held", className)} tabIndex={-1} aria-hidden="true">
      {label}
    </Button>
  );
}

/**
 * "Share": a dialog that creates a read-only link to a run, sample, branch or range for people without an
 * account, and lists the target's live links. Uploaders and admins of a project with sharing on see it;
 * admins also while sharing is off, with where to turn it on. Never on a shared page.
 */
export function ShareButton({ project, targetType, targetId, rangeOf, range, place, label = "Share", className = "" }: ShareButtonProps) {
  const share = useShare();
  const slug = typeof project === "string" ? project : project.slug;
  const loaded = useAsync(() => (typeof project === "string" ? api.project(project) : Promise.resolve(project)), [slug, typeof project === "string" ? null : project]);
  const [open, setOpen] = useState(false);
  const detail = loaded.data;
  const mode = detail ? shareButtonMode(detail.role, detail.settings.sharing, share !== null) : null;
  if (!detail) return loaded.error ? null : <ShareButtonHeld label={label} className={className} />;
  if (mode === null) return null;
  return (
    <>
      <Button size="sm" className={cx("share-button", className)} aria-haspopup="dialog" onClick={() => setOpen(true)} title={mode === "create" ? "Create a read-only link for people without an account" : "Sharing is off in this project"}>
        {label}
      </Button>
      {open ? (
        <ShareDialog
          project={detail}
          enabled={mode === "create"}
          maxDays={detail.settings.sharing ? detail.settings.sharing.max_days : 30}
          targetType={targetType}
          targetId={targetId}
          rangeOf={rangeOf}
          range={range}
          place={place}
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
  range?: { from: number; to: number; branch: string };
  place?: ReactNode;
  onClose: () => void;
}

/** The share dialog's frame: its body, and the kit footer (a hint at the left, the actions at the right). */
type Frame = (body: ReactNode, footer?: ReactNode, hint?: ReactNode) => ReactNode;

function ShareDialog({ project, enabled, maxDays, targetType, targetId, rangeOf, range, place, onClose }: DialogProps) {
  // closed first, so focus goes back to the Share button; unmounted on the next render
  const { open, close } = useCloseThen(onClose);
  const frame: Frame = (body, footer, hint) => (
    <Dialog
      open={open}
      onClose={() => close()}
      title={shareTitle(targetType, targetId)}
      subtitle={place ?? (enabled ? "A read-only link for people without an account" : undefined)}
      icon="share"
      className="share-dialog"
      footer={footer}
      hint={hint}
    >
      {body}
    </Dialog>
  );
  if (enabled) return <ShareForm project={project} maxDays={maxDays} targetType={targetType} targetId={targetId} rangeOf={rangeOf} range={range} onClose={() => close()} frame={frame} />;
  return (
    <>
      {frame(
        <div className="notice" role="note">
          Sharing is off in <strong>{project.name}</strong>. Turn it on in{" "}
          <Link to={projectPath(project.slug, "/settings/sharing")} onClick={() => close()}>
            the project&apos;s Sharing settings
          </Link>{" "}
          to let uploaders create read-only links.
        </div>,
      )}
    </>
  );
}

function ShareForm({ project, maxDays, targetType, targetId, rangeOf, range: fixed, onClose, frame }: Omit<DialogProps, "enabled" | "place"> & { frame: Frame }) {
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
  const formId = useId();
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
  // The form and the new link replace each other: focus goes to "Copy link", and back to the form's first
  // field on "Create another".
  const onceRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const shown = useRef(false);
  useEffect(() => {
    if (Boolean(created) === shown.current) return;
    shown.current = Boolean(created);
    if (created) onceRef.current?.querySelector("button")?.focus();
    else formRef.current?.querySelector<HTMLElement>("input, select")?.focus();
  }, [created]);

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
    return frame(
      <>
        <div className="token-once share-once" role="status">
          <p>
            Copy this link now: it is shown once. It {expiryText(created.expires_at)}.
          </p>
          <div className="token-value" ref={onceRef}>
            <code className="share-url">{created.url}</code>
            <CopyButton text={created.url} label="Copy link" />
          </div>
        </div>
        <p className="small muted">Anyone holding it reads {WHAT[created.target_type]} without signing in. Revoke it below or in the project&apos;s Sharing settings. The browser&apos;s own headers and footers print this address on paper.</p>
        <LiveLinks links={links.data?.items} onChanged={links.reload} />
      </>,
      <>
        <Button onClick={() => setCreated(null)}>Create another</Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </>,
    );
  }

  return frame(
    <>
      <p className="small muted share-lede">
        Anyone with the link can read {WHAT[type]} without signing in, until the link expires or is revoked. Nothing else of {project.name} is reachable through it, and it never allows changes.
      </p>
      <form
        id={formId}
        className="share-form"
        ref={formRef}
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            formRef.current?.requestSubmit();
          }
        }}
      >
        {fixed ? (
          <p className="share-range share-range-fixed">
            <span className="field-label">Messages</span>
            <span>
              <span className="mono">
                {fixed.from === fixed.to ? `#${fixed.from}` : `#${fixed.from}–#${fixed.to}`}
              </span>{" "}
              on <span className="mono">{fixed.branch}</span>
              <span className="muted"> · the range selected in the transcript</span>
            </span>
          </p>
        ) : rangeOf ? (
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
      </form>
      <LiveLinks links={links.data?.items} onChanged={links.reload} />
    </>,
    <>
      <Button variant="ghost" onClick={onClose}>
        Cancel
      </Button>
      <Button type="submit" form={formId} variant="primary" loading={create.busy} disabled={!id}>
        Create link
      </Button>
    </>,
    <>
      <Kbd>{chord("Enter")}</Kbd> to create
    </>,
  );
}

/** Share links: who made them, until when, how often they were opened; Revoke where allowed. `showTarget`
 * (the project's list) names and links what each one shows; `empty` is said when there are none (else the
 * list is left out until a revoke empties it). */
export function LiveLinks({ links, onChanged, showTarget = false, empty }: { links: ShareLink[] | undefined; onChanged: () => void; showTarget?: boolean; empty?: ReactNode }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<number | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  useEffect(() => setError(undefined), [links]);
  // Once the list reloads after a revoke, focus goes to the revoked link's row (listed with all links), else to
  // the list, which stays to say it is empty: never to the page.
  const sectionRef = useRef<HTMLElement>(null);
  const revoked = useRef<number | null>(null);
  const [emptied, setEmptied] = useState(false);
  useEffect(() => {
    if (revoked.current === null || !links) return;
    const row = sectionRef.current?.querySelector<HTMLElement>(`[data-link="${revoked.current}"]`);
    revoked.current = null;
    if (!links.length) setEmptied(true);
    (row ?? sectionRef.current)?.focus();
  }, [links]);
  useEffect(() => {
    if (emptied) sectionRef.current?.focus();
  }, [emptied]);
  if (!links || (!links.length && empty === undefined && !emptied)) return null;
  const revoke = async (link: ShareLink) => {
    const ok = await confirm({ title: `Revoke the link css_${link.prefix}_…?`, body: "It stops opening at once.", confirmLabel: "Revoke" });
    if (!ok) return;
    setBusy(link.id);
    setError(undefined);
    try {
      await api.revokeShareLink(link.id);
      revoked.current = link.id;
      toast(`Revoked css_${link.prefix}_…`);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="share-links" aria-label="Live links" ref={sectionRef} tabIndex={-1}>
      {!showTarget && links.length ? <h3 className="sub-heading">{plural(links.length, "live link")}</h3> : null}
      {!links.length ? <p className="muted small">{empty ?? "No live links."}</p> : null}
      <ul className="share-link-list" hidden={!links.length}>
        {links.map((link) => (
          <li key={link.id} data-link={link.id} tabIndex={-1}>
            <div className="share-link-main">
              {showTarget ? (
                <span className="share-link-target">
                  <Link to={targetPath(link)}>{shareLinkLabel(link)}</Link>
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
              <Button variant="danger-ghost" size="sm" disabled={busy === link.id} onClick={() => revoke(link)} aria-label={`Revoke the link css_${link.prefix}_…`}>
                Revoke…
              </Button>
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
