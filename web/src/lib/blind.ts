// Starting blind review (RULINGS, sixth round): a study's conclusions show unless the member is reviewing it
// blind, so every control that leads to `/studies/:slug/review` records the start (`POST /api/studies/{slug}/blind`)
// and only then opens the page. A failed start stays where it is and says so. Pure: components/BlindReview.tsx
// wires it to the API, the router and the toast.
import type { StudyBlind } from "../api";
import type { PaletteAction } from "./palette";

/** Whether a member may still review a study blind: a claim unanswered and blind review not closed (a reveal, or
 * every claim answered while reviewing blind). */
export function canReviewBlind(blind: StudyBlind, total: number, answered: number): boolean {
  return blind !== "closed" && answered < total;
}

/** Whether a read failed because its answer is veiled: `409` with `reason: "veiled"`, a study's conclusions (or
 * an ask about them) asked for by a member reviewing it blind. Blind review can start after a page has read the
 * study as shown (in another tab, or on the review page left before its start landed), so a page that meets
 * this answer shows the veil and reads the study again; it is not an error to report. */
export function veiledAnswer(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { status, body } = error as { status?: unknown; body?: unknown };
  return status === 409 && typeof body === "object" && body !== null && (body as { reason?: unknown }).reason === "veiled";
}

/** The fixed line of a failed start. */
export const START_FAILED = "Couldn't start blind review. Try again.";

/** Blind review of a study, at one claim when `claim` is given. */
export function blindReviewPath(slug: string, claim?: number | null): string {
  return `/studies/${encodeURIComponent(slug)}/review${claim != null ? `?claim=${claim}` : ""}`;
}

/** What starting needs: the start itself, the way to open a path, and what to do when the start failed. */
export interface BlindStart {
  start: (slug: string) => Promise<unknown>;
  open: (path: string) => void;
  failed: () => void;
}

/** Starts the member's blind review of `slug`, then opens it; true when it opened. A failed start opens nothing. */
export async function startBlindReview(slug: string, claim: number | null | undefined, deps: BlindStart): Promise<boolean> {
  try {
    await deps.start(slug);
  } catch {
    deps.failed();
    return false;
  }
  deps.open(blindReviewPath(slug, claim));
  return true;
}

/** The palette's command for blind review (spec 14 §2.6, the study page's `Review blind`). */
export function blindReviewAction(run: () => void): PaletteAction {
  return { id: "study.review", label: "Review blind", run };
}

/** Whether a click on a link should start blind review in place: a plain primary click. A click that opens a new
 * tab or window follows the link, and the review page starts blind review itself. */
export function plainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }): boolean {
  return !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** Blind review could not be started on arrival at the review page. */
export class StartFailed extends Error {}

/** The review page's queue (spec 17 §2.9). Opened with blind review never started and a claim unanswered, it starts
 * it once and reads the queue again; open, closed, or every claim answered: the queue as it is. A failed start
 * throws `StartFailed`. `wanted` is asked before the start: a page left while its first read was on the way
 * (`false`) starts nothing, so nobody is recorded as reviewing blind for a page they did not stay on. */
export async function queueStartingBlind<Q extends { blind: StudyBlind; claims: readonly unknown[] }>(
  slug: string,
  deps: { read: (slug: string) => Promise<Q>; start: (slug: string) => Promise<unknown>; wanted?: () => boolean },
): Promise<Q> {
  const queue = await deps.read(slug);
  if (queue.blind !== "none" || queue.claims.length === 0) return queue;
  if (deps.wanted && !deps.wanted()) return queue;
  try {
    await deps.start(slug);
  } catch {
    throw new StartFailed();
  }
  return deps.read(slug);
}
