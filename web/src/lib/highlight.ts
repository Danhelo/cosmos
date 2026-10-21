export interface Part {
  text: string;
  match: boolean;
}

function terms(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/["()]/g, " ")
    .split(/\s+/)
    .filter((t) => t && t !== "or" && t !== "and" && !t.startsWith("-"));
}

/** Split `text` into matching / non-matching parts for the words of a websearch-style query. */
export function highlightParts(text: string, query: string): Part[] {
  const words = terms(query);
  if (!words.length || !text) return [{ text, match: false }];
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  return text
    .split(re)
    .filter((t) => t !== "")
    .map((t) => ({ text: t, match: words.includes(t.toLowerCase()) }));
}

/** A window of `text` around the first query match. */
export function snippet(text: string, query: string, radius = 140): string {
  const words = terms(query);
  const lower = text.toLowerCase();
  const at = words.map((w) => lower.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + radius);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

const START = "\u0001";
const STOP = "\u0002";

/** Split a server headline (matches between \u0001 and \u0002, as ts_headline marks them) into parts. */
export function headlineParts(headline: string): Part[] {
  const parts: Part[] = [];
  let rest = headline;
  while (rest) {
    const open = rest.indexOf(START);
    if (open < 0) {
      parts.push({ text: rest, match: false });
      break;
    }
    if (open > 0) parts.push({ text: rest.slice(0, open), match: false });
    const close = rest.indexOf(STOP, open + 1);
    const end = close < 0 ? rest.length : close;
    const text = rest.slice(open + 1, end);
    if (text) parts.push({ text, match: true });
    rest = close < 0 ? "" : rest.slice(close + 1);
  }
  return parts.filter((p) => p.text !== "");
}
