// The sample page's side rail (Notes | Details), kept where there is no side panel (a share link): the header's
// outcome strip asks the Transcript tab to show a rail tab (and an element in it); on phones the rail is a sheet,
// so asking opens it. Only the sample page provides it: a transcript without it is shown elsewhere.
import { createContext, useContext } from "react";

export type RailTab = "notes" | "details";

/** A request to show a rail tab: `target` is the id of an element in it to bring into view. */
export interface RailRequest {
  tab: RailTab;
  target?: string;
  /** Bumped on every request, so asking twice for the same tab still shows it. */
  seq: number;
}

export interface Rail {
  request: RailRequest | null;
  show: (tab: RailTab, target?: string) => void;
  /** The Transcript tab took the request. */
  done: (seq: number) => void;
}

/** The context's value outside the sample page (a study's Transcript tab, a blind frame). */
export const NO_RAIL: Rail = { request: null, show: () => undefined, done: () => undefined };

export const RailContext = createContext<Rail>(NO_RAIL);

export const useRail = (): Rail => useContext(RailContext);
