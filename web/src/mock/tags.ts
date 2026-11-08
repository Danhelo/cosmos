// Tags in mock mode (docs/specs/13-tags.md): `GET/POST /api/tags`, `DELETE /api/tags/{id}`, the `tag=`
// filters and the summaries' `tags`, shaped like the server's.
import { ApiError, type CommentAuthor, type Tag, type TagTarget } from "../api";
import { normalizeTag } from "../lib/highlights";
import * as fx from "./fixtures";
import { tagColour } from "./researcher";

const RICH = 101;
const TARGETS: TagTarget[] = ["run", "sample", "branch", "message"];
const L2: CommentAuthor = { kind: "agent", login: "l2", avatar_url: null, handle: "l2", display_name: "L2", model_label: "", runner: "external", owner: fx.ME.login, disabled: false };

function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}

let nextId = 1;
let store: Tag[] | null = null;

function runOf(type: TagTarget, id: string): string | null {
  if (type === "run") return fx.runs.some((r) => r.slug === id) ? id : null;
  return fx.mockSample(Number(id.split(":")[0]))?.detail.run_slug ?? null;
}

function projectOf(runSlug: string | null): string | undefined {
  return fx.runs.find((r) => r.slug === runSlug)?.project;
}

function make(type: TagTarget, id: string, tag: string, by: "me" | "l2" | string, hours: number): Tag {
  const agent = by === "l2";
  const login = by === "me" ? fx.ME.login : by;
  return {
    id: nextId++,
    tag,
    color: "gray",
    target_type: type,
    target_id: id,
    author: agent ? null : { login, avatar_url: null },
    agent: agent ? L2 : null,
    via: agent ? "annotations" : null,
    created_at: new Date(Date.now() - hours * 3600_000).toISOString(),
    url: `http://localhost:8000/${type === "run" ? `runs/${id}` : `samples/${id.split(":")[0]}`}`,
  };
}

function tags(): Tag[] {
  if (store) return store;
  const run = fx.mockSample(RICH)?.detail.run_slug ?? null;
  store = [];
  if (run) store.push(make("run", run, "realism-break", "l2", 6));
  store.push(make("sample", String(RICH), "off-dose", "l2", 5), make("message", `${RICH}:branch-1:12`, "auditor-leak", "wlanderson0", 2));
  return store;
}

function shown(t: Tag): Tag {
  return { ...t, color: tagColour(projectOf(runOf(t.target_type, t.target_id)), t.tag) };
}

function onSample(t: Tag, sample: string): boolean {
  return (t.target_type === "sample" && t.target_id === sample) || ((t.target_type === "branch" || t.target_type === "message") && t.target_id.startsWith(`${sample}:`));
}

export function list(q: URLSearchParams): { items: Tag[] } {
  const run = q.get("run");
  const sample = q.get("sample");
  const type = q.get("target_type");
  const id = q.get("target_id");
  let found: Tag[];
  if (run) found = tags().filter((t) => runOf(t.target_type, t.target_id) === run);
  else if (sample) found = tags().filter((t) => onSample(t, sample));
  else if (type && id) found = tags().filter((t) => t.target_type === type && t.target_id === id);
  else fail(400, "pass ?run=<slug>, ?sample=<id> or ?target_type=&target_id=");
  return { items: found.map(shown) };
}

export function add(body: { target_type: TagTarget; target_id: string; tag: string }): Tag {
  if (!TARGETS.includes(body.target_type)) fail(400, "a tag goes on a run, sample, branch or message");
  const tag = normalizeTag(body.tag) ?? fail(422, `'${body.tag}' is not a tag: up to 40 lower-case letters, digits, '-', '_', '.' or ':'`);
  if (!runOf(body.target_type, body.target_id)) fail(404, `${body.target_type} not found`);
  const had = tags().find((t) => t.target_type === body.target_type && t.target_id === body.target_id && t.tag === tag && t.author?.login === fx.ME.login);
  if (had) return shown(had);
  const row = make(body.target_type, body.target_id, tag, "me", 0);
  tags().push(row);
  return shown(row);
}

export function remove(id: string): void {
  const i = tags().findIndex((t) => t.id === Number(id));
  if (i < 0) fail(404, "tag not found");
  tags().splice(i, 1);
}

/** The tags on one target (each once, A to Z): `RunSummary.tags`, `SampleSummary.tags`. */
export function namesOn(type: TagTarget, id: string): string[] {
  return [...new Set(tags().filter((t) => t.target_type === type && t.target_id === id).map((t) => t.tag))].sort();
}

/** A run carries a tag when it, or anything inside it, does. */
export function runCarries(slug: string, tag: string): boolean {
  return tags().some((t) => t.tag === tag && runOf(t.target_type, t.target_id) === slug);
}

/** A sample carries a tag when it, one of its branches or one of their messages does. */
export function sampleCarries(sample: number, tag: string): boolean {
  return tags().some((t) => t.tag === tag && onSample(t, String(sample)));
}

/** A message carries a tag when it, its branch, its sample or its run does. */
export function messageCarries(runSlug: string, sample: number, branch: string, seq: number, tag: string): boolean {
  return tags().some(
    (t) =>
      t.tag === tag &&
      ((t.target_type === "run" && t.target_id === runSlug) ||
        (t.target_type === "sample" && t.target_id === String(sample)) ||
        (t.target_type === "branch" && t.target_id === `${sample}:${branch}`) ||
        (t.target_type === "message" && t.target_id === `${sample}:${branch}:${seq}`)),
  );
}

/** {tag: uses} in a project, as the vocabulary's `tagged`. */
export function counts(project: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of tags()) if (projectOf(runOf(t.target_type, t.target_id)) === project) out[t.tag] = (out[t.tag] ?? 0) + 1;
  return out;
}
