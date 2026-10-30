// Notifications (docs/specs/08-researcher-ux.md "Notifications"): what each kind says in the bell and the
// inbox, and how the inbox groups them by day. Pure. Payload fields are read defensively: notifications
// outlive the code that wrote them, and other specs add kinds.
import type { AppNotification, NotificationKind } from "../api";
import { plural } from "./format";

export const KINDS: { kind: NotificationKind; label: string; hint: string }[] = [
  { kind: "mention", label: "Mentions", hint: "Someone, or an agent, wrote @you in a comment" },
  { kind: "reply", label: "Replies", hint: "A new comment in a thread you wrote in, or an agent's answer to you" },
  { kind: "run_ready", label: "Your runs", hint: "A run you uploaded is ready, or failed to parse" },
  { kind: "regression", label: "Regressions", hint: "A run you uploaded did worse than its baseline" },
  { kind: "feedback_status", label: "Feedback", hint: "Your bug report or feedback changed status" },
  { kind: "highlight_confirmed", label: "Confirmed highlights", hint: "Someone confirmed a highlight you proposed" },
  { kind: "saved_search", label: "Saved searches", hint: "A new run has hits for a saved search you watch" },
];

export type Tone = "mention" | "reply" | "ok" | "danger" | "warn" | "highlight" | "search" | "info";

export interface Described {
  /** One line: who did what. */
  title: string;
  /** Where it happened (a transcript moment, a run). */
  where?: string;
  /** A short excerpt the person wrote (a comment), shown as text. */
  excerpt?: string;
  tone: Tone;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/** `run <name>`, without saying "run" twice for a default name (as the server does). */
export function runLabel(name: unknown, slug: unknown): string {
  const label = text(name) || text(slug);
  return /^run /i.test(label) ? label : `run ${label}`;
}

export function describe(n: AppNotification): Described {
  const p = n.payload ?? {};
  const where = text(p["where"]) || undefined;
  const run = runLabel(p["run_name"], p["run_slug"]);
  switch (n.kind) {
    case "mention":
      return { title: `@${text(p["author"])} mentioned you`, where, excerpt: text(p["body"]) || undefined, tone: "mention" };
    case "reply":
      // an agent's answer to a mention you wrote carries the mention's id (docs/specs/05-agents.md)
      if (p["mention_id"] !== undefined && p["mention_id"] !== null)
        return { title: `@${text(p["author"])} answered you`, where, excerpt: text(p["excerpt"]) || undefined, tone: "reply" };
      return { title: `@${text(p["author"])} replied in a thread you wrote in`, where, excerpt: text(p["excerpt"]) || undefined, tone: "reply" };
    case "run_ready": {
      if (p["status"] === "failed") return { title: `Your ${run} failed to parse`, excerpt: text(p["error"]) || undefined, tone: "danger" };
      const samples = typeof p["samples"] === "number" ? ` · ${plural(p["samples"], "sample")}` : "";
      return { title: `Your ${run} is ready${samples}`, tone: "ok" };
    }
    case "regression":
      return { title: `${run.charAt(0).toUpperCase()}${run.slice(1)} has a regression`, excerpt: text(p["summary"]) || undefined, tone: "warn" };
    case "feedback_status":
      return { title: `Your feedback is now ${text(p["status"]) || "updated"}`, where: text(p["title"]) || undefined, tone: "info" };
    case "highlight_confirmed":
      return { title: `@${text(p["confirmed_by"])} confirmed your highlight`, where, tone: "highlight" };
    case "saved_search": {
      const hits = typeof p["hits"] === "number" ? p["hits"] : 0;
      return { title: `“${text(p["name"])}”: ${plural(hits, "new hit")}`, where: `in ${run}`, tone: "search" };
    }
    default:
      return { title: String(n.kind).replace(/_/g, " "), where, tone: "info" };
  }
}

/** The inbox's day headings: Today, Yesterday, then the date. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const day = new Date(iso);
  if (Number.isNaN(day.getTime())) return "Earlier";
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(day)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, { weekday: days < 7 ? "long" : undefined, year: days < 300 ? undefined : "numeric", month: "short", day: "numeric" });
}

/** Notifications in runs of the same day, newest first as they come. */
export function byDay(items: readonly AppNotification[], now: Date = new Date()): { day: string; items: AppNotification[] }[] {
  const out: { day: string; items: AppNotification[] }[] = [];
  for (const n of items) {
    const day = dayLabel(n.created_at, now);
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(n);
    else out.push({ day, items: [n] });
  }
  return out;
}

/** The bell's count as shown: `9+` above nine. */
export function countLabel(unread: number): string {
  return unread > 9 ? "9+" : String(unread);
}
