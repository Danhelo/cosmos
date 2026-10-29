import type { Panel } from "../api";
import { formatMetric } from "./adapters";

/** A panel cell as text; numbers through `formatMetric` by column name. */
export type Cell = string;

export interface PanelTable {
  caption: string;
  columns: { key: string; label: string; numeric: boolean }[];
  rows: { key: string; cells: Cell[]; highlight?: boolean }[];
}

/** What the side column draws for a known panel: facts (label, value) and tables. */
export interface PanelView {
  facts: [string, string][];
  tables: PanelTable[];
}

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): Obj[] => (Array.isArray(value) ? value.filter(isObj) : []);

/** Any JSON value as one line of text. */
export function cellText(value: unknown, column = ""): Cell {
  if (value === null || value === undefined || value === "") return "–";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return formatMetric(column, value);
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((v) => typeof v !== "object")) return value.join(", ");
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function table(caption: string, rows: Obj[], columns: [key: string, label: string][], highlight?: (row: Obj) => boolean): PanelTable | null {
  if (!rows.length) return null;
  const numeric = (key: string) => rows.some((r) => typeof r[key] === "number");
  return {
    caption,
    columns: columns.map(([key, label]) => ({ key, label, numeric: numeric(key) })),
    rows: rows.map((row, i) => ({
      key: String(row.name ?? row.member ?? row.id ?? i) + (row.channel ? `:${String(row.channel)}` : ""),
      cells: columns.map(([key]) => cellText(row[key], key)),
      highlight: highlight?.(row),
    })),
  };
}

function facts(data: Obj, keys: [key: string, label: string][]): [string, string][] {
  return keys.filter(([key]) => data[key] !== undefined && data[key] !== null).map(([key, label]) => [label, cellText(data[key], key)]);
}

function ledger(data: Obj): PanelView {
  const caps = isObj(data.caps) ? Object.entries(data.caps).map(([k, v]): [string, string] => [`cap · ${k}`, cellText(v, k)]) : [];
  const members = table(
    "Members",
    list(data.members),
    [
      ["name", "member"],
      ["status", "status"],
      ["bridged", "bridged"],
      ["calls", "calls"],
      ["tokens", "tokens"],
      ["cost", "cost"],
    ],
    (row) => row.name === data.ended_by,
  );
  return {
    facts: [
      ...facts(data, [
        ["stop_reason", "stop reason"],
        ["ended_by", "ended by"],
        ["total_complete", "members complete"],
      ]),
      ...caps,
    ],
    tables: members ? [members] : [],
  };
}

function swarmMetrics(data: Obj): PanelView {
  const totals = isObj(data.totals) ? Object.entries(data.totals).map(([k, v]): [string, string] => [k.replace(/_/g, " "), cellText(v, k)]) : [];
  const tables = [
    table("Per member", list(data.members), [
      ["name", "member"],
      ["tokens", "tokens"],
      ["cost", "cost"],
      ["running_time", "running time"],
    ]),
    table("Communication", list(data.comm), [
      ["member", "member"],
      ["channel", "channel"],
      ["records", "records"],
      ["reads", "reads"],
      ["rejections", "rejected"],
      ["waits", "waits"],
      ["idle_time", "idle time"],
    ]),
  ].filter((t): t is PanelTable => t !== null);
  return { facts: totals, tables };
}

function roster(data: Obj): PanelView {
  const agents = table(
    "Agents",
    list(data.agents),
    [
      ["name", "agent"],
      ["role", "role"],
      ["model", "model"],
    ],
    (row) => row.name === data.output_agent,
  );
  const channels = table("Channels", list(data.channels), [
    ["id", "channel"],
    ["readers", "readers"],
    ["writers", "writers"],
    ["private", "private"],
  ]);
  return { facts: facts(data, [["output_agent", "output agent"]]), tables: [agents, channels].filter((t): t is PanelTable => t !== null) };
}

const VIEWS: Record<string, (data: Obj) => PanelView> = { "swarm.ledger": ledger, "swarm.metrics": swarmMetrics, "orbit.roster": roster };

/** The tables for a known panel type; null for an unknown one (shown as a JSON tree) or a cut-off one. */
export function panelView(panel: Panel): PanelView | null {
  const view = VIEWS[panel.key];
  if (!view || !isObj(panel.data) || panel.data.truncated === true) return null;
  return view(panel.data);
}

/** Children of a JSON value for the tree view: [label, value] pairs, or null for a leaf. */
export function jsonChildren(value: unknown): [string, unknown][] | null {
  if (Array.isArray(value)) return value.map((v, i) => [String(i), v]);
  if (isObj(value)) return Object.entries(value);
  return null;
}

/** A leaf or a collapsed branch as one line: `"text"`, `12`, `{3 keys}`, `[4 items]`. */
export function jsonSummary(value: unknown): string {
  if (Array.isArray(value)) return `[${value.length} item${value.length === 1 ? "" : "s"}]`;
  if (isObj(value)) {
    const n = Object.keys(value).length;
    return `{${n} key${n === 1 ? "" : "s"}}`;
  }
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}
