// Real-browser check of the cosmos SPA against a running stack (COSMOS_DEV_LOGIN=true).
//
//   NODE_PATH=$(npm root -g) PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
//     node scripts/browser_check.cjs --url http://localhost:8000 --out /tmp/screens
//
// Needs the mockrun (PR 22) and rollback (PR 21) fixtures uploaded and ready. Visits every route in
// light and dark at 1280x800 and in light at 390x844, saves a screenshot of each, clicks through the
// branch tree, diff and audit links, and exits 1 on any console error, page error or failed API call.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

const BASE = arg("url", "http://localhost:8000").replace(/\/$/, "");
const OUT = arg("out", "screens");
const CONFIGS = [
  { name: "light-1280", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "dark-1280", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "light-390", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true },
];

const problems = [];

async function login(context) {
  const page = await context.newPage();
  const r = await page.goto(`${BASE}/auth/dev-login?login=daniel&role=admin`);
  if (!r || !r.ok()) throw new Error(`dev-login failed: ${r && r.status()}`);
  await page.close();
}

async function getJson(context, url) {
  const r = await context.request.get(`${BASE}${url}`);
  if (!r.ok()) throw new Error(`${url} -> ${r.status()}`);
  return r.json();
}

/** Run slugs and sample ids to visit, found through the API. */
async function discover(context) {
  const [mock] = (await getJson(context, "/api/runs?pr=22&sha=20c9798&status=ready&limit=50")).items.slice(-1);
  const [roll] = (await getJson(context, "/api/runs?pr=21&status=ready&limit=50")).items.slice(-1);
  if (!mock || !roll) throw new Error("upload both fixtures first (PR 22 mockrun, PR 21 rollback)");
  const mockDetail = await getJson(context, `/api/runs/${mock.slug}`);
  const rollDetail = await getJson(context, `/api/runs/${roll.slug}`);
  const mockSample = mockDetail.samples.find((s) => s.interventions.applied > 0) ?? mockDetail.samples[0];
  const rollSample = rollDetail.samples.find((s) => s.condition === "l1");
  const chat = await getJson(context, `/api/samples/${rollSample.id}/branches/branch-1/messages?kind=chat`);
  const word = chat.items
    .flatMap((m) => m.content.split(/\s+/))
    .find((w) => /^[A-Za-z]{6,}$/.test(w));
  return { mock: mock.slug, roll: roll.slug, mockSample: mockSample.id, rollSample: rollSample.id, word };
}

function pages(ids) {
  const s = ids.rollSample;
  return [
    ["runs", "/", "table.table tbody tr"],
    ["runs-pr", "/?pr=22", "table.table tbody tr"],
    ["run-mockrun", `/runs/${ids.mock}`, "main h1"],
    ["run-rollback", `/runs/${ids.roll}`, "main h1"],
    ["transcript-mockrun", `/samples/${ids.mockSample}`, "[id^=msg-]"],
    ["transcript-rollback", `/samples/${s}?branch=branch-1`, "[id^=msg-]"],
    ["transcript-rollback-b0", `/samples/${s}?branch=branch-0`, "[id^=msg-]"],
    ["transcript-chat", `/samples/${s}?branch=branch-1&kind=chat`, "[id^=msg-]"],
    ["branches", `/samples/${s}?tab=branches`, ".react-flow__node"],
    ["diff", `/samples/${s}?tab=diff&a=branch-0&b=branch-1`, "main table, main .diff, main [class*=diff]"],
    ["interventions", "/interventions", "main table tbody tr"],
    ["interventions-rejected", "/interventions?outcome=rejected", "main table tbody tr"],
    ["search", `/search?q=${encodeURIComponent(ids.word)}`, "main mark"],
    ["tokens", "/settings/tokens", "main h1"],
    ["admin", "/admin", "main h1"],
    ["notfound", "/no/such/page", "main .empty-title"],
  ];
}

