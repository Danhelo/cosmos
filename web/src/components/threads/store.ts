// What the Threads tab keeps while the page lives (docs/specs/15 §5.3, §5.4): unsent text per thread or ask
// (`draftKey`), the thread a caller asked to open with its composer focused, and the project's agents (for a
// turn's `<where>`). `openThread` is how other parts of the app open a thread.
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, type ProjectAgent, type SharedComments } from "../../api";
import { openPanel } from "../../lib/sidePanel";
import { threadKey } from "../../lib/threads";

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The unsent text under `key` ("" when none). */
export function getDraft(key: string): string {
  return drafts.get(key) ?? "";
}

export function setDraft(key: string, text: string): void {
  if (getDraft(key) === text) return;
  if (text) drafts.set(key, text);
  else drafts.delete(key);
  changed();
}

/** Whether the viewer has unsent text under `key` (a row's "Draft"). */
export function hasDraft(key: string): boolean {
  return getDraft(key).trim() !== "";
}

/** Re-renders when any draft changes; returns a number that changes with them. */
export function useDrafts(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

/** A thread whose composer takes focus when its view next opens (`c` on a message, "Comment on this claim"). */
let compose: string | null = null;

/** Takes the "focus the composer" request for `key`, once. */
export function takeCompose(key: string): boolean {
  if (compose !== key) return false;
  compose = null;
  return true;
}

/**
 * Opens the side panel's Threads tab on a thread (the panel puts `thread=<key>` in the URL); with `compose`,
 * its composer takes focus. Spec 17 calls it for "Comment on this claim"; specs 16 and 18 call `openPanel`.
 */
export function openThread(p: { target_type: string; target_id: string; compose?: boolean }): void {
  const key = threadKey(p);
  compose = p.compose ? key : null;
  openPanel("threads", key);
  changed();
}

// ------------------------------------------------------------------ the project's agents

const agents = new Map<string, Promise<ProjectAgent[]>>();

/** The project's agents, fetched once per project and page load (a turn's `<where>` while it has no answer). */
export function useProjectAgents(project: string | undefined): ProjectAgent[] | undefined {
  const [items, setItems] = useState<{ project: string; items: ProjectAgent[] }>();
  useEffect(() => {
    if (!project) return;
    let live = true;
    let pending = agents.get(project);
    if (!pending) {
      pending = api.agents(project).then((r) => r.items);
      pending.catch(() => agents.delete(project));
      agents.set(project, pending);
    }
    pending.then(
      (found) => live && setItems({ project, items: found }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [project]);
  return items && items.project === project ? items.items : undefined;
}

// ------------------------------------------------------------------ a share link's comments

const shared = new Map<string, Promise<SharedComments>>();

/** `GET /api/shared/{token}/comments` for a scope, asked once per page load: a shared sample's markers and its
 * Comments list read the same answer. `fresh` asks again (Try again); a failed answer is not kept. */
export function sharedComments(token: string, query: { run: string } | { sample: number }, fresh = false): Promise<SharedComments> {
  const key = `${token}|${JSON.stringify(query)}`;
  let pending = fresh ? undefined : shared.get(key);
  if (!pending) {
    const asked = api.sharedComments(token, query);
    // a failed answer leaves the cache, unless a newer ask (Try again) has taken its place
    asked.catch(() => shared.get(key) === asked && shared.delete(key));
    shared.set(key, asked);
    pending = asked;
  }
  return pending;
}
