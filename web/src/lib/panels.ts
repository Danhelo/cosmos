import type { Panel } from "../api";
import { formatMetric } from "./adapters";

/** A panel cell as text; numbers through `formatMetric` by column name. */
export type Cell = string;

export interface PanelTable {
  caption: string;
  columns: { key: string; label: string; numeric: boolean }[];
  rows: { key: string; cells: Cell[]; highlight?: boolean }[];
  /** Labels of the columns left out because every row reads no, zero or nothing there. */
  quiet: string[];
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

/** Cells that say nothing happened: a column of only these is left out of a swarm table. */
const NOTHING = new Set(["–", "no", "0", "$0.0000", "0.00 s"]);

interface TableOptions {
  highlight?: (row: Obj) => boolean;
  /** Leave out columns (but the first) where every row reads no, zero or nothing; their labels go to `quiet`. */
  dropQuiet?: boolean;
}

function table(caption: string, rows: Obj[], columns: [key: string, label: string][], options: TableOptions = {}): PanelTable | null {
  if (!rows.length) return null;
  const numeric = (key: string) => rows.some((r) => typeof r[key] === "number");
  const cells = rows.map((row) => columns.map(([key]) => cellText(row[key], key)));
  const keep = columns.map((_, c) => !options.dropQuiet || c === 0 || cells.some((row) => !NOTHING.has(row[c]!)));
  return {
    caption,
    columns: columns.filter((_, c) => keep[c]).map(([key, label]) => ({ key, label, numeric: numeric(key) })),
    rows: rows.map((row, i) => ({
      key: String(row.name ?? row.member ?? row.id ?? i) + (row.channel ? `:${String(row.channel)}` : ""),
      cells: cells[i]!.filter((_, c) => keep[c]),
      highlight: options.highlight?.(row),
    })),
    quiet: columns.filter((_, c) => !keep[c]).map(([, label]) => label),
  };
}

function facts(data: Obj, keys: [key: string, label: string][]): [string, string][] {
  return keys.filter(([key]) => data[key] !== undefined && data[key] !== null).map(([key, label]) => [label, cellText(data[key], key)]);
}

/** Columns a table shows only when some row has them (older records lack a few). */
function present(rows: Obj[], columns: [key: string, label: string][]): [key: string, label: string][] {
  return columns.filter(([key], i) => i === 0 || rows.some((row) => row[key] !== undefined));
}

/** inspect_swarm's ledger: why the swarm stopped, its totals and caps, and each member's share. */
function ledger(data: Obj): PanelView {
  const caps = isObj(data.caps)
    ? Object.entries(data.caps)
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]): [string, string] => [`${k} cap`, cellText(v, k)])
    : [];
  const rows = list(data.members);
  const members = table(
    "Members",
    rows,
    present(rows, [
      ["name", "member"],
      ["status", "status"],
      ["calls", "calls"],
      ["tokens", "tokens"],
      ["cost", "cost"],
      ["bridged", "bridged"],
    ]),
    { highlight: (row) => row.name === (data.answer ?? data.ended_by), dropQuiet: true },
  );
  return {
    facts: [
      ...facts(data, [
        ["stop_reason", "stop reason"],
        ["ended_by", "ended by"],
        ["answer", "answer"],
        ["interrupted", "interrupted"],
        ["total_complete", "usage complete"],
        ["tokens", "tokens"],
        ["cost", "cost"],
      ]),
      ...caps,
    ],
    tables: members ? [members] : [],
  };
}

/** inspect_swarm's metrics: the totals, each member's time and spend, and its traffic per channel. */
function swarmMetrics(data: Obj): PanelView {
  const totals = isObj(data.totals) ? Object.entries(data.totals).map(([k, v]): [string, string] => [k.replace(/_/g, " "), cellText(v, k)]) : [];
  const flags = facts(data, [
    ["never_acted", "never acted"],
    ["tools_unwired", "tools unwired"],
  ]);
  const members = list(data.members);
  const comm = list(data.comm);
  // one channel (the usual case): name it once in the caption instead of on every row
  const channels = new Set(comm.map((row) => row.channel));
  const only = channels.size === 1 ? [...channels][0] : undefined;
  const tables = [
    table(
      "Per member",
      members,
      present(members, [
        ["name", "member"],
        ["tokens", "tokens"],
        ["cost", "cost"],
        ["running_time", "running"],
        ["waits", "waits"],
        ["idle_time", "idle"],
      ]),
      { dropQuiet: true },
    ),
    table(
      typeof only === "string" ? `Communication · ${only}` : "Communication",
      comm,
      present(comm, [
        ["member", "member"],
        ...(only === undefined ? ([["channel", "channel"]] as [string, string][]) : []),
        ["records", "writes"],
        ["record_bytes", "bytes"],
        ["reads", "reads"],
        ["listings", "listings"],
        ["rejections", "rejected"],
      ]),
      { dropQuiet: true },
    ),
  ].filter((t): t is PanelTable => t !== null);
  return { facts: [...totals, ...flags], tables };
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
    { highlight: (row) => row.name === data.output_agent },
  );
  const channels = table("Channels", list(data.channels), [
    ["id", "channel"],
    ["readers", "readers"],
    ["writers", "writers"],
    ["private", "private"],
  ]);
  return { facts: facts(data, [["output_agent", "output agent"]]), tables: [agents, channels].filter((t): t is PanelTable => t !== null) };
}

/** L2's variant: its rationale, inner condition and scenario hash, each change as one line, the opening as text. */
function variant(data: Obj): PanelView {
  const changes = table("Changes", list(data.mutations), [["line", "change"]]);
  const opening = table("Opening", list(data.opening), [
    ["channel", "channel"],
    ["text", "message"],
  ]);
  return {
    facts: facts(data, [
      ["variant_id", "variant"],
      ["base", "base"],
      ["condition", "inner condition"],
      ["rationale", "rationale"],
      ["scenario_sha256", "scenario sha256"],
    ]),
    tables: [changes, opening].filter((t): t is PanelTable => t !== null),
  };
}

const VIEWS: Record<string, (data: Obj) => PanelView> = { "swarm.ledger": ledger, "swarm.metrics": swarmMetrics, "orbit.roster": roster, "l2.variant": variant };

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
