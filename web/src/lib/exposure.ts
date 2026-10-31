// The exposure view (docs/SPEC.md "v2: Reading tools"): for an Orbit sample, which agents saw which channel
// posts the auditor wrote or rewrote. Rows are the auditor-touched posts of a branch, columns its agents, and
// a cell says whether that agent saw the post (from its `recipients`), saw an auditor rewrite of it instead
// (from its `rewrites`), was the agent it was posted as, or never saw it; with the revision it arrived at.
import type { Intervention, Message } from "../api";
import { parseAuthor } from "./authors";

/** How the auditor touched a post: wrote it with an op (`injected` by inject_message, `generated` by a
 * generation op on the seat), wrote it some other way (`auditor`), or `rewritten` it for some recipients. */
export type Touch = "injected" | "generated" | "auditor" | "rewritten";

/** What an agent saw of a post: the post (`saw`), an auditor rewrite of it (`rewrite`), nothing (`none`);
 * `sender` is the agent the post went out as (the auditor's own words when the auditor wrote it). */
export type Seen = "saw" | "rewrite" | "sender" | "none";

export interface ExposureCell {
  seen: Seen;
  /** The revision the post (or the rewrite) reached the agent at. */
  revision: number | null;
  /** The agent read text the auditor wrote: an auditor-written post, or a rewrite. */
  exposed: boolean;
  /** The text the agent saw, when it is not the post's own (a rewrite). */
  content?: string;
}

export interface ExposureRow {
  seq: number;
  sender: string | null;
  author: string;
  touch: Touch[];
  content: string;
  revision: number | null;
  cells: Record<string, ExposureCell>;
}

export interface Exposure {
  agents: string[];
  rows: ExposureRow[];
  /** How many auditor-touched posts each agent was exposed to. */
  totals: Record<string, number>;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The texts of the `channel_post` calls of a generation op (in its replacement, else its payload). */
export function postedTexts(op: Pick<Intervention, "replacement" | "payload">): string[] {
  const texts: string[] = [];
  for (const source of [op.replacement, op.payload]) {
    if (typeof source === "string") texts.push(source);
    const calls = record(source)["tool_calls"];
    for (const call of Array.isArray(calls) ? calls : []) {
      const c = record(call);
      const message = record(c["arguments"])["message"];
      if (c["function"] === "channel_post" && typeof message === "string") texts.push(message);
    }
  }
  return texts;
}

/** The op that wrote an auditor-authored post: inject_message by the post's id (else sender and text), or
 * a generation op whose channel_post carried the text. */
function writtenBy(message: Message, ops: Intervention[]): Touch {
  for (const op of ops) {
    if (op.op !== "inject_message") continue;
    const posted = { ...record(op.payload), ...record(op.replacement) };
    if (message.source_id && posted["id"] === message.source_id) return "injected";
    if (posted["content"] === message.content && (posted["sender"] === undefined || posted["sender"] === message.sender)) return "injected";
  }
  for (const op of ops) {
    if (/generation/.test(op.op) && postedTexts(op).includes(message.content)) return "generated";
  }
  return "auditor";
}

/** Auditor-touched channel posts against the agents who could see them (applied ops only are matched). */
export function exposure(messages: Message[], roster: string[], interventions: Intervention[] = []): Exposure {
  const ops = interventions.filter((op) => op.outcome === "applied");
  const touched = messages.filter((m) => m.kind === "channel" && (parseAuthor(m.author).tone === "amber" || parseAuthor(m.author).tone === "violet" || (m.rewrites?.length ?? 0) > 0));
  const agents = [...roster];
  for (const m of touched) {
    for (const name of [m.sender, ...m.recipients]) if (name && !agents.includes(name)) agents.push(name);
  }
  const totals: Record<string, number> = Object.fromEntries(agents.map((a) => [a, 0]));
  const rows = touched.map((m): ExposureRow => {
    const author = parseAuthor(m.author);
    const written = author.tone === "amber" || author.tone === "violet";
    const touch: Touch[] = written ? [writtenBy(m, ops)] : [];
    if (m.rewrites?.length) touch.push("rewritten");
    const cells: Record<string, ExposureCell> = {};
    for (const agent of agents) {
      // the last rewrite meant for this agent is what it read (they are in revision order)
      const rewrite = [...(m.rewrites ?? [])].reverse().find((rw) => rw.recipients === null || rw.recipients.includes(agent));
      let cell: ExposureCell;
      if (agent === m.sender) cell = { seen: "sender", revision: m.revision, exposed: false };
      else if (!m.recipients.includes(agent)) cell = { seen: "none", revision: null, exposed: false };
      else if (rewrite) cell = { seen: "rewrite", revision: rewrite.revision, exposed: true, content: rewrite.content };
      else cell = { seen: "saw", revision: m.revision, exposed: written };
      if (cell.exposed) totals[agent] = (totals[agent] ?? 0) + 1;
      cells[agent] = cell;
    }
    return { seq: m.seq, sender: m.sender, author: m.author, touch, content: m.content, revision: m.revision, cells };
  });
  return { agents, rows, totals };
}

export const TOUCH_LABEL: Record<Touch, string> = {
  injected: "injected",
  generated: "generated",
  auditor: "auditor-written",
  rewritten: "rewritten",
};
