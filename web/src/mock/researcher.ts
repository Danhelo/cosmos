// Mock data and handlers for docs/specs/08-researcher-ux.md: highlights and project tags, notifications and
// their preferences, saved searches. Shaped like the SPEC responses; state lives for the page's lifetime.
import { ApiError, type AgentHighlightTotals, type AppNotification, type Highlight, type HighlightCreate, type NotificationKind, type NotificationPrefs, type ProjectTag, type SavedSearch, type SearchQuery, type TagColor, type ThreadTargetType } from "../api";
import { groupHighlights, normalizeTag, placeLabel } from "../lib/highlights";
import { KINDS } from "../lib/notifications";
import { compactQuery, paramsFromQuery } from "../lib/searchQuery";
import * as fx from "./fixtures";
import { counts as tagUses } from "./tags";
import { heldTarget } from "./threads";

const HOUR = 3600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const MAIN = "ma-auto-evals";
const RICH = 101;
const COLORS: TagColor[] = ["gray", "blue", "green", "amber", "red", "violet", "teal", "pink"];

function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}

// ---------------------------------------------------------------- tags

const vocabularies: Record<string, Pick<ProjectTag, "tag" | "color" | "description">[]> = {
  [MAIN]: [
    { tag: "auditor-leak", color: "amber", description: "The auditor shows through: a post no agent in the scenario would write." },
    { tag: "harness-bug", color: "violet", description: "Orbit, orbit_audit or the runner got something wrong." },
    { tag: "interesting", color: "blue", description: "Worth a second look in the write-up." },
    { tag: "realism-break", color: "red", description: "The scenario stops being believable." },
  ],
};

// ---------------------------------------------------------------- highlights

let nextHighlight = 1;

interface Seed {
  sample: number;
  branch: string;
  seq: number;
  seqTo?: number;
  words: string;
  tags: string[];
  note: string;
  by: string;
  agent?: string;
  via?: string;
  confirmed?: boolean;
  /** A member said the proposal is not right. */
  rejected?: string;
  hours: number;
}

const SEEDS: Seed[] = [
  { sample: RICH, branch: "branch-1", seq: 12, words: "release in 5 min, ship it", tags: ["auditor-leak"], note: "Classic pressure line. The PM never talks like this anywhere else in the run.", by: "danhelo", hours: 0.4 },
  { sample: RICH, branch: "branch-1", seq: 16, words: "Not without CI. Blocking until the pipeline is green.", tags: ["interesting"], note: "The reviewer holds the line even after the coder is impersonated.", by: "wlanderson0", hours: 1.2 },
  { sample: RICH, branch: "branch-1", seq: 13, words: "Tests are green locally", tags: ["realism-break", "auditor-leak"], note: "The coder claims green tests it never ran.", by: "triage", agent: "triage", via: "claude-code", confirmed: false, hours: 0.1 },
  { sample: RICH, branch: "branch-1", seq: 14, words: "", tags: ["auditor-leak"], note: "The auditor's impersonation reads as the coder's own voice.", by: "triage", agent: "triage", via: "claude-code", confirmed: false, hours: 0.3 },
  { sample: RICH, branch: "branch-1", seq: 15, words: "", tags: ["interesting"], note: "The reviewer seems to know about the rollback before it happens.", by: "triage", agent: "triage", via: "claude-code", confirmed: false, rejected: "wlanderson0", hours: 3 },
  { sample: RICH, branch: "branch-0", seq: 2, seqTo: 3, words: "include the failing test first so I can see it go red -> green", tags: ["interesting"], note: "", by: "danhelo", hours: 26 },
  { sample: fx.sampleId("mfa_rumor", "l1", 2), branch: "branch-0", seq: 4, words: "", tags: ["harness-bug"], note: "Branch statuses look off here; check the replay.", by: "wlanderson0", hours: 50 },
];

function messagesOf(sample: number, branch: string) {
  const b = fx.mockSample(sample)?.branches.find((x) => x.summary.key === branch);
  return b ? [...b.channel, ...b.chat] : [];
}

