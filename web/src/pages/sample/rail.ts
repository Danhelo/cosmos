// The sample page's side rail (Notes | Details): the header's outcome strip asks the Transcript tab to show a
// rail tab (and an element in it); on phones the rail is a sheet, so asking opens it.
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

export const RailContext = createContext<Rail>({ request: null, show: () => undefined, done: () => undefined });

export const useRail = (): Rail => useContext(RailContext);
