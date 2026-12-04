// The feedback button's page context (docs/specs/07-feedback.md): where the reporter is, the app and server
// versions, the browser, and the last few client errors from a small in-memory ring buffer. Everything is
// shown before it is sent and every part can be removed. Pure, except the shared ring buffer, the page
// facts the current page sets, and `installErrorCapture`, which listens on `window`.
import type { ClientError, FeedbackContext, FeedbackKind, FeedbackStatus } from "../api";

/** Client errors a report carries (the server keeps no more). */
export const MAX_ERRORS = 5;
/** Error messages and stack frames are cut to this many characters. */
export const ERROR_TEXT = 300;
export const MAX_BODY = 5000;
/** Largest screenshot the server takes, in bytes of PNG. */
export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

export const KINDS: { kind: FeedbackKind; label: string; placeholder: string }[] = [
  { kind: "bug", label: "Bug", placeholder: "What went wrong? What did you expect to happen?" },
  { kind: "idea", label: "Idea", placeholder: "What would make cosmos better for your work?" },
  { kind: "question", label: "Question", placeholder: "What would you like to know?" },
];

export const STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: "New",
  triaged: "Triaged",
  planned: "Planned",
  done: "Done",
  wontfix: "Won't fix",
};

export const STATUS_HINT: Record<FeedbackStatus, string> = {
  new: "Not looked at yet",
  triaged: "Read and understood",
  planned: "On the list to do",
  done: "Fixed or done",
  wontfix: "Not something cosmos will do",
};

/** How each status looks: a badge class per status. */
export const STATUS_TONE: Record<FeedbackStatus, string> = {
  new: "fb-status-new",
  triaged: "fb-status-triaged",
  planned: "fb-status-planned",
  done: "fb-status-done",
  wontfix: "fb-status-wontfix",
};

/**
 * A report's headline, its first non-empty line cut to 80 characters (as the GitHub issue title), and the
 * rest of its text: the lines after the headline, or all of it when the headline had to be cut.
 */
export function splitHeadline(body: string, limit = 80): { title: string; rest: string } {
  const lines = body.split("\n");
  const at = lines.findIndex((line) => line.trim());
  if (at < 0) return { title: "", rest: "" };
  const first = lines[at]!.trim();
  if (first.length > limit) return { title: cut(first, limit), rest: body.trim() };
  return { title: first, rest: lines.slice(at + 1).join("\n").trim() };
}

export function headline(body: string, limit = 80): string {
  return splitHeadline(body, limit).title;
}

/**
 * A path on this site: not `//host` or `/\host`, which browsers read as another site, and no backslash, space
 * or control character anywhere (browsers drop tabs and newlines, so `/<tab>/host` is `//host`). The server
 * keeps only such paths too; this guards reports stored before it did.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what this path must not hold
const APP_PATH = /^\/(?![/\\])[^\\\s\u0000-\u001f\u007f]*$/;

/** A message permalink: one message (`#msg-12`) or a range of them (`#msg-12-18`). No other hash is kept. */
const MESSAGE_HASH = /^#msg-(\d{1,9})(?:-(\d{1,9}))?$/;

/** The page a report was sent from, as an in-app link (`undefined` when it is not one of cosmos' paths). */
export function pageLink(context: FeedbackContext): string | undefined {
  const path = context.path;
  if (!path || !APP_PATH.test(path)) return undefined;
  const query = context.query?.startsWith("?") ? context.query : "";
  const hash = context.hash && MESSAGE_HASH.test(context.hash) ? context.hash : "";
  return `${path}${query}${hash}`;
}

/** `text` cut to `limit` characters (the last one an ellipsis when cut). */
export function cut(text: string, limit = ERROR_TEXT): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/**
 * The first frame of a stack trace, without the message lines above it: `render (https://…/app.js:1:2)` from
 * V8's `    at render (…)`, or `render@https://…/app.js:1:2` from Firefox and Safari.
 */
export function firstFrame(stack: string | undefined | null): string | undefined {
  if (!stack) return undefined;
  for (const raw of stack.split("\n")) {
    const line = raw.trim();
    const v8 = /^at\s+(.+)$/.exec(line);
    if (v8) return cut(v8[1]!);
    if (/^[^\s@]*@.+:\d+(:\d+)?$/.test(line)) return cut(line);
  }
  return undefined;
}

/** The newest MAX_ERRORS client errors, oldest first; texts are cut as they are kept. */
export class ErrorRing {
  private items: ClientError[] = [];

  constructor(readonly size = MAX_ERRORS) {}