function watch(page, label) {
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`${label}: console error: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`${label}: page error: ${err.message}`));
  page.on("response", (r) => {
    if (r.url().startsWith(`${BASE}/api/`) && r.status() >= 400) {
      problems.push(`${label}: ${r.request().method()} ${r.url().slice(BASE.length)} -> ${r.status()}`);
    }
  });
}

async function settle(page, selector) {
  await page.waitForLoadState("networkidle");
  await page.waitForSelector(selector, { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  await page.waitForTimeout(300);
}

async function interactions(page, ids, timings) {
  const s = ids.rollSample;
  const t0 = Date.now();

  // Branch tree: click a node -> its transcript; tick two -> diff.
  await page.goto(`${BASE}/samples/${s}?tab=branches`);
  await settle(page, ".react-flow__node");
  await page.locator(".react-flow__node", { hasText: "branch-0" }).locator(".flow-node-head .mono").click();
  await page.waitForURL(/branch=branch-0/, { timeout: 10000 });
  // ...and from the keyboard: focus a node, press Enter.
  await page.goto(`${BASE}/samples/${s}?tab=branches`);
  await settle(page, ".react-flow__node");
  await page.locator(".react-flow__node", { hasText: "branch-1" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/branch=branch-1/, { timeout: 10000 });
  await page.goto(`${BASE}/samples/${s}?tab=branches`);
  await settle(page, ".react-flow__node");
  await page.locator("table input[aria-label='Select branch-0 for diff']").check();
  await page.locator("table input[aria-label='Select branch-1 for diff']").check();
  await page.getByRole("button", { name: /diff/i }).click();
  await page.waitForURL(/tab=diff/, { timeout: 10000 });
  await settle(page, "main");

  // Audit row -> the transcript moment (#msg-<seq>) highlighted.
  await page.goto(`${BASE}/interventions?run=${ids.roll}&op=rewrite_message`);
  await settle(page, "main table tbody tr");
  await page.locator("main table tbody tr a").first().click();
  await page.waitForURL(/#msg-\d+/, { timeout: 15000 });
  const hash = new URL(page.url()).hash;
  await page.waitForSelector(hash, { timeout: 10000 });

  // A replayed audit row opens the transcript with replayed ops shown, so the op is on the page.
  await page.goto(`${BASE}/interventions?run=${ids.roll}&include_replayed=true&outcome=rejected`);
  await settle(page, "main table tbody tr");
  await page.locator("main table tbody tr", { hasText: "replayed" }).first().locator("a").first().click();
  await page.waitForURL(/replayed=1/, { timeout: 15000 });
  await settle(page, ".event-op");
  await page.waitForSelector(".event-op.outcome-rejected", { timeout: 10000 });

  // Branch-0: the rewrite shows under coder's post, the rollback links to branch-1, quiet wakes fold.
  await page.goto(`${BASE}/samples/${s}?branch=branch-0`);
  await settle(page, "[id^=msg-]");
  await page.waitForSelector(".msg-rewrite", { timeout: 10000 });
  await page.waitForSelector(".event-quiet", { timeout: 10000 });
  await page.locator(".event-op", { hasText: "rollback" }).getByRole("link", { name: "branch-1" }).click();
  await page.waitForURL(/branch=branch-1/, { timeout: 10000 });

  // j/k step through messages; run page links into a sample.
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  await page.goto(`${BASE}/runs/${ids.roll}`);
  await settle(page, "main h1");
  await page.locator(`main a[href^='/samples/']`).first().click();
  await page.waitForURL(/\/samples\/\d+/, { timeout: 10000 });
  await settle(page, "main");

  // An unknown run: a "Back to runs" link and no pointless Retry (on an unwatched page: the 404 is expected).
  const lost = await page.context().newPage();
  await lost.goto(`${BASE}/runs/nosuchrun`);
  await lost.getByRole("link", { name: "Back to runs" }).waitFor({ timeout: 10000 });
  if (await lost.getByRole("button", { name: "Retry" }).count()) throw new Error("404 page offers Retry");
  await lost.close();

  // Sign out lands on a signed-out page and stays signed out.
  await page.locator(".user-menu summary").click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/auth\/signed-out/, { timeout: 10000 });
  await page.waitForTimeout(1000);
  if (!page.url().includes("/auth/signed-out")) throw new Error(`sign out bounced to ${page.url()}`);
  timings.interactions = Date.now() - t0;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const timings = {};
  const setup = await browser.newContext();
  await login(setup);
  const ids = await discover(setup);
  await setup.close();
  console.log("targets", JSON.stringify(ids));

  for (const config of CONFIGS) {
    const { name, ...options } = config;
    const context = await browser.newContext(options);
    await login(context);
    const page = await context.newPage();
    watch(page, name);
    for (const [label, url, selector] of pages(ids)) {
      const t0 = Date.now();
      try {
        await page.goto(`${BASE}${url}`);
        await settle(page, selector);
      } catch (err) {
        problems.push(`${name}/${label}: ${err.message.split("\n")[0]}`);
      }
      timings[`${label}@${name}`] = Date.now() - t0;
      await page.screenshot({ path: path.join(OUT, `${label}-${name}.png`) });
    }
    if (name === "light-1280") {
      try {
        await interactions(page, ids, timings);
      } catch (err) {
        problems.push(`interactions: ${err.message.split("\n")[0]}`);
        await page.screenshot({ path: path.join(OUT, "interaction-failure.png") });
      }
    }
    await context.close();
  }
  await browser.close();

  const slowest = Object.entries(timings).sort((a, b) => b[1] - a[1]).slice(0, 5);
  console.log("slowest (ms):", slowest.map(([k, v]) => `${k}=${v}`).join(", "));
  console.log(`${Object.keys(timings).length} page loads, ${problems.length} problem(s)`);
  for (const p of problems) console.log("  PROBLEM", p);
  process.exit(problems.length ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