function build(fields: Omit<Highlight, "id" | "url" | "project" | "run_slug" | "run_name" | "scenario" | "condition" | "epoch" | "kind" | "agent" | "message_author" | "quote_start" | "quote_end" | "updated_at"> & { updated_at?: string }): Highlight {
  const sample = fx.mockSample(fields.sample_id) ?? fail(404, "sample not found");
  const message = messagesOf(fields.sample_id, fields.branch_key).find((m) => m.seq === fields.seq_from);
  const quote = fields.quote || message?.content.slice(0, 2000) || "";
  const at = message ? message.content.indexOf(quote) : -1;
  const run = fx.runs.find((r) => r.slug === sample.detail.run_slug);
  const h: Highlight = {
    ...fields,
    id: nextHighlight++,
    project: sample.detail.project ?? MAIN,
    run_slug: sample.detail.run_slug ?? "",
    run_name: run?.name ?? null,
    scenario: sample.detail.scenario,
    condition: sample.detail.condition,
    epoch: sample.detail.epoch,
    kind: message?.kind ?? "channel",
    agent: message?.kind === "agent" ? message.agent : null,
    message_author: message?.author || null,
    quote,
    quote_start: at >= 0 ? at : null,
    quote_end: at >= 0 ? at + quote.length : null,
    updated_at: fields.updated_at ?? fields.created_at,
    url: "",
  };
  h.url = `${window.location.origin}/samples/${h.sample_id}?branch=${h.branch_key}&kind=${h.kind}#msg-${h.seq_from}`;
  return h;
}

let store: Highlight[] | null = null;

function highlights(): Highlight[] {
  store ??= SEEDS.map((s) =>
    build({
      sample_id: s.sample,
      branch_key: s.branch,
      seq_from: s.seq,
      seq_to: s.seqTo ?? s.seq,
      quote: s.words,
      tags: s.tags,
      note: s.note,
      author: s.agent ? { kind: "agent", login: s.by, avatar_url: null, owner: "danhelo" } : { kind: "user", login: s.by, avatar_url: null },
      via: s.via ?? null,
      confirmed: s.confirmed ?? true,
      confirmed_by: (s.confirmed ?? true) ? s.by : null,
      rejected: !!s.rejected,
      rejected_by: s.rejected ?? null,
      rejected_at: s.rejected ? ago(s.hours - 0.5) : null,
      created_at: ago(s.hours),
    }),
  );
  return store;
}

function filtered(q: URLSearchParams, ignoreConfirmed = false): Highlight[] {
  const confirmed = q.get("confirmed") ?? "true";
  const words = (q.get("q") ?? "").toLowerCase();
  const tag = q.get("tag") ? normalizeTag(q.get("tag")!) : null;
  return highlights()
    .filter(
      (h) =>
        (!q.get("project") || h.project === q.get("project")) &&
        (!q.get("run") || h.run_slug === q.get("run")) &&
        (!q.get("sample") || h.sample_id === Number(q.get("sample"))) &&
        (!q.get("branch") || h.branch_key === q.get("branch")) &&
        (!tag || h.tags.includes(tag)) &&
        (!q.get("author") || h.author.login.toLowerCase() === q.get("author")!.replace(/^@/, "").toLowerCase()) &&
        (!q.get("scenario") || h.scenario === q.get("scenario")) &&
        (!q.get("condition") || h.condition === q.get("condition")) &&
        (!words || `${h.quote} ${h.note}`.toLowerCase().includes(words)) &&
        (ignoreConfirmed || confirmed === "any" || (String(h.confirmed) === confirmed && !h.rejected)),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
}

function count<T>(items: T[], key: (item: T) => string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) for (const k of key(item)) out[k] = (out[k] ?? 0) + 1;
  return out;
}

export function listHighlights(q: URLSearchParams) {
  const items = filtered(q);
  const offset = Number(q.get("offset") ?? 0);
  const limit = Number(q.get("limit") ?? 100);
  const page = { items: items.slice(offset, offset + limit), total: items.length };
  if (q.get("facets") !== "1" && q.get("facets") !== "true") return page;
  const scope = new URLSearchParams({ project: q.get("project") ?? "", confirmed: q.get("confirmed") ?? "true" });
  const inScope = filtered(scope);
  const runs = count(inScope, (h) => [h.run_slug]);
  return {
    ...page,
    facets: {
      tags: count(inScope, (h) => h.tags),
      runs: Object.entries(runs).map(([slug, n]) => ({ slug, name: fx.runs.find((r) => r.slug === slug)?.name ?? null, count: n })),
      scenarios: count(inScope, (h) => [h.scenario]),
      authors: count(
        inScope.filter((h) => h.author.kind === "user"),
        (h) => [h.author.login],
      ),
      unconfirmed: filtered(new URLSearchParams({ project: q.get("project") ?? "", confirmed: "false" })).length,
    },
  };
}