  push(entry: ClientError, at: Date = new Date()): void {
    const kept: ClientError = { ...entry, at: entry.at ?? at.toISOString() };
    if (kept.message !== undefined) kept.message = cut(kept.message);
    if (kept.frame !== undefined) kept.frame = cut(kept.frame);
    if (kept.path !== undefined) kept.path = cut(kept.path, 500);
    this.items = [...this.items, kept].slice(-this.size);
  }

  list(): ClientError[] {
    return this.items.map((item) => ({ ...item }));
  }

  clear(): void {
    this.items = [];
  }
}

/** The page's ring buffer: window errors, unhandled rejections and failed API calls. */
export const clientErrors = new ErrorRing();

function describe(reason: unknown): { message: string; frame?: string } {
  if (reason instanceof Error) return { message: `${reason.name}: ${reason.message}`, frame: firstFrame(reason.stack) };
  if (typeof reason === "string") return { message: reason };
  try {
    return { message: JSON.stringify(reason) ?? String(reason) };
  } catch {
    return { message: String(reason) };
  }
}

/** Keep a JavaScript error (`window.onerror`) or an unhandled promise rejection. */
export function recordError(kind: "error" | "rejection", reason: unknown, ring: ErrorRing = clientErrors): void {
  ring.push({ kind, ...describe(reason) });
}

