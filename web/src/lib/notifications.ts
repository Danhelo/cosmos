// Notifications (docs/specs/08-researcher-ux.md "Notifications"): what each kind says in the bell and the
// inbox, the run (and PR) each is about, and how the inbox groups them by kind. Pure. Payload fields are read defensively: notifications
// outlive the code that wrote them, and other specs add kinds.
import type { AppNotification, NotificationKind } from "../api";
import { plural } from "./format";
import { toPlainText } from "./markdown";

export const KINDS: { kind: NotificationKind; label: string; hint: string }[] = [
  { kind: "mention", label: "Mentions", hint: "Someone, or an agent, wrote @you in a comment" },
  { kind: "reply", label: "Replies", hint: "A new comment in a thread you wrote in, or an agent's answer to you" },
  { kind: "run_ready", label: "Your runs", hint: "A run you uploaded is ready, or failed to parse" },
  { kind: "regression", label: "Regressions", hint: "A run you uploaded did worse than its baseline" },
  { kind: "feedback_status", label: "Feedback", hint: "Your bug report or feedback changed status" },
  { kind: "highlight_confirmed", label: "Confirmed highlights", hint: "Someone confirmed a highlight you proposed" },
  { kind: "saved_search", label: "Saved searches", hint: "A new run has hits for a saved search you watch" },
];

/** The inbox's sections, in order, and the kinds in each. A kind in none of them (one added later) goes under
 * "Other". Site admins also get an "Admin" section, from `/api/me` rather than from notifications. */
export const GROUPS: { key: string; label: string; kinds: NotificationKind[] }[] = [
  { key: "conversations", label: "Mentions & replies", kinds: ["mention", "reply", "highlight_confirmed"] },
  { key: "runs", label: "Runs & regressions", kinds: ["run_ready", "regression", "saved_search"] },
  { key: "feedback", label: "Feedback", kinds: ["feedback_status"] },
];

export type Tone = "mention" | "reply" | "ok" | "danger" | "warn" | "highlight" | "search" | "info";

export interface Described {
  /** One line: who did what. */
  title: string;
  /** Where it happened (a transcript moment, a run). */
  where?: string;
  /** A short excerpt the person wrote (a comment), shown as text. */
  excerpt?: string;
  /** The run it is about: its name (else its slug) and its PR, shown on a line of their own. */
  run?: { name: string; pr: number | null };
  tone: Tone;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/** A comment's excerpt as plain text: the server cuts the raw body, which may hold Markdown (spec 15 §2.7). */
function excerpt(value: unknown): string | undefined {
  return toPlainText(text(value)).trim() || undefined;
}

/** The run a payload names (`run_name`, else `run_slug`) and its PR (`pr`, notifications written since the UI
 * refresh), or nothing. */
function runOf(p: Record<string, unknown>): Described["run"] {
  const name = text(p["run_name"]) || text(p["run_slug"]);
  if (!name) return undefined;
  const pr = typeof p["pr"] === "number" && Number.isInteger(p["pr"]) && p["pr"] > 0 ? p["pr"] : null;
  return { name, pr };
}

/** What a notification says. Titles leave the run out: the row shows it, with its PR, on its own line. */
export function describe(n: AppNotification): Described {
  const p = n.payload ?? {};
  const run = runOf(p);
  // a comment on a run is "where" its run is: the run line says it already
  const where = (run && p["target_type"] === "run" ? "" : text(p["where"])) || undefined;
  const said = (d: Omit<Described, "run">): Described => (run ? { ...d, run } : d);
  switch (n.kind) {
    case "mention":
      return said({ title: `@${text(p["author"])} mentioned you`, where, excerpt: excerpt(p["body"]), tone: "mention" });
    case "reply":
      // an agent's answer to a mention you wrote carries the mention's id (docs/specs/05-agents.md)
      if (p["mention_id"] !== undefined && p["mention_id"] !== null)
        return said({ title: `@${text(p["author"])} answered you`, where, excerpt: excerpt(p["excerpt"]), tone: "reply" });
      return said({ title: `@${text(p["author"])} replied in a thread you wrote in`, where, excerpt: excerpt(p["excerpt"]), tone: "reply" });
    case "run_ready": {
      if (p["status"] === "failed") return said({ title: "Your run failed to parse", excerpt: text(p["error"]) || undefined, tone: "danger" });
      const samples = typeof p["samples"] === "number" ? ` · ${plural(p["samples"], "sample")}` : "";
      return said({ title: `Your run is ready${samples}`, tone: "ok" });
    }
    case "regression":
      return said({ title: "Regression against the baseline", excerpt: text(p["summary"]) || undefined, tone: "warn" });
    case "feedback_status":
      return { title: `Your feedback is now ${text(p["status"]) || "updated"}`, where: text(p["title"]) || undefined, tone: "info" };
    case "highlight_confirmed":
      return said({ title: `@${text(p["confirmed_by"])} confirmed your highlight`, where, tone: "highlight" });
    case "saved_search": {
      const hits = typeof p["hits"] === "number" ? p["hits"] : 0;
      return said({ title: `“${text(p["name"])}”: ${plural(hits, "new hit")}`, tone: "search" });
    }
    default:
      return said({ title: String(n.kind).replace(/_/g, " "), where, tone: "info" });
  }
}

/** The inbox's section of a kind: its key and label ("other" for a kind no section lists). */
export function groupOf(kind: string): { key: string; label: string } {
  const group = GROUPS.find((g) => (g.kinds as string[]).includes(kind));
  return group ? { key: group.key, label: group.label } : { key: "other", label: "Other" };
}

/** Notifications by section, in the sections' order, each newest first as they come; empty sections left out. */
export function byGroup(items: readonly AppNotification[]): { key: string; label: string; items: AppNotification[] }[] {
  const out = [...GROUPS.map((g) => ({ key: g.key, label: g.label, items: [] as AppNotification[] })), { key: "other", label: "Other", items: [] as AppNotification[] }];
  for (const n of items) out.find((g) => g.key === groupOf(n.kind).key)!.items.push(n);
  return out.filter((g) => g.items.length);
}

/** The bell's count as shown: `9+` above nine. */
export function countLabel(unread: number): string {
  return unread > 9 ? "9+" : String(unread);
}
