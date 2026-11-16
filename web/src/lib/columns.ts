// Resizable columns (the side panel, the reports rail, the share link's notes rail): the person's width per kind
// of column, kept in localStorage and applied as a custom property on :root (`--col-<kind>`). Each layout clamps
// that property in its own CSS, so the limits are written once there; the kit's ColumnHandle measures them.

export type ColumnKind = "panel" | "reports" | "notes";

export const COLUMNS: Record<ColumnKind, { cssVar: "--col-panel" | "--col-reports" | "--col-notes"; storageKey: string; label: string }> = {
  panel: { cssVar: "--col-panel", storageKey: "cosmos.column.panel", label: "Side panel width" },
  reports: { cssVar: "--col-reports", storageKey: "cosmos.column.reports", label: "Reports width" },
  notes: { cssVar: "--col-notes", storageKey: "cosmos.column.notes", label: "Notes and details width" },
};

const KINDS = Object.keys(COLUMNS) as ColumnKind[];

/** A key press's step, and with Shift. */
export const STEP = 16;
export const BIG_STEP = 64;

export interface ColumnLimits {
  min: number;
  max: number;
}

/** `w` within [min, max], in whole pixels; a max under the min gives the min. */
export function clampWidth(w: number, min: number, max: number): number {
  return Math.round(max < min ? min : Math.min(Math.max(w, min), max));
}

/** The width during a drag: the column is at the right, so the pointer moving left widens it. */
export function dragWidth(start: number, startX: number, x: number): number {
  return start + startX - x;
}

/** The width a key on the focused handle gives, `"reset"` for the default, or null for a key it does not take. */
export function keyWidth(width: number, key: string, shift: boolean, limits: ColumnLimits): number | "reset" | null {
  const step = shift ? BIG_STEP : STEP;
  if (key === "ArrowLeft") return clampWidth(width + step, limits.min, limits.max);
  if (key === "ArrowRight") return clampWidth(width - step, limits.min, limits.max);
  if (key === "Home") return clampWidth(limits.min, limits.min, limits.max);
  if (key === "End") return clampWidth(limits.max, limits.min, limits.max);
  if (key === "Enter") return "reset";
  return null;
}

/** A stored width: a whole number of pixels in [200, 4000], else null (the CSS clamps it to the column's room). */
export function parseWidth(text: string | null): number | null {
  if (text === null || !/^\d{1,4}$/.test(text)) return null;
  const n = Number(text);
  return n >= 200 && n <= 4000 ? n : null;
}

/** Every stored width that parses; a getter that throws (storage blocked) gives none. */
export function readColumnWidths(get: (key: string) => string | null): Partial<Record<ColumnKind, number>> {
  const out: Partial<Record<ColumnKind, number>> = {};
  try {
    for (const kind of KINDS) {
      const w = parseWidth(get(COLUMNS[kind].storageKey));
      if (w !== null) out[kind] = w;
    }
  } catch {
    return {};
  }
  return out;
}

export function loadColumnWidths(): Partial<Record<ColumnKind, number>> {
  return readColumnWidths((key) => window.localStorage.getItem(key));
}

/** Keeps a width for the kind (null forgets it, and the default returns). */
export function saveColumnWidth(kind: ColumnKind, width: number | null): void {
  try {
    if (width === null) window.localStorage.removeItem(COLUMNS[kind].storageKey);
    else window.localStorage.setItem(COLUMNS[kind].storageKey, String(Math.round(width)));
  } catch {
    // storage blocked: the width lasts for this page only
  }
}

/** Writes each kind's width as its custom property, and removes the property of a kind without one. */
export function applyColumnWidths(style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty">, widths: Partial<Record<ColumnKind, number>>): void {
  for (const kind of KINDS) {
    const w = widths[kind];
    if (w === undefined) style.removeProperty(COLUMNS[kind].cssVar);
    else style.setProperty(COLUMNS[kind].cssVar, `${w}px`);
  }
}