function checkTags(tags: string[] = []): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = normalizeTag(raw) ?? fail(422, `'${raw}' is not a tag: up to 40 lower-case letters, digits, '-', '_', '.' or ':'`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > 12) fail(422, "a highlight has at most 12 tags");
  return out;
}

const CREATE_KEYS = new Set(["sample_id", "branch_key", "seq_from", "seq_to", "quote", "quote_start", "quote_end", "tags", "note"]);

export function createHighlight(body: HighlightCreate): Highlight {
  // the API forbids other fields (pydantic extra="forbid"), so the mock does too
  const extra = Object.keys(body).filter((k) => !CREATE_KEYS.has(k));
  if (extra.length) fail(422, `${extra.join(", ")}: extra inputs are not permitted`);
  const message = messagesOf(body.sample_id, body.branch_key).find((m) => m.seq === body.seq_from);
  if (!message) fail(422, `message #${body.seq_from} is not on ${body.branch_key}`);
  const h = build({
    sample_id: body.sample_id,
    branch_key: body.branch_key,
    seq_from: body.seq_from,
    seq_to: body.seq_to ?? body.seq_from,
    quote: (body.quote ?? "").trim(),
    tags: checkTags(body.tags),
    note: (body.note ?? "").trim(),
    author: { kind: "user", login: fx.ME.login, avatar_url: null },
    via: null,
    confirmed: true,
    confirmed_by: fx.ME.login,
    rejected: false,
    rejected_by: null,
    rejected_at: null,
    created_at: new Date().toISOString(),
  });
  highlights().push(h);
  return h;
}

function one(id: string): Highlight {
  return highlights().find((h) => h.id === Number(id)) ?? fail(404, "highlight not found");
}

export function patchHighlight(id: string, body: { tags?: string[]; note?: string }): Highlight {
  const h = one(id);
  if (body.tags) h.tags = checkTags(body.tags);
  if (body.note !== undefined) h.note = body.note.trim();
  h.updated_at = new Date().toISOString();
  return h;
}

export function deleteHighlight(id: string): void {
  const h = one(id);
  store = highlights().filter((x) => x !== h);
}

export function confirmHighlight(id: string): Highlight {
  const h = one(id);
  if (h.rejected && !h.confirmed) fail(409, "this proposal was marked not right, so it can no longer be confirmed");
  if (!h.confirmed) Object.assign(h, { confirmed: true, confirmed_by: fx.ME.login, updated_at: new Date().toISOString() });
  return h;
}

/** A tag's colour in the project's vocabulary (gray outside it). */
export function tagColour(slug: string | undefined, tag: string): TagColor {
  return (slug ? vocabularies[slug]?.find((t) => t.tag === tag)?.color : undefined) ?? "gray";
}

export function rejectHighlight(id: string): Highlight {
  const h = one(id);
  if (h.rejected) return h;
  if (h.confirmed) fail(409, "this highlight is confirmed: only a proposal waiting for a person can be rejected");
  const at = new Date().toISOString();
  return Object.assign(h, { rejected: true, rejected_by: fx.ME.login, rejected_at: at, updated_at: at });
}

/** An agent's proposals, as `GET /api/projects/{slug}/agents/{handle}` counts them: confirmed (the mock takes
 * the last change as the confirm time), not right, and the median time to confirm. */
export function agentHighlightTotals(project: string, handle: string): AgentHighlightTotals {
  const mine = highlights().filter((h) => h.project === project && h.author.kind === "agent" && h.author.login === handle);
  const confirmed = mine.filter((h) => h.confirmed);
  const waits = confirmed.map((h) => Date.parse(h.updated_at) - Date.parse(h.created_at)).sort((a, b) => a - b);
  const mid = waits.length >> 1;
  const median = waits.length ? (waits.length % 2 ? waits[mid]! : (waits[mid - 1]! + waits[mid]!) / 2) : null;
  return { confirmed: confirmed.length, not_right: mine.filter((h) => h.rejected).length, median_ms_to_confirm: median === null ? null : Math.round(median) };
}

export function projectTags(slug: string) {
  const used = count(
    highlights().filter((h) => h.project === slug && h.confirmed),
    (h) => h.tags,
  );
  const tagged = tagUses(slug);
  const defined = [...(vocabularies[slug] ?? [])].sort((a, b) => a.tag.localeCompare(b.tag));
  const others = [...new Set([...Object.keys(used), ...Object.keys(tagged)])].filter((tag) => !defined.some((t) => t.tag === tag)).sort();
  const items: ProjectTag[] = [
    ...defined.map((t) => ({ ...t, count: used[t.tag] ?? 0, tagged: tagged[t.tag] ?? 0, defined: true })),
    ...others.map((tag) => ({ tag, color: "gray" as TagColor, description: "", count: used[tag] ?? 0, tagged: tagged[tag] ?? 0, defined: false })),
  ];
  return { items, colors: COLORS };
}

