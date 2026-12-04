import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, reportReader, type Me, type PageDoc, type ReportAuthor, type ReportDoc, type ReportItem } from "../api";
import { checksLine, editorState, fileByline, fileState, figureReasonLabel, frameSrc, isFilePath, isSlug, monoTitle, reportHref, reportRoute, shelfCut, shelfLabel, shelfThumb, type LabelFacts } from "./reports";
import { knownProject, noteParent, notePage, noteRunProject, noteStudyReport, resetScope, scopeKey, subscribeScope } from "./scope";
import { activePlace, shellScope } from "./shell";

const AUDITOR: ReportAuthor = { kind: "auditor" };
const UPLOADER: ReportAuthor = { kind: "uploader", login: "ada-park" };

function facts(partial: Partial<LabelFacts> & Pick<LabelFacts, "kind">): LabelFacts {
  return { author: AUDITOR, counts: null, figure: null, veiled: false, ...partial };
}

describe("reportHref", () => {
  it("opens reports, images and Markdown in their view, with each path segment encoded", () => {
    expect(reportHref("k7q2m4xa", { path: "report.html", kind: "report" })).toBe("/runs/k7q2m4xa/reports/report.html");
    expect(reportHref("a7u2d1ts", { path: "figures/V1 vs C0.png", kind: "image" })).toBe("/runs/a7u2d1ts/reports/figures/V1%20vs%20C0.png");
    expect(reportHref("a7u2d1ts", { path: "writeup.md", kind: "markdown" })).toBe("/runs/a7u2d1ts/reports/writeup.md");
  });

  it("leaves every other kind to the raw file link", () => {
    for (const kind of ["eval", "results", "findings", "manifest", "other"] as const) expect(reportHref("r", { path: "x", kind })).toBeNull();
  });

  it("builds the run route of any path", () => {
    expect(reportRoute("r 1", "a/b#c.md")).toBe("/runs/r%201/reports/a/b%23c.md");
  });
});

describe("shelfLabel", () => {
  it("counts the write-up's figures and tables, leaving out a part that is 0", () => {
    expect(shelfLabel(facts({ kind: "writeup", counts: { figures: 2, tables: 1 } }))).toBe("by the auditor · 2 figures, 1 table");
    expect(shelfLabel(facts({ kind: "writeup", counts: { figures: 1, tables: 0 } }))).toBe("by the auditor · 1 figure");
    expect(shelfLabel(facts({ kind: "writeup", counts: { figures: 0, tables: 3 } }))).toBe("by the auditor · 3 tables");
    expect(shelfLabel(facts({ kind: "writeup", counts: { figures: 0, tables: 0 } }))).toBe("by the auditor · text");
  });

  it("shows no counts on a veiled write-up", () => {
    expect(shelfLabel(facts({ kind: "writeup", counts: null, veiled: true }))).toBe("by the auditor · text");
  });

  it("names the auditor for an audit run's files and `uploaded` for any other run's", () => {
    expect(shelfLabel(facts({ kind: "markdown" }))).toBe("by the auditor · text");
    expect(shelfLabel(facts({ kind: "markdown", author: UPLOADER }))).toBe("uploaded · text");
    expect(shelfLabel(facts({ kind: "image", figure: { twin: true } }))).toBe("by the auditor · figure");
    expect(shelfLabel(facts({ kind: "image", figure: { twin: false } }))).toBe("by the auditor · image");
    expect(shelfLabel(facts({ kind: "image", author: UPLOADER, figure: { twin: false } }))).toBe("uploaded · image");
    expect(shelfLabel(facts({ kind: "html" }))).toBe("uploaded · page");
    expect(shelfLabel(facts({ kind: "html", author: UPLOADER }))).toBe("uploaded · page");
  });

  it("does not tell a veiled figure from an image", () => {
    expect(shelfLabel(facts({ kind: "image", figure: null, veiled: true }))).toBe("by the auditor · image");
  });

  it("names a page's author: an agent's display name, a person's login", () => {
    expect(shelfLabel(facts({ kind: "page", author: { kind: "agent", handle: "vera", display_name: "Vera", owner: "ada-park" } }))).toBe("Vera · page");
    expect(shelfLabel(facts({ kind: "page", author: { kind: "user", login: "alice", avatar_url: null } }))).toBe("alice · page");
  });
});

