// Tags on runs, samples, branches and messages (docs/specs/13-tags.md): pure helpers for the chips, the
// `tag:` filters and who may remove a tag.
import type { Tag, TagTarget } from "../api";
import { normalizeTag } from "./highlights";

/** Where a tag sits, as one string: `message:12:branch-0:4`. */
export function targetKey(type: TagTarget, id: string): string {
  return `${type}:${id}`;
}

/** The tags of a sample (`GET /api/tags?sample=`) by target: `targetKey` → tags, oldest first. */
export function byTarget(tags: readonly Tag[]): Map<string, Tag[]> {
  const out = new Map<string, Tag[]>();
  for (const t of tags) {
    const key = targetKey(t.target_type, t.target_id);
    const list = out.get(key);
    if (list) list.push(t);
    else out.set(key, [t]);
  }
  return out;
}

/** One chip per tag name, with everyone who put it there (oldest first), in the order first used. */
export interface TagGroup {
  tag: string;
  items: Tag[];
}

export function groupByName(tags: readonly Tag[]): TagGroup[] {
  const groups = new Map<string, TagGroup>();
  for (const t of tags) {
    const group = groups.get(t.tag);
    if (group) group.items.push(t);
    else groups.set(t.tag, { tag: t.tag, items: [t] });
  }
  return [...groups.values()];
}

/** Who put a tag there, as its chip's title names them: a login, or an agent's `@handle`. */
export function taggedBy(t: Tag): string {
  if (t.agent) return `@${t.agent.login}`;
  return t.author?.login ?? "deleted user";
}

/** Whether `login` may remove the tag: its author, the owner of the agent that put it there, or a project admin. */
export function canRemoveTag(t: Tag, login: string | undefined, admin: boolean): boolean {
  if (admin) return true;
  if (!login) return false;
  if (t.author?.login === login) return true;
  return t.agent?.kind === "agent" && t.agent.owner === login;
}

/** The one of a chip's tags `login` removes: their own first, else (an admin, an agent's owner) the first they may. */
export function removable(group: TagGroup, login: string | undefined, admin: boolean): Tag | null {
  return group.items.find((t) => t.author?.login === login) ?? group.items.find((t) => canRemoveTag(t, login, admin)) ?? null;
}

const TAG_TOKEN = /(?:^|\s)tag:(\S*)/i;

/**
 * A filter bar's text with its `tag:<name>` taken out: `{ tag, rest }`. `tag` is undefined without one, null
 * when what follows `tag:` is not a tag (so the page can say so), and the last one counts.
 */
export function splitTagQuery(text: string): { tag: string | null | undefined; rest: string } {
  let tag: string | null | undefined;
  let rest = text;
  for (;;) {
    const found = TAG_TOKEN.exec(rest);
    if (!found) break;
    tag = found[1] ? normalizeTag(found[1]) : null;
    rest = (rest.slice(0, found.index) + " " + rest.slice(found.index + found[0].length)).replace(/\s+/g, " ");
  }
  return { tag, rest: rest.trim() };
}

/** What a filtered list's chip says about where its row carries the tag: on it, or on something inside it. */
export function carriesLabel(own: readonly string[] | undefined, tag: string): "on it" | "inside" {
  return own?.includes(tag) ? "on it" : "inside";
}

/** An event the tag views listen to, so every list of the page reloads after a tag is added or removed. */
export const TAGS_CHANGED = "cosmos:tags-changed";