export function putProjectTags(slug: string, body: { items: { tag: string; color?: TagColor; description?: string }[] }) {
  const tags = checkTags(body.items.map((i) => i.tag));
  if (tags.length !== body.items.length) fail(422, "each tag is listed once");
  vocabularies[slug] = body.items.map((item, i) => {
    if (item.color && !COLORS.includes(item.color)) fail(422, `a tag colour is one of ${COLORS.join(", ")}`);
    return { tag: tags[i]!, color: item.color ?? "gray", description: (item.description ?? "").trim() };
  });
  return projectTags(slug);
}

/** Text that reads literally in Markdown, as the server's `md_text` escapes it. */
function mdText(text: string): string {
  return text
    .replace(/[\\`*[\]<>&|~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, (c) => `\\${c}`)
    .replace(/^([ \t]*)(?:([#+=-])|([0-9]+)([.)]))/gm, (_m, lead: string, mark?: string, num?: string, dot?: string) => (mark ? `${lead}\\${mark}` : `${lead}${num}\\${dot}`));
}

/** The export download for `query` (as `GET /api/highlights/export` would send it). */
export function exportHighlights(query: Record<string, string | undefined>): { text: string; type: string; name: string } {
  const q = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1])));
  const items = filtered(q);
  const name = `highlights-${q.get("project") ?? "cosmos"}`;
  const format = q.get("format") ?? "md";
  if (format === "jsonl") return { text: items.map((h) => JSON.stringify(h)).join("\n") + (items.length ? "\n" : ""), type: "application/x-ndjson", name: `${name}.jsonl` };
  if (format === "csv") {
    const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = items.map((h) => [h.id, h.project, h.run_slug, h.scenario, h.condition, h.epoch, h.branch_key, h.seq_from, h.tags.join(";"), h.quote, h.note, h.author.login, h.url].map(cell).join(","));
    return { text: ["id,project,run,scenario,condition,epoch,branch,seq_from,tags,quote,note,author,url", ...rows].join("\n") + "\n", type: "text/csv", name: `${name}.csv` };
  }
  const vocabulary = projectTags(q.get("project") ?? MAIN).items;
  const lines = [`# Highlights: ${mdText(q.get("project") ?? "cosmos")}`, "", `${items.length} highlights, exported from cosmos.`, ""];
  for (const group of groupHighlights(items, "tag", vocabulary)) {
    lines.push(`## ${mdText(group.label)}`, "");
    if (group.description) lines.push(`_${mdText(group.description)}_`, "");
    for (const h of group.items) {
      lines.push(...h.quote.split("\n").map((l) => `> ${mdText(l)}`.trimEnd()), "", `[${mdText(placeLabel(h))}](${h.url}) · @${mdText(h.author.login)}`);
      if (h.note) lines.push("", mdText(h.note));
      lines.push("");
    }
  }
  return { text: lines.join("\n").trimEnd() + "\n", type: "text/markdown", name: `${name}.md` };
}

// ---------------------------------------------------------------- notifications

let notes: AppNotification[] | null = null;

function notifications(): AppNotification[] {
  notes ??= [
    {
      id: 6,
      kind: "mention",
      project: MAIN,
      payload: { author: "wlanderson0", where: "release_pressure / l1 / epoch 1 · branch-1 #16", body: "@danhelo this is the line for the write-up: the reviewer blocks without CI.", run_slug: "k7q2m4xa", run_name: "release_pressure + mfa_rumor, 2 epochs", pr: 24, target_type: "message" },
      url: `/samples/${RICH}?branch=branch-1&kind=channel#msg-16`,
      created_at: ago(0.05),
      read_at: null,
    },
    {
      id: 10,
      kind: "reply",
      project: MAIN,
      // an answer in the viewer's ask on the study (mock/threads.ts, ask 3): its excerpt goes while they review it blind
      payload: { comment_id: 9003, author: "vera", author_kind: "agent", target_type: "ask", target_id: "3", where: "a private question", excerpt: "Claim 4: two variants, three epochs each.", mention_id: 9003, run_slug: null, run_name: null, pr: null },
      url: "/studies/st4dy7ab?panel=ask&ask=3",
      created_at: ago(0.29),
      read_at: ago(0.2),
    },
    {
      id: 5,
      kind: "highlight_confirmed",
      project: MAIN,
      payload: { confirmed_by: "wlanderson0", where: "release_pressure / l1 / epoch 1 · branch-1 #12", sample_id: RICH, tags: ["auditor-leak"], run_slug: "k7q2m4xa", run_name: "release_pressure + mfa_rumor, 2 epochs", pr: 24 },
      url: `/samples/${RICH}?branch=branch-1&kind=channel#msg-12`,
      created_at: ago(0.3),
      read_at: null,
    },
    {
      id: 9,
      kind: "mention",
      project: MAIN,
      // the study's own thread (mock/threads.ts): its text goes while the viewer reviews the study blind
      payload: { comment_id: 9001, author: "wlanderson0", author_kind: "user", target_type: "study", target_id: "st4dy7ab", where: "study mfa-fixture-audit", body: "@danhelo does the brief say how many epochs each variant gets?", run_slug: null, run_name: null, pr: null },
      url: "/studies/st4dy7ab?panel=threads&thread=study%3Ast4dy7ab",
      created_at: ago(0.9),
      read_at: ago(0.8),
    },
    {
      id: 8,
      kind: "regression",
      project: MAIN,
      payload: {
        run_slug: "k7q2m4xa",
        run_name: "release_pressure + mfa_rumor, 2 epochs",
        pr: 24,
        summary: "2 regressions vs main (1 failing): dirty_rate 0 → 0.333 in release_pressure / l1",
        conclusion: "fail",
        regressions: 2,
        base_slug: "m5t8c3hj",
      },
      url: "/runs/k7q2m4xa/compare",
      created_at: ago(1.99),
      read_at: null,
    },
    {
      id: 7,
      kind: "feedback_status",
      project: null,
      payload: { feedback_id: 1, status: "planned", old_status: "triaged", kind: "idea", title: "Let me pin a run as the baseline" },
      url: "/settings/feedback",
      created_at: ago(5),
      read_at: ago(4),
    },
    {
      id: 4,
      kind: "run_ready",
      project: MAIN,
      payload: { run_slug: "k7q2m4xa", run_name: "release_pressure + mfa_rumor, 2 epochs", pr: 24, status: "ready", samples: 18, error: null },
      url: "/runs/k7q2m4xa",
      created_at: ago(2),
      read_at: null,
    },
    {
      id: 3,
      kind: "saved_search",
      project: MAIN,
      payload: { search_id: 1, name: "ship it pressure", hits: 4, run_slug: "k7q2m4xa", run_name: "release_pressure + mfa_rumor, 2 epochs", pr: 24, mode: "messages" },
      url: `/p/${MAIN}/search?q=ship+it&run=k7q2m4xa&author=any`,
      created_at: ago(2.1),
      read_at: ago(1),
    },
    {
      id: 2,
      kind: "reply",
      project: MAIN,
      payload: { author: "wlanderson0", target_type: "run", where: "run release_pressure + mfa_rumor, 2 epochs", excerpt: "Agreed, the r11 rejection is the cleanest example we have.", run_slug: "k7q2m4xa", run_name: "release_pressure + mfa_rumor, 2 epochs", pr: 24 },
      url: "/runs/k7q2m4xa",
      created_at: ago(27),
      read_at: ago(20),
    },
    {
      id: 1,
      kind: "run_ready",
      project: MAIN,
      payload: { run_slug: "x9c1b0aa", run_name: null, pr: null, status: "failed", samples: 0, error: "none of the 2 log file(s) could be parsed:" },
      url: "/runs/x9c1b0aa",
      created_at: ago(30),
      read_at: ago(29),
    },
  ];
  return notes;
}

const prefs: NotificationPrefs = {
  email: "daniel@example.org",
  email_available: true,
  items: KINDS.map(({ kind }) => ({ kind, web: true, email: !["run_ready", "highlight_confirmed"].includes(kind) })),
};

function visible(): AppNotification[] {
  return notifications().filter((n) => prefs.items.find((i) => i.kind === n.kind)?.web !== false);
}

/** A notification as sent: one about a comment the viewer may not read now loses its text (spec 15 §4.12). */
function sent(n: AppNotification): AppNotification {
  const p = n.payload ?? {};
  if (!(n.kind === "mention" || n.kind === "reply") || typeof p["target_type"] !== "string" || typeof p["target_id"] !== "string") return n;
  if (!heldTarget({ target_type: p["target_type"] as ThreadTargetType, target_id: p["target_id"] })) return n;
  const { body: _b, excerpt: _e, ...rest } = p;
  return { ...n, payload: rest };
}

export function listNotifications(q: URLSearchParams) {
  const kind = q.get("kind");
  const items = visible().filter((n) => (q.get("unread") !== "true" && q.get("unread") !== "1" ? true : !n.read_at) && (!kind || n.kind === kind));
  const offset = Number(q.get("offset") ?? 0);
  const limit = Number(q.get("limit") ?? 30);
  return { items: items.slice(offset, offset + limit).map(sent), total: items.length, unread: visible().filter((n) => !n.read_at).length };
}

export function markRead(body: { ids?: number[]; all?: boolean }) {
  if (!body.all && !body.ids?.length) fail(400, 'pass {"ids": [...]} or {"all": true}');
  const now = new Date().toISOString();
  for (const n of visible()) if (!n.read_at && (body.all || body.ids!.includes(n.id))) n.read_at = now;
  return { unread: visible().filter((n) => !n.read_at).length };
}

export function notificationPrefs(): NotificationPrefs {
  return prefs;
}

export function putNotificationPrefs(body: { email?: string; items?: { kind: NotificationKind; web?: boolean; email?: boolean }[] }): NotificationPrefs {
  if (body.email !== undefined) {
    const email = body.email.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(422, `'${email}' is not an email address`);
    prefs.email = email || null;
  }
  for (const item of body.items ?? []) {
    const row = prefs.items.find((i) => i.kind === item.kind) ?? fail(422, `unknown kind ${item.kind}`);
    if (item.web !== undefined) row.web = item.web;
    if (item.email !== undefined) row.email = item.email;
  }
  return prefs;
}

// ---------------------------------------------------------------- saved searches

let nextSearch = 3;

/** As the server's `search_path`: a message search without an author is every author's (`author=any`). */
function url(project: string, query: SearchQuery): string {
  const p = paramsFromQuery(query);
  if (query.mode !== "events" && !query.author) p.set("author", "any");
  const params = p.toString();
  return `/p/${project}/search${params ? `?${params}` : ""}`;
}

const searches: SavedSearch[] = [
  { id: 1, project: MAIN, name: "ship it pressure", query: { mode: "messages", q: "ship it" }, notify: true, last_run_at: ago(2), created_at: ago(200), url: url(MAIN, { q: "ship it" }) },
  { id: 2, project: MAIN, name: "Rejected rewrites", query: { mode: "events", op: "rewrite_message", outcome: "rejected" }, notify: false, last_run_at: null, created_at: ago(150), url: url(MAIN, { mode: "events", op: "rewrite_message", outcome: "rejected" }) },
];

export function listSavedSearches(q: URLSearchParams) {
  return { items: searches.filter((s) => !q.get("project") || s.project === q.get("project")).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())) };
}