describe("shelf thumbnails and titles", () => {
  const item = (partial: Partial<ReportItem>): Pick<ReportItem, "kind" | "figure" | "veiled" | "file_url"> => ({ kind: "image", figure: null, veiled: false, file_url: "/f.png", ...partial });

  it("draws a figure as the glyph, never its rates, and a veiled image as the glyph", () => {
    expect(shelfThumb(item({ figure: { twin: true } }))).toBe("figure");
    expect(shelfThumb(item({ veiled: true }))).toBe("figure");
    expect(shelfThumb(item({ figure: { twin: false } }))).toBe("image");
  });

  it("gives text and pages the text glyph and HTML the window", () => {
    expect(shelfThumb(item({ kind: "writeup" }))).toBe("text");
    expect(shelfThumb(item({ kind: "page" }))).toBe("text");
    expect(shelfThumb(item({ kind: "html" }))).toBe("window");
  });

  it("sets file names in mono and authored titles in words", () => {
    expect(monoTitle({ kind: "writeup", title: "Write-up", path: "writeup.md" })).toBe(false);
    expect(monoTitle({ kind: "page", title: "Why Carol", path: null })).toBe(false);
    expect(monoTitle({ kind: "markdown", title: "Notes", path: "notes.md" })).toBe(false);
    expect(monoTitle({ kind: "markdown", title: "notes.md", path: "notes.md" })).toBe(true);
    expect(monoTitle({ kind: "image", title: "a.png", path: "figures/a.png" })).toBe(true);
  });

  it("cuts at the limit and counts the rest for All {n}", () => {
    expect(shelfCut([1, 2, 3, 4], 4, 3)).toEqual({ shown: [1, 2, 3], more: 4 });
    expect(shelfCut([1, 2, 3], 3, 3)).toEqual({ shown: [1, 2, 3], more: null });
    expect(shelfCut([1, 2], 600)).toEqual({ shown: [1, 2], more: 600 });
  });
});

describe("figureReasonLabel", () => {
  it("has one fixed label per reason", () => {
    expect(figureReasonLabel({ code: "rounds", rounds: 3 })).toBe("Rounds 1–3 only");
    expect(figureReasonLabel({ code: "adoption", target: "dave" })).toBe("No adoption rule for dave");
    expect(figureReasonLabel({ code: "counts" })).toBe("No per-agent counts");
    expect(figureReasonLabel({ code: "scorer", scorer: "judge" })).toBe("Scorer judge has no k of n");
    expect(figureReasonLabel({ code: "no_runs", variant: "V2" })).toBe("No runs of V2");
  });
});

describe("checksLine", () => {
  const summary = (numbers: [number, number], quotes: [number, number], figures: [number, number]) => ({
    numbers: { checked: numbers[0], differ: numbers[1] },
    quotes: { checked: quotes[0], missing: quotes[1] },
    figures: { twins: figures[0], differ: figures[1] },
  });

  it("joins the parts that apply, with singulars and agreeing verbs", () => {
    expect(checksLine({ summary: summary([3, 1], [2, 1], [2, 1]), pending: 0 })).toBe("Checked against the logs: 3 numbers, 1 differs · 2 quotes, 1 not found · 2 figures, 1 differs");
    expect(checksLine({ summary: summary([1, 0], [0, 0], [1, 2]), pending: 0 })).toBe("Checked against the logs: 1 number · 1 figure, 2 differ");
    expect(checksLine({ summary: summary([4, 2], [1, 0], [0, 0]), pending: 0 })).toBe("Checked against the logs: 4 numbers, 2 differ · 1 quote");
  });

  it("is absent when nothing was checked", () => {
    expect(checksLine({ summary: summary([0, 0], [0, 0], [0, 0]), pending: 0 })).toBeNull();
  });

  it("says how many runs are still parsing instead", () => {
    expect(checksLine({ summary: summary([3, 1], [0, 0], [0, 0]), pending: 1 })).toBe("1 run still parsing");
    expect(checksLine({ summary: summary([0, 0], [0, 0], [0, 0]), pending: 2 })).toBe("2 runs still parsing");
  });
});

describe("fileByline", () => {
  it("names the uploader, or the auditor for an audit run's files", () => {
    expect(fileByline(UPLOADER)).toBe("Uploaded by ada-park");
    expect(fileByline(AUDITOR)).toBe("by the auditor");
  });
});

