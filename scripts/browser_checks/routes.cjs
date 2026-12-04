// Routing on the mock build, without a server: deep links to the main pages, client-side navigation between
// them, the browser's back and forward, ScrollMemory's place on a back, the palette, a share link's pages; and
// the error boundaries (web/src/components/ErrorBoundary.tsx): a lazy tab whose chunk is gone (a deploy replaced
// it) reloads once and then shows the "new version" notice, and a page that throws shows its notice while the
// sidebar keeps working; and the transcript's find box. Every step fails on a console error or an uncaught
// exception it does not expect.
//
//   cd web && npm run build:mock && cd .. && node scripts/browser_checks/routes.cjs [--dist DIR]
//
// Exits 1 on a problem. mock.cjs serves the build; theme.cjs gives the context (reduced motion, Auto theme).
"use strict";

const { mockDist, serve } = require("./mock.cjs");
const { checkContext } = require("./theme.cjs");

const SHARED = "/s/css_demo0001_0123456789abcdefghijklmnopqrstuv";

/** Deep links: each page loaded fresh, and what shows once it is in. */
const DEEP = [
  ["projects", "/", "ul.project-grid .project-card"],
  ["home", "/p/ma-auto-evals", "main .home-runs"],
  ["runs", "/p/ma-auto-evals/runs", "table.table tbody tr"],
  ["run", "/runs/k7q2m4xa", ".grid-table"],
  ["transcript", "/samples/101", "[id^=msg-]"],
  ["branches", "/samples/101?tab=branches", ".react-flow__node"],
  ["study", "/studies/st4dy7ab", ".claim-card"],
  ["project-settings", "/p/ma-auto-evals/settings", "main .section-nav"],
  ["account-settings", "/settings/tokens", "main h1"],
  ["admin", "/admin", "main h1"],
  ["guide", "/guide", ".guide-step"],
  ["not-found", "/no/such/page", "main h1"],
  ["shared-sample", SHARED, "[id^=msg-]"],
];

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dist = mockDist(argValue("--dist"));
  if (!dist) {
    console.error("routes.cjs: no mock build (cd web && npm run build:mock)");
    process.exit(1);
  }
  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  const problems = [];
  const errors = [];
  const watch = (page) => {
    page.on("console", (msg) => msg.type() === "error" && errors.push(`${page.url()}: ${msg.text()}`));
    page.on("pageerror", (err) => errors.push(`${page.url()}: ${err.message}`));
  };
  /** Runs one step; a console error fails it unless `expected` (a pattern) says it belongs to the step. */
  const step = async (label, fn, expected) => {
    const before = errors.length;
    const had = problems.length;
    try {
      await fn();
    } catch (err) {
      problems.push(`${label}: ${err.message.split("\n")[0]}`);
    }
    for (const e of errors.slice(before)) if (!expected?.test(e)) problems.push(`${label}: console error ${e}`);
    console.log(`${problems.length > had ? "FAIL" : "ok"} ${label}`);
  };

  try {
    const context = await checkContext(browser, { viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
    const page = await context.newPage();
    watch(page);

    for (const [label, path, selector] of DEEP) {
      await step(`deep link ${label}`, async () => {
        await page.goto(base + path);
        await page.waitForSelector(selector, { timeout: 15000 });
      });
    }

    await step("client-side navigation, back and forward", async () => {
      await page.goto(`${base}/p/ma-auto-evals/runs`);
      await page.waitForSelector("table.table tbody tr");
      await page.locator('table.table tbody tr a.row-link[href="/runs/k7q2m4xa"]').first().evaluate((a) => a.click());
      await page.waitForSelector(".grid-table, .grid-stacked");
      const run = new URL(page.url()).pathname;
      if (run !== "/runs/k7q2m4xa") throw new Error(`clicked a run, landed on ${run}`);
      await page.locator('a.sample-star[href^="/samples/101"]').first().evaluate((a) => a.click());
      await page.waitForSelector("[id^=msg-]");
      const sample = new URL(page.url()).pathname;
      await page.locator("#sample-panel-tab-branches").evaluate((b) => b.click());
      await page.waitForSelector(".react-flow__node");
      // the tab is in the query; back leaves it (one entry or two, as the tab bar records it), then the sample
      for (let i = 0; i < 3 && new URL(page.url()).pathname !== run; i++) {
        await page.goBack();
        await page.waitForTimeout(300);
      }
      await page.waitForSelector(".grid-table, .grid-stacked");
      if (new URL(page.url()).pathname !== run) throw new Error(`back landed on ${page.url()}, not ${run}`);
      await page.goForward();
      await page.waitForSelector("[id^=msg-]");
      if (new URL(page.url()).pathname !== sample) throw new Error(`forward landed on ${page.url()}, not ${sample}`);
    });

    await step("ScrollMemory keeps the place on back", async () => {
      await page.goto(`${base}/samples/216`);
      await page.waitForSelector("[id^=msg-]");
      await page.waitForTimeout(300);
      await page.mouse.wheel(0, 1500);
      await page.waitForTimeout(500);
      const before = await page.evaluate(() => window.scrollY);
      if (before < 500) throw new Error(`the transcript did not scroll (scrollY ${before})`);
      await page.evaluate(() => {
        window.history.pushState({ usr: null, key: "elsewhere", idx: window.history.state?.idx + 1 }, "", "/inbox");
        window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
      });
      await page.waitForSelector("main h1");
      await page.goBack();
      await page.waitForSelector("[id^=msg-]");
      await page.waitForFunction(() => !document.documentElement.hasAttribute("data-restoring"), null, { timeout: 5000 });
      const after = await page.evaluate(() => window.scrollY);
      if (Math.abs(after - before) > 150) throw new Error(`scrollY ${before} before, ${after} after back`);
    });

    await step("find in a transcript reaches a match off screen", async () => {
      await page.goto(`${base}/samples/216`);
      await page.waitForSelector("[id^=msg-]");
      await page.locator("[id^=msg-] .msg-seq").first().focus();
      await page.keyboard.press("Control+f");
      await page.waitForSelector(".transcript-find-input:focus", { timeout: 5000 });
      await page.keyboard.type("the");
      const count = await page.locator(".transcript-find-count").innerText();
      const total = Number(/of ([\d,]+)/.exec(count)?.[1]?.replace(/,/g, ""));
      if (!(total > 1)) throw new Error(`the count says "${count}"`);
      // back from the first match wraps to the last, far down a virtualised list
      await page.keyboard.press("Shift+Enter");
      await page.waitForFunction((n) => document.querySelector(".transcript-find-count")?.textContent === `${n} of ${n}`, total.toLocaleString("en-US"), { timeout: 5000 });
      await page.waitForTimeout(400);
      const box = await page.locator(".vrow-find").boundingBox();
      if (!box || box.y < 0 || box.y > 900) throw new Error(`the last match's row is not on screen (${JSON.stringify(box)})`);
      await page.keyboard.press("Escape");
      await page.waitForSelector(".transcript-find", { state: "detached", timeout: 5000 });
      const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      if (focused !== "Find in this transcript") throw new Error(`focus went to ${focused}, not the find button`);
    });

    await step("palette opens and goes somewhere", async () => {
      await page.goto(`${base}/p/ma-auto-evals`);
      await page.waitForSelector("main .home-runs");
      await page.keyboard.press("Control+k");
      await page.waitForSelector("[role=combobox]", { timeout: 5000 });
      await page.keyboard.type("Studies");
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/studies/, { timeout: 5000 });
    });

    await step("a lazy tab whose chunk is gone shows the new-version notice", async () => {
      const lazy = await context.newPage();
      watch(lazy);
      await lazy.route(/\/assets\/BranchesTab-[^/]+\.js$/, (route) => route.fulfill({ status: 404, body: "" }));
      let loads = 0;
      lazy.on("load", () => loads++);
      await lazy.goto(`${base}/samples/101?tab=branches`);
      await lazy.waitForSelector("[data-error-boundary=chunk]", { timeout: 15000 });
      await lazy.waitForTimeout(1000);
      // one reload for a new version, then the notice: never a loop
      if (loads !== 2) throw new Error(`${loads} page loads, not 2 (the visit and one reload)`);
      // the tab's boundary caught it: the sample's header and tabs are still there
      if (!(await lazy.locator("#sample-panel-tab-transcript").count())) throw new Error("the sample page around the tab is gone");
      await lazy.close();
    }, /Failed to (load|fetch)|dynamically imported|status of 404|MIME type|preload/i);
    await step("a page that throws leaves the sidebar working", async () => {
      const broken = await context.newPage();
      watch(broken);
      await broken.route(/\/assets\/RunPage-[^/]+\.js$/, (route) =>
        route.fulfill({ status: 200, contentType: "text/javascript", body: 'throw new Error("a page that cannot render");' }),
      );
      await broken.goto(`${base}/runs/k7q2m4xa`);
      await broken.waitForSelector("[data-error-boundary=page]", { timeout: 15000 });
      const text = await broken.locator("[data-error-boundary=page]").innerText();
      if (!text.includes("a page that cannot render")) throw new Error("the notice does not show the error's message");
      if (/\bat \S+ \(/.test(text)) throw new Error("the notice shows a stack");
      // the shell is outside the page's boundary: its navigation still works
      await broken.locator('nav a[href="/inbox"], a[href="/inbox"]').first().evaluate((a) => a.click());
      await broken.waitForSelector("main h1");
      if (await broken.locator("[data-error-boundary]").count()) throw new Error("the notice stayed after navigating away");
      await broken.close();
    }, /a page that cannot render/);

    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
  if (problems.length) {
    console.error(`routes.cjs: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log("routes.cjs: no problems");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
