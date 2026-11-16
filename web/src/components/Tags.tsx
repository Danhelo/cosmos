// Tags on runs, samples, branches and messages (docs/specs/13-tags.md): the chips of a target's tags, each
// removable by whoever may remove it, and "Tag" to add one with the highlights' tag picker. Tags are user
// text: rendered as text only.
import { useCallback, useEffect, useId, useState } from "react";
import { api, type ProjectTag, type Tag, type TagTarget } from "../api";
import { useAsync, useMe } from "../hooks";
import { tagColor } from "../lib/highlights";
import { hasRole, roleIn } from "../lib/projects";
import { groupByName, removable, TAGS_CHANGED, taggedBy } from "../lib/tags";
import { errorMessage } from "./Forms";
import { forgetProjectTags, TagChip, TagInput, useProjectTags } from "./Highlights";
import { Dialog, Icon, Popover, Skeleton, useToast } from "./ui";

/** Tell every tag view of the page that tags changed (they reload). */
export function tagsChanged(): void {
  window.dispatchEvent(new Event(TAGS_CHANGED));
}

/** A chip's still shape while the tags of a target known to carry some load, so the row is there before they
 * land. */
export function TagsPlaceholder() {
  return <Skeleton variant="text" rows={1} label="Loading the tags" className="tags-skeleton" />;
}

/** The tags `query` lists, reloaded whenever a tag is added or removed anywhere on the page. */
export function useTags(query: Parameters<typeof api.tags>[0] | null) {
  const key = JSON.stringify(query);
  const state = useAsync(() => (query ? api.tags(query).then((r) => r.items) : Promise.resolve<Tag[]>([])), [key]);
  const { reload } = state;
  useEffect(() => {
    window.addEventListener(TAGS_CHANGED, reload);
    return () => window.removeEventListener(TAGS_CHANGED, reload);
  }, [reload]);
  return state;
}

function chipTitle(items: readonly Tag[], description?: string): string {
  const by = items.map(taggedBy).join(", ");
  return description ? `${description} · tagged by ${by}` : `Tagged by ${by}`;
}

/**
 * A target's tags as chips (one per tag, naming everyone who put it there), and, unless `readOnly`, a "Tag"
 * button that adds one. `label` names the target for screen readers ("message #4").
 */
export function TargetTags({ project, targetType, targetId, tags, vocabulary, label, readOnly, add = true, className = "" }: {
  project: string;
  targetType: TagTarget;
  targetId: string;
  tags: readonly Tag[];
  vocabulary?: readonly ProjectTag[];
  label: string;
  readOnly?: boolean;
  /** False: only the chips (the transcript puts "Tag" beside the message's comment marker instead). */
  add?: boolean;
  className?: string;
}) {
  const me = useMe();
  const admin = hasRole(roleIn(me, project), "admin");
  const toast = useToast();
  const groups = groupByName(tags);
  const remove = async (t: Tag) => {
    try {
      await api.removeTag(t.id);
      forgetProjectTags(project);
      tagsChanged();
      toast(`Removed tag ${t.tag}`);
    } catch (e) {
      toast({ message: errorMessage(e), tone: "danger" });
    }
  };
  if (readOnly && !groups.length) return null;
  return (
    <span className={`target-tags ${className}`.trim()} role="group" aria-label={`Tags on ${label}`}>
      {groups.map((g) => {
        const mine = readOnly || !me ? null : removable(g, me.login, admin);
        const entry = vocabulary?.find((t) => t.tag === g.tag);
        return (
          <TagChip
            key={g.tag}
            tag={g.tag}
            color={tagColor(g.tag, vocabulary)}
            count={g.items.length > 1 ? g.items.length : undefined}
            title={chipTitle(g.items, entry?.description)}
            onRemove={mine ? () => void remove(mine) : undefined}
          />
        );
      })}
      {readOnly || !me || !add ? null : <AddTag project={project} targetType={targetType} targetId={targetId} label={label} />}
    </span>
  );
}

/** "Tag": a small panel with the tag picker; Enter adds what is typed (or the suggestion picked). */
export function AddTag({ project, targetType, targetId, label }: { project: string; targetType: TagTarget; targetId: string; label: string }) {
  return (
    <Popover
      label={
        <>
          <Icon name="plus" size={14} />
          <span className="tag-add-label">Tag</span>
        </>
      }
      ariaLabel={`Add a tag to ${label}`}
      title={`Add a tag to ${label}`}
      className="tag-add"
      panelClassName="tag-add-panel"
    >
      {(close) => <AddTagForm project={project} targetType={targetType} targetId={targetId} label={label} onDone={close} />}
    </Popover>
  );
}

/**
 * "Add a tag…" from a page's ⋯ menu and the palette: the same picker as `AddTag`, in a dialog. Focus goes back
 * to what opened it when it closes.
 */
export function AddTagDialog({ project, targetType, targetId, label, open, onClose }: { project: string; targetType: TagTarget; targetId: string; label: string; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={`Add a tag to ${label}`} size={480} className="tag-add-dialog">
      <AddTagForm project={project} targetType={targetType} targetId={targetId} label={label} onDone={onClose} titled />
    </Dialog>
  );
}

/** `titled`: the dialog's title already names it, so the field's label is for screen readers only. */
function AddTagForm({ project, targetType, targetId, label, onDone, titled = false }: { project: string; targetType: TagTarget; targetId: string; label: string; onDone: () => void; titled?: boolean }) {
  const id = useId();
  const vocabulary = useProjectTags(project);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const toast = useToast();
  useEffect(() => {
    document.getElementById(id)?.focus();
  }, [id]);
  const add = useCallback(
    async (tags: string[]) => {
      const tag = tags[tags.length - 1];
      if (!tag || busy) return;
      setBusy(true);
      setError(undefined);
      try {
        await api.addTag({ target_type: targetType, target_id: targetId, tag });
        forgetProjectTags(project);
        tagsChanged();
        toast(`Tagged ${label} ${tag}`);
        onDone();
      } catch (e) {
        setError(errorMessage(e));
        setBusy(false);
      }
    },
    [busy, targetType, targetId, project, label, toast, onDone],
  );
  return (
    <div className="tag-add-body">
      <label className={titled ? "sr-only" : "form-label"} htmlFor={id}>
        Add a tag to {label}
      </label>
      <TagInput id={id} value={[]} onChange={(tags) => void add(tags)} vocabulary={vocabulary.data ?? []} />
      {error ? (
        <p className="error-text small" role="alert">
          {error}
        </p>
      ) : (
        <p className="small muted">Enter adds it. Tags help find things again; they are not evidence.</p>
      )}
    </div>
  );
}
