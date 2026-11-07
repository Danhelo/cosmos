import { createContext } from "react";

/** Where a tool call in a transcript links to, by the call's id: the study page's L2 transcript links each
 * `run_experiment` call to its experiment's run. Empty everywhere else. */
export interface ToolCallLink {
  to: string;
  label: string;
}

export const ToolCallLinks = createContext<ReadonlyMap<string, ToolCallLink>>(new Map());
