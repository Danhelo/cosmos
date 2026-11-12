// The side panel's contract (docs/specs/14 §2.7, §5.5): what a page registers with `usePanel` and how it opens
// the panel. Package 14-B lands these signatures as a stub, so pages can call them before the panel exists;
// package 14-D builds the panel and these functions.
import type { ReactNode } from "react";
import type { Message, MessageKind } from "../api";

export type PanelTab = "threads" | "ask" | "details";
export type PanelKind = "home" | "list" | "run" | "sample" | "study" | "writeup" | "other";
export type PanelScope = { project: string } | { run: string } | { sample: number } | { study: string };
/** What the Ask tab asks about (spec 15's nine types); `label` is also the palette's Ask row subject. */
export interface AskContext {
  type: string;
  id: string;
  url: string;
  label: string;
}
export interface ThreadTarget {
  target_type: string;
  target_id: string;
  label: string;
}
export interface DetailsSection {
  id: string;
  title: string;
  open?: boolean;
  body: ReactNode;
}
/** The sample page's transcript, handed to spec 15's ThreadsTab as it is. */
export interface TranscriptFacts {
  messages: Map<number, Message>;
  kind: MessageKind;
  loaded: boolean;
  transcriptSize?: number;
  agent?: string | null;
  onJump: (seq: number, to?: number) => void;
}
export type PendingAsk = { text: string; send: boolean };

export interface PanelRegistration {
  kind: PanelKind;
  scope: PanelScope;
  context: AskContext;
  targets?: ThreadTarget[];
  details?: DetailsSection[];
  threadsLead?: ReactNode;
  threadsAfter?: ReactNode;
  transcript?: TranscriptFacts;
  hold?: ReactNode;
  defaultOpen?: boolean;
}

/** The page's panel content while it is mounted. Stub until 14-D. */
export function usePanel(_p: PanelRegistration): void {}

/** Opens the panel on `tab`; `target` is a Details section id or a thread key. Stub until 14-D. */
export function openPanel(_tab: PanelTab, _target?: string, _opts?: { ask?: PendingAsk }): void {}

/** Stub until 14-D. */
export function closePanel(): void {}

/** The pending question, once, then null. Stub until 14-D. */
export function takeAsk(): PendingAsk | null {
  return null;
}

/** Stub until 14-D. */
export function setTabCount(_tab: "threads", _n: number | null): void {}

/** Stub until 14-D: the panel is closed and has no tab. */
export function usePanelState(): { open: boolean; tab: PanelTab; full: boolean; available: PanelTab[]; held: boolean; ask: PendingAsk | null } {
  return { open: false, tab: "details", full: false, available: [], held: false, ask: null };
}

/** Whether the panel starts open (pure). Stub until 14-D: closed. */
export function defaultOpen(_kind: PanelKind, _width: number, _stored: boolean | null, _page?: boolean): boolean {
  return false;
}

/** `?panel=` and the parameters that ride along (pure). Stub until 14-D. */
export function readPanelParams(_search: string): { tab?: PanelTab; keep: Record<string, string> } {
  return { keep: {} };
}