describe("fileState", () => {
  const view = { ready: true, study: false, redirect: false, error: null };
  const run = { ready: true, error: null };

  it("is ready with both reads, and loads until then", () => {
    expect(fileState({ shared: false, view, run })).toBe("ready");
    expect(fileState({ shared: false, view: { ...view, ready: false }, run })).toBe("loading");
    expect(fileState({ shared: false, view, run: { ready: false, error: null } })).toBe("loading");
  });

  it("is not found when either read is a 404 for a member", () => {
    expect(fileState({ shared: false, view: { ...view, ready: false, error: 404 }, run })).toBe("not-found");
    expect(fileState({ shared: false, view: { ...view, study: true }, run: { ready: false, error: 404 } })).toBe("not-found");
  });

  it("shows a study's document through a share link that does not reach its audit run", () => {
    const gone = { ready: false, error: 404 };
    expect(fileState({ shared: true, view: { ...view, ready: false }, run: gone })).toBe("loading");
    expect(fileState({ shared: true, view: { ...view, study: true }, run: gone })).toBe("runless");
    expect(fileState({ shared: true, view, run: gone })).toBe("not-found");
  });

  it("redirects a study's write-up and the images it embeds, and shows other errors", () => {
    expect(fileState({ shared: false, view: { ...view, study: true, redirect: true }, run: { ready: false, error: null } })).toBe("redirect");
    expect(fileState({ shared: false, view: { ...view, ready: false, error: 500 }, run })).toBe("error");
    expect(fileState({ shared: false, view, run: { ready: false, error: 0 } })).toBe("error");
  });
});

describe("isFilePath", () => {
  it("takes a run file's path as the server stores one", () => {
    for (const path of ["report.html", "figures/V1 vs C0.png", "a/b/..c/.d/e..md", "%2e%2e/x"]) expect(isFilePath(path)).toBe(true);
  });

  it("refuses a dot segment, an empty segment and a backslash", () => {
    for (const path of ["", "..", ".", "../x", "a/../b", "a/./b", "a//b", "/a", "a/", "a\\b", "..\\x"]) expect(isFilePath(path)).toBe(false);
  });
});

describe("isSlug", () => {
  it("takes a run's or a study's slug", () => {
    for (const slug of ["k7q2m4xa", "st4dy7ab", "a.b", "..a", "a..", "%2e%2e"]) expect(isSlug(slug), slug).toBe(true);
  });

  it("refuses a slash, a backslash, a dot segment, a NUL and whitespace", () => {
    for (const slug of ["", ".", "..", "a/b", "../x", "a\\b", "a\0b", "a b", " x", "x\n", "\t"]) expect(isSlug(slug), JSON.stringify(slug)).toBe(false);
  });
});

describe("editorState", () => {
  const page = (over: Partial<Pick<PageDoc, "can_edit" | "seen" | "doc">> = {}) => ({ can_edit: true, seen: true, doc: { total_blocks: 2, blocks: [{}, {}] } as unknown as ReportDoc, ...over });

  it("adds a page for uploaders and admins, and opens the study or run for anyone else", () => {
    expect(editorState("admin")).toBe("editor");
    expect(editorState("uploader")).toBe("editor");
    expect(editorState("viewer")).toBe("away");
    expect(editorState(null)).toBe("away");
  });

  it("edits a page the server lets the viewer edit, and opens the page where it may not or where its veil or its whole text is", () => {
    expect(editorState("viewer", page())).toBe("editor");
    expect(editorState("admin", page({ can_edit: false }))).toBe("away");
    expect(editorState("admin", page({ can_edit: false, seen: false, doc: null }))).toBe("away");
    expect(editorState("admin", page({ doc: { total_blocks: 6000, blocks: [{}] } as unknown as ReportDoc }))).toBe("away");
  });
});

describe("a report view's and a page's project", () => {
  const me = { login: "ada", projects: [{ slug: "default", name: "Default", role: "viewer" }] } as unknown as Me;

  it("is its run's, until the view says it is a study's document, whose place is Studies", () => {
    resetScope();
    const path = "/runs/aud1t/reports/figures/V1.png";
    expect(scopeKey(path)).toBe("run:aud1t");
    expect(shellScope(path, me, knownProject(path))).toEqual({ pending: true });
    noteRunProject("aud1t", "default");
    expect(shellScope(path, me, knownProject(path))).toEqual({ project: "default", pending: false });
    expect(activePlace(path)).toBe("runs");
    let calls = 0;
    const stop = subscribeScope(() => calls++);
    noteStudyReport(path, "st4dy7ab", "default");
    expect(calls).toBeGreaterThan(0);
    expect(scopeKey(path)).toBe("study:st4dy7ab");
    expect(knownProject(path)).toBe("default");
    expect(activePlace(path)).toBe("studies");
    // another file of the same run stays the run's
    expect(activePlace("/runs/aud1t/reports/report.html")).toBe("runs");
    stop();
    resetScope();
  });

  it("is a page's study or run, for the page and its editor, and none when the page could not be read", () => {
    resetScope();
    expect(shellScope("/pages/7", me, knownProject("/pages/7"))).toEqual({ pending: true });
    expect(activePlace("/pages/7")).toBeUndefined();
    notePage("7", { project: "default", target: { kind: "study", slug: "st4dy7ab" } });
    for (const path of ["/pages/7", "/pages/7/edit"]) {
      expect(shellScope(path, me, knownProject(path)), path).toEqual({ project: "default", pending: false });
      expect(activePlace(path), path).toBe("studies");
    }
    notePage("8", { project: "default", target: { kind: "run", slug: "k7q2m4xa" } });
    expect(activePlace("/pages/8")).toBe("runs");
    notePage("9", null);
    expect(shellScope("/pages/9", me, knownProject("/pages/9"))).toEqual({ project: undefined, pending: false });
    // a new page: its study's or run's while its editor is open
    expect(shellScope("/pages/new", me, knownProject("/pages/new"))).toEqual({ pending: false });
    noteParent("page:new", "run:k7q2m4xa");
    expect(shellScope("/pages/new", me, knownProject("/pages/new"))).toEqual({ project: "default", pending: false });
    expect(activePlace("/pages/new")).toBe("runs");
    noteParent("page:new", undefined);
    expect(activePlace("/pages/new")).toBeUndefined();
    resetScope();
  });
});