/** A share link's read without its token (`/api/shared/…/samples/12`): a report must not carry it. */
const SHARE_TOKEN = /^(\/api\/shared\/)[^/?#]+/;

/** Keep a failed API call: its method, path and status (null when it got no answer) and the error text. */
export function recordApiError(method: string, path: string, error: unknown, ring: ErrorRing = clientErrors): void {
  const status = (error as { status?: unknown } | null)?.status;
  ring.push({
    kind: "api",
    method,
    path: path.replace(SHARE_TOKEN, "$1…"),
    status: typeof status === "number" ? status : null,
    message: error instanceof Error ? error.message : String(error),
  });
}

/** Listen for window errors and unhandled rejections (once, at start-up); returns the unsubscribe. */
export function installErrorCapture(target: Window = window, ring: ErrorRing = clientErrors): () => void {
  const onError = (event: ErrorEvent) => {
    // A failed <img> or <script> load has neither an error nor a message: nothing to report.
    if (!event.error && !event.message) return;
    recordError("error", event.error ?? event.message, ring);
  };
  const onRejection = (event: PromiseRejectionEvent) => recordError("rejection", event.reason, ring);
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}

// --- where the reporter is ----------------------------------------------------------------------------

/** What the open page knows beyond its URL (a sample page knows its run and project). */
export interface PageFacts {
  run?: string;
  project?: string;
}

let pageFacts: { path: string; facts: PageFacts } | undefined;

/** Called by a page once it knows its facts; `clearPageFacts` when it goes. */
export function setPageFacts(path: string, facts: PageFacts): void {
  pageFacts = { path, facts };
}

export function clearPageFacts(path: string): void {
  if (pageFacts?.path === path) pageFacts = undefined;
}

/** The facts of `path`, if its page set them. */
export function factsFor(path: string): PageFacts {
  return pageFacts?.path === path ? pageFacts.facts : {};
}

export interface PageLocation {
  pathname: string;
  search: string;
  hash: string;
}

/**
 * The page part of the context: path, query and message anchor (no other hash), and the project, run,
 * sample, branch, message and tab when the page shows them. `project` is the current project, used on run
 * and sample pages (their URLs do not name it).
 */
export function pageContext(location: PageLocation, project?: string, facts: PageFacts = {}): FeedbackContext {
  const { pathname, search, hash } = location;
  const params = new URLSearchParams(search);
  const context: FeedbackContext = { path: pathname };
  if (search && search !== "?") context.query = cut(search, 2000);
  const anchor = MESSAGE_HASH.exec(hash);
  if (anchor) context.hash = hash;

  const inProject = /^\/p\/([^/]+)/.exec(pathname);
  const run = /^\/runs\/([^/]+)/.exec(pathname);
  const sample = /^\/samples\/(\d+)/.exec(pathname);
  if (inProject) context.project = decodeURIComponent(inProject[1]!);
  else if ((run || sample) && (facts.project ?? project)) context.project = facts.project ?? project;
  if (run) context.run = decodeURIComponent(run[1]!);
  else if (sample && facts.run) context.run = facts.run;
  if (sample) {
    context.sample = Number(sample[1]);
    const branch = params.get("branch");
    if (branch) context.branch = branch;
    context.tab = params.get("tab") ?? "transcript";
    if (anchor) {
      const ends = [Number(anchor[1]), Number(anchor[2] ?? anchor[1])];
      context.message = Math.min(...ends);
      if (ends[0] !== ends[1]) context.message_to = Math.max(...ends);
    }
  }
  return context;
}

export interface Environment {
  appVersion?: string;
  serverVersion?: string;
  userAgent?: string;
  viewport?: { width: number; height: number };
  pixelRatio?: number;
  theme?: string;
  errors?: ClientError[];
}

/** The whole context of a report: the page and the environment it runs in. */
export function collectContext(page: FeedbackContext, env: Environment): FeedbackContext {
  const context: FeedbackContext = { ...page };
  if (env.appVersion) context.app_version = env.appVersion;
  if (env.serverVersion) context.server_version = env.serverVersion;
  if (env.userAgent) context.user_agent = cut(env.userAgent, 500);
  if (env.viewport) context.viewport = env.viewport;
  if (env.pixelRatio) context.pixel_ratio = Math.round(env.pixelRatio * 100) / 100;
  if (env.theme) context.theme = env.theme;
  if (env.errors?.length) context.errors = env.errors.slice(-MAX_ERRORS);
  return context;
}

// --- the preview ------------------------------------------------------------------------------------

/** A removable part of the context, as the dialog lists it. Errors are one part each (`error:<index>`). */
export interface ContextPart {
  key: string;
  label: string;
  value: string;
  /** The whole value when `value` is shortened for the list. */
  title?: string;
}

const GROUPS: Record<string, (keyof FeedbackContext)[]> = {
  page: ["path", "query", "hash"],
  where: ["project", "run", "sample", "branch", "message", "tab"],
  versions: ["app_version", "server_version"],
  browser: ["user_agent"],
  screen: ["viewport", "pixel_ratio", "theme"],
};

/** One line for an error of the ring buffer. */
export function errorLine(error: ClientError): string {
  if (error.kind === "api") {
    const status = error.status ? String(error.status) : "no answer";
    return `${error.method ?? ""} ${error.path ?? ""} → ${status}`.trim();
  }
  return error.message ?? error.kind;
}

/** What the dialog shows will be sent, part by part, in order. */
export function contextParts(context: FeedbackContext): ContextPart[] {
  const parts: ContextPart[] = [];
  if (context.path) {
    const page = `${context.path}${context.query ?? ""}${context.hash ?? ""}`;
    parts.push({ key: "page", label: "Page", value: page });
  }
  const where = [
    context.project && `project ${context.project}`,
    context.run && `run ${context.run}`,
    context.sample !== undefined && `sample ${context.sample}`,
    context.branch,
    context.message !== undefined &&
      (context.message_to !== undefined ? `messages #${context.message}–${context.message_to}` : `message #${context.message}`),
    context.tab && `${context.tab} tab`,
  ].filter(Boolean) as string[];
  if (where.length) parts.push({ key: "where", label: "Looking at", value: where.join(" · ") });
  const versions = [context.app_version && `app ${context.app_version}`, context.server_version && `server ${context.server_version}`].filter(Boolean) as string[];
  if (versions.length) parts.push({ key: "versions", label: "Versions", value: versions.join(" · ") });
  if (context.user_agent) parts.push({ key: "browser", label: "Browser", value: context.user_agent });
  const screen = [
    context.viewport && `${context.viewport.width}×${context.viewport.height}${context.pixel_ratio ? ` @${context.pixel_ratio}x` : ""}`,
    context.theme && `${context.theme} theme`,
  ].filter(Boolean) as string[];
  if (screen.length) parts.push({ key: "screen", label: "Screen", value: screen.join(" · ") });
  (context.errors ?? []).forEach((error, index) => {
    const line = errorLine(error);
    const label = error.kind === "api" ? "Failed request" : error.kind === "rejection" ? "Unhandled error" : "Error";
    parts.push({ key: `error:${index}`, label, value: line, title: error.frame ? `${line}\n  at ${error.frame}` : line });
  });
  return parts;
}

/** The context without the parts whose keys are in `removed`. */
export function withoutParts(context: FeedbackContext, removed: ReadonlySet<string>): FeedbackContext {
  const kept: FeedbackContext = { ...context };
  for (const [group, keys] of Object.entries(GROUPS)) {
    if (!removed.has(group)) continue;
    for (const key of keys) delete kept[key];
  }
  if (context.errors) {
    const errors = context.errors.filter((_, index) => !removed.has(`error:${index}`));
    if (errors.length) kept.errors = errors;
    else delete kept.errors;
  }
  return kept;
}

/** Bytes of a base64 string's content. */
export function base64Bytes(base64: string): number {
  const data = base64.slice(base64.indexOf(",") + 1);
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}
