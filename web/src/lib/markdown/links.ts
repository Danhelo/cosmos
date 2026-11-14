// Where a link in Markdown may go (docs/specs/15 §5.1 "Links") and which in-app links are citations.
// Allowed: absolute http(s) URLs without user info, in-app paths that start with one "/", and "#fragment"s.
// Everything else renders as the link's text alone.

export type LinkScope = "external" | "app";

export interface SafeHref {
  href: string;
  scope: LinkScope;
}

/** The longest destination a link may have. */
export const MAX_HREF = 2000;

export type CitationKind = "message" | "range" | "moment" | "branch" | "sample" | "run" | "study" | "claim";

/** An in-app link that renders as a chip: what it points at, its label and the title naming what it opens. */
export interface Citation {
  kind: CitationKind;
  /** The in-app path, as written (the `kind` query and the agent view parameter stay in it). */
  href: string;
  label: string;
  title: string;
  sample?: number;
  branch?: string | null;
  seq?: number;
  /** A range's last message. */
  to?: number;
  rev?: string;
  slug?: string;
  claim?: number;
}

function defaultOrigin(): string {
  return typeof window !== "undefined" && window.location ? window.location.origin : "";
}

/** Control characters, whitespace and bidirectional controls: a destination holding any is refused (the URL
 * parser would drop some of them, so "java\tscript:" would read as a scheme). */
function hasControlOrSpace(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f) || c === 0x2028 || c === 0x2029 || c === 0xa0) return true;
    if (c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return true;
  }
  return false;
}

/** Where `raw` may lead, or null when it may not: an in-app path (an absolute URL on `origin` becomes one) or
 * an external http(s) URL. */
export function safeHref(raw: string, origin: string = defaultOrigin()): SafeHref | null {
  if (!raw || raw.length > MAX_HREF || hasControlOrSpace(raw)) return null;
  const query = raw.search(/[?#]/);
  const beforeQuery = query === -1 ? raw : raw.slice(0, query);
  if (beforeQuery.includes("\\")) return null;
  if (raw.startsWith("#")) return { href: raw, scope: "app" };
  if (raw.startsWith("/")) {
    if (raw.startsWith("//")) return null;
    return { href: raw, scope: "app" };
  }
  const lower = raw.slice(0, 8).toLowerCase();
  if (!lower.startsWith("http://") && !lower.startsWith("https://")) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || !url.hostname) return null;
  if (origin && url.origin === origin) {
    // "https://<origin>//evil.example" is on this origin, but its path alone would be another host's address
    if (url.pathname.startsWith("//")) return null;
    return { href: `${url.pathname}${url.search}${url.hash}`, scope: "app" };
  }
  return { href: url.href, scope: "external" };
}

/** An external link's host, for its title. */
export function hostOf(href: string): string {
  try {
    return new URL(href).host;
  } catch {
    return "";
  }
}

const DIGITS = /^[1-9][0-9]{0,15}$/;
const KEY = /^[A-Za-z0-9._:-]{1,200}$/;

function whole(text: string | null): number | null {
  return text !== null && DIGITS.test(text) ? Number(text) : null;
}

/** A message's place in its transcript: a whole number from 0, as the server counts them. */
function place(text: string | null): number | null {
  return text === "0" ? 0 : whole(text);
}

/**
 * The citation an in-app path makes, or null: `/samples/<id>` with `#msg-<n>` (a message), `#msg-<a>-<b>` (a
 * range), `?rev=<r>` (a moment) or `?branch=<k>` (a branch), or alone (the sample); `/runs/<slug>`;
 * `/studies/<slug>`; and a claim, `/studies/<slug>?tab=claims#claim-<n>` or `?claim=<n>`.
 */
export function citation(path: string): Citation | null {
  if (!path.startsWith("/") || path.startsWith("//") || path.length > MAX_HREF) return null;
  let url: URL;
  try {
    url = new URL(path, "http://cite.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "http://cite.invalid") return null;
  const parts = url.pathname.split("/");
  const hash = url.hash.slice(1);
  const params = url.searchParams;
  if (parts.length === 3 && parts[1] === "samples") {
    const sample = whole(parts[2] ?? null);
    if (sample === null) return null;
    const rawBranch = params.get("branch");
    const branch = rawBranch !== null && KEY.test(rawBranch) ? rawBranch : null;
    const where = `${branch ? ` on ${branch}` : ""} of sample ${sample}`;
    if (hash.startsWith("msg-")) {
      const [a, b, ...rest] = hash.slice(4).split("-");
      const from = place(a ?? null);
      const to = b === undefined ? null : place(b);
      if (from === null || rest.length || (b !== undefined && (to === null || to < from))) return null;
      if (to === null) return { kind: "message", href: path, label: `#${from}`, title: `message #${from}${where}`, sample, branch, seq: from };
      return { kind: "range", href: path, label: `#${from}–${to}`, title: `messages #${from}–${to}${where}`, sample, branch, seq: from, to };
    }
    if (hash) return null;
    const rev = params.get("rev");
    if (rev !== null) {
      if (!/^[0-9]{1,9}$/.test(rev)) return null;
      return { kind: "moment", href: path, label: `r${rev}`, title: `r${rev}${where}`, sample, branch, rev };
    }
    if (branch) return { kind: "branch", href: path, label: branch, title: `${branch} of sample ${sample}`, sample, branch };
    if (rawBranch !== null) return null;
    return { kind: "sample", href: path, label: `sample ${sample}`, title: `sample ${sample}`, sample };
  }
  if (parts.length === 3 && (parts[1] === "runs" || parts[1] === "studies")) {
    const slug = decodeSafe(parts[2] ?? "");
    if (!slug || !KEY.test(slug)) return null;
    if (parts[1] === "runs") return hash ? null : { kind: "run", href: path, label: slug, title: `run ${slug}`, slug };
    const fromHash = hash.startsWith("claim-") ? whole(hash.slice(6)) : null;
    const fromQuery = whole(params.get("claim"));
    const claim = fromHash ?? fromQuery;
    if (claim !== null) return { kind: "claim", href: path, label: `claim ${claim}`, title: `claim ${claim} of study ${slug}`, slug, claim };
    if (hash || params.has("claim")) return null;
    return { kind: "study", href: path, label: slug, title: `study ${slug}`, slug };
  }
  return null;
}

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return "";
  }
}