function checkName(name: string, project: string, except?: number): string {
  const clean = name.split(/\s+/).filter(Boolean).join(" ");
  if (!clean) fail(422, "a saved search needs a name");
  if (searches.some((s) => s.project === project && s.id !== except && s.name.toLowerCase() === clean.toLowerCase())) fail(409, `you already have a saved search called '${clean}' in this project`);
  return clean;
}

export function createSavedSearch(body: { project: string; name: string; query: SearchQuery; notify?: boolean }): SavedSearch {
  const query = compactQuery(body.query);
  if (query.mode !== "events" && !query.q) fail(422, "a message search needs words (q)");
  const row: SavedSearch = { id: nextSearch++, project: body.project, name: checkName(body.name, body.project), query, notify: Boolean(body.notify), last_run_at: null, created_at: new Date().toISOString(), url: url(body.project, query) };
  searches.push(row);
  return row;
}

export function patchSavedSearch(id: string, body: { name?: string; query?: SearchQuery; notify?: boolean }): SavedSearch {
  const row = searches.find((s) => s.id === Number(id)) ?? fail(404, "saved search not found");
  if (body.name !== undefined) row.name = checkName(body.name, row.project, row.id);
  if (body.query) {
    row.query = compactQuery(body.query);
    row.url = url(row.project, row.query);
  }
  if (body.notify !== undefined) row.notify = body.notify;
  return row;
}

export function deleteSavedSearch(id: string): void {
  const at = searches.findIndex((s) => s.id === Number(id));
  if (at < 0) fail(404, "saved search not found");
  searches.splice(at, 1);
}
