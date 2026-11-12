// Share links (docs/SPEC.md "v2: Share links"): read-only pages under /s/<token> for people without an account.
import type { Role, SharedInfo, ShareLink, ShareTarget, SharingSettings } from "../api";
import { hasRole } from "./projects";

const SHARED_PATH = /^\/s\/([^/?#]+)/;

/** The token of a shared page (`/s/<token>/...`), else null. The app then runs under `/s/<token>`. */
export function sharedToken(pathname: string): string | null {
  return SHARED_PATH.exec(pathname)?.[1] ?? null;
}

type Scope = Pick<SharedInfo, "target_type" | "run_slug" | "sample_id" | "branch" | "range">;

/** Where a link opens: its run, or its sample on the link's branch (a range scrolled to its first message). */
export function landingPath(info: Scope): string {
  if (info.target_type === "run") return `/runs/${encodeURIComponent(info.run_slug ?? "")}`;
  const query = info.branch ? `?${new URLSearchParams({ branch: info.branch }).toString()}` : "";
  const hash = info.target_type === "range" && info.range ? `#msg-${info.range.from}` : "";
  return `/samples/${info.sample_id}${query}${hash}`;
}

/**
 * Whether an in-app path (as the pages link it: `/runs/<slug>`, `/samples/12?branch=b#msg-3`) is inside what
 * the link shows. A run link reaches the run and its samples; a sample or range link that sample; a branch
 * link that sample on its own branch only. A run link also reaches its run's study page (`/studies/<slug>`, which the
 * API opens only for that study), any run's reports (`/runs/<slug>/reports/<path>`) and pages (`/pages/<id>`), which the API
 * answers only for what the link reaches; sample, branch and range links do not. The API refuses the rest anyway; this keeps such links off the page.
 */
export function inShareScope(info: Scope, to: string): boolean {
  let url: URL;
  try {
    url = new URL(to, "http://share.invalid");
  } catch {
    return false;
  }
  if (url.origin !== "http://share.invalid") return false;
  const path = url.pathname;
  if (path === "/" || path === "") return true;
  if (info.target_type === "run") {
    // the study of the shared run, read-only (spec 12): the API answers only for that one
    if (/^\/studies\/[^/]+$/.test(path)) return true;
    // a report of a run and a page (spec 16 §7): the API decides which of them the link reaches
    if (/^\/runs\/[^/]+\/reports\/.+$/.test(path) || /^\/pages\/\d+$/.test(path)) return true;
    if (path === `/runs/${encodeURIComponent(info.run_slug ?? "")}`) return true;
    return /^\/samples\/\d+$/.test(path);
  }
  if (path !== `/samples/${info.sample_id}`) return false;
  if (info.target_type !== "branch") return true;
  const branch = url.searchParams.get("branch");
  return branch === null || branch === info.branch;
}

const DAY_CHOICES = [1, 7, 30, 90, 365];

/** A new link's life, in days: what the Share dialog offers (at most the project's `maxDays`; null: also never). */
export function expiryChoices(maxDays: number | null): { days: number | null; label: string }[] {
  const days = DAY_CHOICES.filter((d) => maxDays === null || d <= maxDays);
  if (maxDays !== null && !days.includes(maxDays)) days.push(maxDays);
  const choices: { days: number | null; label: string }[] = days.map((d) => ({ days: d, label: d === 1 ? "1 day" : `${d} days` }));
  if (maxDays === null) choices.push({ days: null, label: "Never expires" });
  return choices;
}

/** The life a new link gets unless the creator picks another: a week, or the project's cap when shorter. */
export function defaultExpiry(maxDays: number | null): number {
  return Math.min(7, maxDays ?? 7);
}

const DAY = 86_400_000;

/** "expires in 6 days", "expires today", "expired 2 days ago", "never expires". */
export function expiryText(expiresAt: string | null, now: number = Date.now()): string {
  if (!expiresAt) return "never expires";
  const left = Date.parse(expiresAt) - now;
  if (left <= 0) {
    const ago = Math.floor(-left / DAY);
    return ago < 1 ? "expired today" : `expired ${ago === 1 ? "1 day" : `${ago} days`} ago`;
  }
  // rounded, so a link made a moment ago for 7 days still "expires in 7 days"
  const hours = Math.round(left / 3_600_000);
  if (hours < 24) return `expires in ${hours <= 1 ? "1 hour" : `${hours} hours`}`;
  const days = Math.round(left / DAY);
  return `expires in ${days === 1 ? "1 day" : `${days} days`}`;
}

/** What a link shows, in words. */
export function shareTargetLabel(type: ShareTarget, targetId: string): string {
  if (type === "run") return `run ${targetId}`;
  const [sample, branch, range] = targetId.split(":");
  if (type === "sample") return `sample ${sample}`;
  if (type === "branch") return `${branch} of sample ${sample}`;
  const [from, to] = (range ?? "").split("-");
  return `messages #${from}–#${to} on ${branch} of sample ${sample}`;
}

/** A project's list of links names each one's sample as the reading pages do (`scenario / condition / epoch
 * n`), not by its database id; a run, or a link whose sample is gone, keeps shareTargetLabel. */
export function shareLinkLabel(link: Pick<ShareLink, "target_type" | "target_id" | "sample">): string {
  const s = link.sample;
  if (link.target_type === "run" || !s) return shareTargetLabel(link.target_type, link.target_id);
  const name = `${s.scenario} / ${s.condition} / epoch ${s.epoch}`;
  const [, branch, range] = link.target_id.split(":");
  if (link.target_type === "sample" || !branch) return name;
  if (link.target_type === "branch") return `${branch} of ${name}`;
  const [from, to] = (range ?? "").split("-");
  return `${from === to ? `message #${from}` : `messages #${from}–#${to}`} on ${branch} of ${name}`;
}

/** What a share link shows, for its banner: named as the Share dialog names it, by kind and never by a database
 * id ("This sample, all its branches", "Messages #3–#6 on branch-1"). */
export function sharedWhat(info: { target_type: ShareTarget; branch: string | null; range: { from: number; to: number } | null }): string {
  if (info.target_type === "run") return "This run, its samples and their transcripts";
  if (info.target_type === "sample") return "This sample, all its branches";
  if (info.target_type === "branch") return info.branch ? `Branch ${info.branch} of this sample` : "One branch of this sample";
  const r = info.range;
  const which = !r ? "Messages" : r.from === r.to ? `Message #${r.from}` : `Messages #${r.from}–#${r.to}`;
  return info.branch ? `${which} on ${info.branch}` : which;
}

/** The Share dialog's title: what it shares, by kind ("Share this sample", "Share messages #3–#6"), never by a
 * database id (the dialog's subtitle says where it is). */
export function shareTitle(type: ShareTarget, targetId: string): string {
  if (type !== "range") return `Share this ${type}`;
  const [from, to] = (targetId.split(":")[2] ?? "").split("-");
  return from === to ? `Share message #${from}` : `Share messages #${from}–#${to}`;
}

/** A link's target as a member's page: the run, the sample, the branch, the range's first message. */
export function targetPath(link: { target_type: ShareTarget; target_id: string; run_slug: string }): string {
  if (link.target_type === "run") return `/runs/${encodeURIComponent(link.run_slug)}`;
  const [sample, branch, range] = link.target_id.split(":");
  if (link.target_type === "sample" || !branch) return `/samples/${sample}`;
  const query = new URLSearchParams({ branch }).toString();
  return link.target_type === "range" ? `/samples/${sample}?${query}#msg-${(range ?? "").split("-")[0]}` : `/samples/${sample}?${query}`;
}

/**
 * A range's target id (`<sample>:<branch>:<from>-<to>`) from the message numbers typed in the Share dialog, or
 * null when they do not make a range: either is missing or not a number, or the range ends before it starts.
 */
export function rangeTargetId(sampleId: number, branch: string, from: string, to: string): string | null {
  const first = from.trim();
  const last = to.trim();
  if (!/^\d+$/.test(first) || !/^\d+$/.test(last) || Number(last) < Number(first)) return null;
  return `${sampleId}:${branch}:${Number(first)}-${Number(last)}`;
}

/**
 * What a project member's Share button opens: `create` (the dialog that makes links) for uploaders and admins
 * while the project shares, `hint` (the dialog that says where to turn sharing on) for its admins while it does
 * not, and no button at all (null) for everyone else and on a shared page.
 */
export function shareButtonMode(role: Role | null | undefined, sharing: SharingSettings | undefined, onSharedPage: boolean): "create" | "hint" | null {
  if (onSharedPage || !hasRole(role, "uploader")) return null;
  if (sharing?.enabled) return "create";
  return hasRole(role, "admin") ? "hint" : null;
}