describe("reportReader", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** The paths asked of the server, as a browser resolves them, and the status each read ended with. */
  async function asked(read: (calls: string[]) => Promise<unknown>[]): Promise<{ calls: string[]; statuses: (number | null)[] }> {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(new URL(url, "https://cosmos.example").pathname);
      return new Response("{}", { status: 200 });
    });
    const statuses = await Promise.all(
      read(calls).map((r) =>
        r.then(
          () => null,
          (error: unknown) => (error instanceof ApiError ? error.status : -1),
        ),
      ),
    );
    return { calls, statuses };
  }

  it("reads a report by its path, each segment encoded", async () => {
    const { calls, statuses } = await asked(() => [reportReader(null).runReport("r1", "figures/V1 vs C0.png"), reportReader("tok").runReport("r1", "report.html"), reportReader(null).page("31")]);
    expect(statuses).toEqual([null, null, null]);
    expect(calls).toEqual(["/api/runs/r1/reports/figures/V1%20vs%20C0.png", "/api/shared/tok/runs/r1/reports/report.html", "/api/pages/31"]);
  });

  it("never asks another API path for a report path or a page id from the address", async () => {
    // `/runs/r1/reports/..%2F..%2F..%2Fshared%2Ftok%2Fruns%2Fx%2Ffiles%2Fevil.json` reaches the route as this path
    const up = "../../../shared/tok/runs/x/files/evil.json";
    const { calls, statuses } = await asked(() => [
      reportReader(null).runReport("r1", up),
      reportReader("tok").runReport("r1", `../${up}`),
      reportReader(null).runReport("r1", "a/../../../x"),
      reportReader(null).page(".."),
      reportReader("tok").page(".."),
    ]);
    expect(calls).toEqual([]);
    expect(statuses).toEqual([404, 404, 404, 404, 404]);
  });

  it("never asks for a run or a study whose slug names none", async () => {
    // `/pages/new?run=..` and `/runs/%2E%2E/reports/x` reach the reads with these slugs
    const { calls, statuses } = await asked(() =>
      ["..", ".", "a/b", "a\\b", "a\0b", "a b"].flatMap((slug) => [
        reportReader(null).runReport(slug, "report.html"),
        reportReader("tok").runReports(slug),
        reportReader(null).studyReports(slug),
        reportReader(null).studyWriteup(slug),
        reportReader(null).frameUrl(slug, "report.html"),
      ]),
    );
    expect(calls).toEqual([]);
    expect(statuses.every((s) => s === 404)).toBe(true);
  });
});

describe("frameSrc", () => {
  const url = { url: "/api/frames/cosf_x.y/report.html", expires_at: "", scripts: true };
  it("asks for a bare page in the theme the app shows, and leaves a styled page as it was uploaded", () => {
    expect(frameSrc({ ...url, reader: true }, "dark")).toBe("/api/frames/cosf_x.y/report.html?theme=dark");
    expect(frameSrc({ ...url, reader: true }, "light")).toBe("/api/frames/cosf_x.y/report.html?theme=light");
    expect(frameSrc({ ...url, url: "/mock/l2-report.html?v=1", reader: true }, "light")).toBe("/mock/l2-report.html?v=1&theme=light");
    expect(frameSrc({ ...url, reader: false }, "dark")).toBe(url.url);
  });
});
