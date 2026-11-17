import { describe, expect, it } from "vitest";
import { ApiError, type Comment, type FrameUrl, type PageDoc, type ReportDoc, type ReportShelf, type ReportView, type ThreadPage } from "../api";
import { checksLine } from "../lib/reports";
import { mockRequest } from "./server";
import { AUDIT_RUN, resetStudyMock, STUDY } from "./studies";

async function status(call: Promise<unknown>): Promise<number | null> {
  try {
    await call;
    return null;
  } catch (error) {
    return error instanceof ApiError ? error.status : -1;
  }
}

describe("mock reports (spec 16)", () => {
  it("shows the study's shelf by default", async () => {
    resetStudyMock();
    const shelf = await mockRequest<ReportShelf>("GET", `/api/studies/${STUDY}/reports`);
    expect(shelf.items.some((i) => i.veiled)).toBe(false);
    const view = await mockRequest<ReportView>("GET", `/api/runs/${AUDIT_RUN}/reports/report.html`);
    expect(view.study).toMatchObject({ seen: true, blind: "none" });
    expect(await status(mockRequest(`GET`, `/api/studies/${STUDY}/writeup`))).toBeNull();
  });

  it("veils the study's shelf, write-up, report views and pages while the viewer reviews the study blind", async () => {
    resetStudyMock({ blind: true });
    const shelf = await mockRequest<ReportShelf>("GET", `/api/studies/${STUDY}/reports`);
    expect(shelf.items.map((i) => [i.kind, i.label])).toEqual([
      ["writeup", "by the auditor · text"],
      ["image", "by the auditor · image"],
      ["image", "by the auditor · image"],
      ["html", "uploaded · page"],
      ["page", "Vera · page"],
    ]);
    for (const item of shelf.items) {
      expect(item.veiled).toBe(true);
      expect([item.counts, item.figure, item.image, item.threads]).toEqual([null, null, null, null]);
    }
    expect(shelf.items.filter((i) => i.kind !== "page").every((i) => i.file_url === null)).toBe(true);
    expect(await status(mockRequest(`GET`, `/api/studies/${STUDY}/writeup`))).toBe(409);
    expect(await status(mockRequest("GET", `/api/runs/${AUDIT_RUN}/frame?path=report.html`))).toBe(409);
    const view = await mockRequest<ReportView>("GET", `/api/runs/${AUDIT_RUN}/reports/report.html`);
    expect(view).toEqual({ kind: "html", study: { slug: STUDY, name: expect.any(String), seen: false, blind: "open", url: null }, veiled: true });
    const page = await mockRequest<PageDoc>("GET", "/api/pages/31");
    expect([page.seen, page.doc, page.can_edit]).toEqual([false, null, false]);

    await mockRequest("POST", `/api/studies/${STUDY}/reveal`);
    const seen = await mockRequest<ReportShelf>("GET", `/api/studies/${STUDY}/reports`);
    expect(seen.items.map((i) => i.title)).toEqual(["Write-up", "V1-vs-C0-probe.png", "rounds-1-3.png", "report.html", "Why Carol and not Dave"]);
    expect(seen.items.map((i) => i.label)).toEqual(["by the auditor · 2 figures, 1 table", "by the auditor · figure", "by the auditor · figure", "uploaded · page", "Vera · page"]);
    const doc = await mockRequest<ReportDoc>("GET", `/api/studies/${STUDY}/writeup`);
    expect(checksLine(doc)).toBe("Checked against the logs: 3 numbers, 1 differs · 2 quotes, 1 not found · 2 figures, 1 differs");
    expect(doc.blocks.filter((b) => b.part === "harness").map((b) => b.kind)).toEqual(["heading", "quote", "table", "paragraph", "rule"]);
    for (const block of doc.blocks) for (const span of block.spans) expect(Array.from(block.source).slice(span.start, span.end).join("")).not.toBe("");
    const frame = await mockRequest<FrameUrl>("GET", `/api/runs/${AUDIT_RUN}/frame?path=report.html`);
    expect(frame).toMatchObject({ url: "/mock/l2-report.html", scripts: true, reader: true });
    resetStudyMock();
  });

  it("redirects the write-up and its images to the study, and keeps other runs' files whole", async () => {
    resetStudyMock({ seen: true });
    const writeup = await mockRequest<ReportView>("GET", `/api/runs/${AUDIT_RUN}/reports/writeup.md`);
    expect(writeup.study?.url).toBe(`/studies/${STUDY}?tab=writeup`);
    const figure = await mockRequest<ReportView>("GET", `/api/runs/${AUDIT_RUN}/reports/figures/V1-vs-C0-probe.png`);
    expect(figure.study?.url).toMatch(new RegExp(`^/studies/${STUDY}\\?tab=writeup#b-figure-`));
    const run = await mockRequest<ReportShelf>("GET", "/api/runs/k7q2m4xa/reports");
    expect(run.items.map((i) => [i.kind, i.title, i.label, i.url])).toEqual([
      ["markdown", "Notes on release_pressure", "uploaded · text", "/runs/k7q2m4xa/reports/notes.md"],
      ["image", "grid.png", "uploaded · image", "/runs/k7q2m4xa/reports/screenshots/grid.png"],
      ["html", "report.html", "uploaded · page", "/runs/k7q2m4xa/reports/report.html"],
      ["page", "Rejected ops in release_pressure", "danhelo · page", "/pages/32"],
    ]);
    expect(await status(mockRequest("GET", "/api/runs/k7q2m4xa/reports/results.json"))).toBe(404);
    expect(await status(mockRequest("GET", "/api/runs/k7q2m4xa/reports?limit=0"))).toBe(422);
    resetStudyMock();
  });

  it("holds the write-up's block threads while the viewer reviews blind, then lists them on their blocks", async () => {
    resetStudyMock({ blind: true });
    const doc = `study:${STUDY}:writeup.md`;
    expect((await mockRequest<{ items: Comment[] }>("GET", `/api/comments?doc=${encodeURIComponent(doc)}`)).items).toEqual([]);
    const veiled = await mockRequest<ThreadPage>("GET", "/api/threads?project=ma-auto-evals&status=all&limit=100");
    expect(veiled.items.filter((t) => t.target_type === "block")).toEqual([]);
    expect((await mockRequest<ThreadPage>("GET", `/api/threads?study=${STUDY}&status=all`)).items).toEqual([]);

    await mockRequest("POST", `/api/studies/${STUDY}/reveal`);
    const { items } = await mockRequest<{ items: (Comment & { block: string | null })[] }>("GET", `/api/comments?doc=${encodeURIComponent(doc)}`);
    expect(new Set(items.map((c) => c.block?.split("-")[0]))).toEqual(new Set(["figure", "paragraph"]));
    const threads = (await mockRequest<ThreadPage>("GET", `/api/threads?study=${STUDY}&status=all`)).items.filter((t) => t.target_type === "block");
    expect(threads).toHaveLength(2);
    for (const t of threads) {
      expect(t.url).toMatch(new RegExp(`^.*/studies/${STUDY}\\?tab=writeup&panel=threads&thread=.+#b-(figure|paragraph)-`));
      expect(t.label).toMatch(/^Write-up · (figure|paragraph)$/);
    }
    resetStudyMock();
  });

  it("creates, edits and deletes a page; a deleted page answers 410 with its target", async () => {
    const made = await mockRequest<PageDoc>("POST", "/api/pages", { run: "k7q2m4xa", title: "Notes", body: "First line." });
    expect([made.version, made.target.kind, made.doc]).toEqual([1, "run", null]);
    const edited = await mockRequest<PageDoc>("PATCH", `/api/pages/${made.id}`, { body: "Second line." });
    expect([edited.version, edited.doc?.blocks.map((b) => b.source)]).toEqual([2, ["Second line."]]);
    expect(await status(mockRequest("POST", "/api/pages", { run: "k7q2m4xa", title: " ", body: "x" }))).toBe(422);
    await mockRequest("DELETE", `/api/pages/${made.id}`);
    try {
      await mockRequest("GET", `/api/pages/${made.id}`);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(410);
      expect((error as ApiError).body).toMatchObject({ target: { kind: "run", slug: "k7q2m4xa" } });
    }
  });
});
