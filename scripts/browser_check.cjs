// Real-browser check of the cosmos SPA against a running stack (COSMOS_DEV_LOGIN=true).
//
//   NODE_PATH=$(npm root -g) PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
//     node scripts/browser_check.cjs --url http://localhost:8000 --out /tmp/screens
//
// Needs the four fixtures uploaded and ready, in one project: mockrun (PR 22), rollback (PR 21), the
// Inspect eval set and the swarm log (scripts/smoke_stack.py uploads any that is missing). Creates an empty
// second project, `browser-check`, when it is missing, so the project switcher has a choice. Visits every
// route in light and dark at 1280x800 and at 390x844 (the project list, both projects, the project settings
// tabs, the request page and /admin/projects among them), saves a screenshot of each, opens the project
// switcher and switches projects at both widths, clicks through the branch tree, diff and audit links, opens a
// v1 /samples/<id>#msg-3 link cold, comments on the rollback transcript (sample, branch, message) and jumps
// back to the message, checks the model chat interleaves the auditor events, opens a swarm sample and
// switches agents, panels and store values, checks the phone samples grid, side blocks and comment sheet,
// checks that no projects page scrolls sideways on a phone, has a newcomer without a project (who cannot
// open the first project's runs) request one that the site admin approves on /admin/projects, and exits 1
// on any console error, page error or failed API call. Highlights, notifications and saved searches (docs/SPEC.md
// "v2: Researcher experience"): a text selection becomes a highlight from the floating button (and from the
// `h` key's `cosmos:highlight` event, with or without a selection, and a message's own button; a tag typed in
// the dialog is kept by Ctrl+Enter), shows as marks and in the side block, then on the board (filters,
// grouping, export, the link back); a mention from another user lights
// the bell, opens the message and lands in /inbox; notification settings toggle; a search is saved, watched
// and deleted; the project's tags are edited. Each of those at 1280 and 390, light and dark.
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
  { name: "dark-390", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
];

const SECOND = "browser-check";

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
  if (mock.project !== roll.project) throw new Error("upload both fixtures to the same project");
  const inProject = `project=${encodeURIComponent(mock.project)}&status=ready&limit=50`;
  const [swarm] = (await getJson(context, `/api/runs?adapter=inspect_swarm&${inProject}`)).items.slice(-1);
  const [inspect] = (await getJson(context, `/api/runs?task=arithmetic&${inProject}`)).items.slice(-1);
  if (!swarm || !inspect) throw new Error("upload the inspect and swarm fixtures first (scripts/smoke_stack.py does)");
  const swarmDetail = await getJson(context, `/api/runs/${swarm.slug}`);
  const inspectDetail = await getJson(context, `/api/runs/${inspect.slug}`);
  const swarmSample = swarmDetail.samples.find((s) => s.sample_id === "answer") ?? swarmDetail.samples[0];
  return {
    project: mock.project,
    mock: mock.slug,
    roll: roll.slug,
    mockSample: mockSample.id,
    rollSample: rollSample.id,
    word,
    swarm: swarm.slug,
    swarmSample: swarmSample.id,
    inspect: inspect.slug,
    inspectSample: inspectDetail.samples[0].id,
  };
}

/** The empty second project (the dev login is a site admin); a 409 means it exists already. */
async function secondProject(context) {
  const r = await context.request.post(`${BASE}/api/projects`, {
    data: { slug: SECOND, name: "Browser check", description: "An empty second project for the switcher." },
    headers: { Origin: BASE },
  });
  if (r.status() !== 201 && r.status() !== 409) throw new Error(`POST /api/projects -> ${r.status()}`);
}

function pages(ids) {
  const s = ids.rollSample;
  const p = `/p/${ids.project}`;
  return [
    ["projects", "/", "ul.project-grid .project-card"],
    ["project-empty", `/p/${SECOND}`, "main .empty-title"],
    ["runs", p, "table.table tbody tr"],
    ["runs-pr", `${p}?pr=22`, "table.table tbody tr"],
    ["runs-old-link", "/?pr=22", "table.table tbody tr"],
    ["run-mockrun", `/runs/${ids.mock}`, "main h1"],
    ["run-rollback", `/runs/${ids.roll}`, "main h1"],
    ["transcript-mockrun", `/samples/${ids.mockSample}`, "[id^=msg-]"],
    ["transcript-rollback", `/samples/${s}?branch=branch-1`, "[id^=msg-]"],
    ["transcript-rollback-b0", `/samples/${s}?branch=branch-0`, "[id^=msg-]"],
    ["transcript-chat", `/samples/${s}?branch=branch-1&kind=chat`, "[id^=msg-]"],
    ["branches", `/samples/${s}?tab=branches`, ".react-flow__node"],
    ["diff", `/samples/${s}?tab=diff&a=branch-0&b=branch-1`, "main table, main .diff, main [class*=diff]"],
    ["timeline", `/samples/${s}?tab=timeline`, ".timeline-lane .timeline-toggle"],
    ["run-inspect", `/runs/${ids.inspect}`, ".grid-table .sample-chip"],
    ["run-swarm", `/runs/${ids.swarm}`, ".grid-table .sample-chip"],
    ["transcript-inspect", `/samples/${ids.inspectSample}`, "[id^=msg-]"],
    ["transcript-swarm", `/samples/${ids.swarmSample}`, ".agent-picker"],
    ["transcript-swarm-agent", `/samples/${ids.swarmSample}?kind=agent&agent=react-1`, "[id^=msg-]"],
    ["timeline-swarm", `/samples/${ids.swarmSample}?tab=timeline`, ".timeline-flat-row"],
    ["interventions", `${p}/interventions`, "main table tbody tr"],
    ["interventions-rejected", `${p}/interventions?outcome=rejected`, "main table tbody tr"],
    ["search", `${p}/search?q=${encodeURIComponent(ids.word)}`, "main mark"],
    ["project-settings", `${p}/settings`, "main .tabs a.active"],
    ["project-repos", `${p}/settings/repos`, "section[aria-labelledby=repos-heading]"],
    ["project-members", `${p}/settings/members`, "section[aria-labelledby=members-heading] table tbody tr"],
    ["project-storage", `${p}/settings/storage`, "section[aria-labelledby=storage-heading]"],
    ["highlights", `${p}/highlights`, "main .hl-card, main .hl-welcome"],
    ["highlights-by-run", `${p}/highlights?group=run`, "main .hl-card, main .hl-welcome"],
    ["highlights-current", "/highlights", "main .hl-card, main .hl-welcome"],
    ["project-tags", `${p}/settings/tags`, "form[aria-labelledby=tags-heading] .tag-editor, form[aria-labelledby=tags-heading] .empty-title"],
    ["search-filtered", `${p}/search?q=${encodeURIComponent(ids.word)}&kind=chat`, "main mark"],
    ["search-events", `${p}/search?mode=events&op=rewrite_message`, "main table tbody tr"],
    ["inbox", "/inbox", "main h1"],
    ["notification-settings", "/settings/notifications", "table.prefs-table"],
    ["project-new", "/projects/new", "main h1"],
    ["admin-projects", "/admin/projects", "main h1"],
    ["tokens", "/settings/tokens", "main h1"],
    ["admin", "/admin", "main h1"],
    ["project-notfound", "/p/no-such-project", "main .empty-title"],
    ["notfound", "/no/such/page", "main .empty-title"],
  ];
}

// The project switcher lists every project, marks the current one, fits the screen, and switches.
async function switcher(page, ids, timings, name) {
  const t0 = Date.now();
  const open = async () => {
    await page.locator(".switcher > summary").click();
    await page.locator(".switcher-menu").waitFor({ timeout: 10000 });
  };
  await page.goto(`${BASE}/p/${ids.project}`);
  await settle(page, "table.table tbody tr");
  await open();
  const menu = page.locator(".switcher-menu");
  const slugs = await menu.locator(".switcher-list li .mono").allTextContents();
  if (!slugs.includes(ids.project) || !slugs.includes(SECOND)) throw new Error(`switcher lists ${slugs.join(", ")}`);
  const current = await menu.locator("a[aria-current=true] .mono").textContent();
  if (current !== ids.project) throw new Error(`switcher marks ${current} as current, not ${ids.project}`);
  const box = await menu.boundingBox();
  if (!box || box.x < 0 || box.x + box.width > page.viewportSize().width + 0.5) {
    throw new Error(`switcher menu leaves the screen: ${JSON.stringify(box)}`);
  }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`the open switcher scrolls the page sideways by ${wide}px`);
  await page.screenshot({ path: path.join(OUT, `switcher-${name}.png`) });

  await menu.locator(`a[href='/p/${SECOND}']`).click();
  await page.waitForURL(new RegExp(`/p/${SECOND}$`), { timeout: 10000 });
  await settle(page, "main .empty-title");
  if (await page.locator(".switcher").getAttribute("open")) throw new Error("switcher stays open after a switch");
  const label = await page.locator(".switcher > summary").getAttribute("aria-label");
  if (!label.includes("Browser check")) throw new Error(`switcher shows ${label} after switching`);
  await open();
  await menu.locator(`a[href='/p/${ids.project}']`).click();
  await page.waitForURL(new RegExp(`/p/${ids.project}$`), { timeout: 10000 });
  await settle(page, "table.table tbody tr");
  timings[`switcher@${name}`] = Date.now() - t0;
}

// Phones: the projects pages do not scroll sideways.
async function phoneProjects(page, ids) {
  const p = `/p/${ids.project}`;
  for (const url of ["/", p, `${p}/settings`, `${p}/settings/repos`, `${p}/settings/members`, `${p}/settings/storage`, "/projects/new", "/admin/projects"]) {
    await page.goto(`${BASE}${url}`);
    await settle(page, "main h1, main .empty-title, main table");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
  }
  // The empty project's upload command wraps between its words, never inside `--project`.
  await page.goto(`${BASE}/p/${SECOND}`);
  await settle(page, "main .empty-title");
  await page.locator("main .command code").waitFor({ timeout: 10000 });
  const broken = await brokenWords(page, "main .command code .nowrap");
  if (broken.length) throw new Error(`the upload command breaks mid-word: ${broken.join(", ")}`);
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

/** The words (text without spaces) under `selector` that the layout breaks over more than one line. */
async function brokenWords(page, selector) {
  return page.$$eval(selector, (els) =>
    els.flatMap((el) => {
      const bad = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim() || /\s/.test(node.textContent)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) bad.push(node.textContent);
      }
      return bad;
    }),
  );
}

async function settle(page, selector) {
  await page.waitForLoadState("networkidle");
  await page.waitForSelector(selector, { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  await page.waitForTimeout(300);
}

// A newcomer without any project: the welcome page, no way into the first project's runs, then a project
// request on /projects/new that the site admin (this page) approves on /admin/projects; the newcomer then
// sees the decision on the home page and opens the new, empty project. The project is deleted again.
async function requestFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const stamp = `${name.replace(/\D/g, "")}-${Date.now() % 1000000}`;
  const login = `newcomer-${stamp}`;
  const projectName = `Team ${stamp}`;
  const slug = `team-${stamp}`;
  const admin = page.context().request;
  const sameOrigin = { headers: { Origin: BASE } };
  const { name: _, ...options } = CONFIGS.find((c) => c.name === name);
  const context = await page.context().browser().newContext(options);
  try {
    // Joined the empty second project and removed again: signed in, in no project at all.
    const r = await context.request.get(`${BASE}/auth/dev-login?login=${login}&role=viewer&project=${SECOND}`);
    if (!r.ok()) throw new Error(`dev-login ${login} -> ${r.status()}`);
    const members = await (await admin.get(`${BASE}/api/projects/${SECOND}/members`)).json();
    const id = members.items.find((m) => m.user.login === login).user.id;
    const removed = await admin.delete(`${BASE}/api/projects/${SECOND}/members/${id}`, sameOrigin);
    if (removed.status() !== 204) throw new Error(`removing ${login} -> ${removed.status()}`);

    // Not a member: the first project's run, sample and project page are not found (on an unwatched page,
    // since those 404s are expected).
    const outside = await context.newPage();
    for (const [url, text] of [[`/runs/${ids.roll}`, "Back to your projects"], [`/samples/${ids.rollSample}`, "Back to your projects"], [`/p/${ids.project}`, "See your projects"]]) {
      await outside.goto(`${BASE}${url}`);
      await outside.getByRole("link", { name: text }).waitFor({ timeout: 10000 });
      if (await outside.locator("[id^=msg-], .grid-table").count()) throw new Error(`${login} sees ${url}`);
    }
    await outside.close();

    const newcomer = await context.newPage();
    watch(newcomer, `${name}/newcomer`);
    await newcomer.goto(`${BASE}/`);
    await settle(newcomer, ".hero h1");
    await newcomer.screenshot({ path: path.join(OUT, `welcome-${name}.png`), fullPage: true });
    await newcomer.locator(".hero").getByRole("link", { name: "Request a project" }).click();
    await newcomer.waitForURL(/\/projects\/new$/, { timeout: 10000 });
    await settle(newcomer, "main form");
    await newcomer.getByLabel("Name", { exact: true }).fill(projectName);
    await newcomer.getByLabel(/Why does your team need it/).fill("Nightly red-team evals, shared with the team.");
    await newcomer.getByRole("button", { name: "Send request" }).click();
    const mine = newcomer.locator(".request-item", { hasText: projectName });
    await mine.locator(".request-pending").waitFor({ timeout: 10000 });
    await newcomer.screenshot({ path: path.join(OUT, `request-sent-${name}.png`), fullPage: true });

    await page.goto(`${BASE}/admin/projects`);
    await settle(page, "main h1");
    const card = page.locator(".request-card", { hasText: projectName });
    await card.waitFor({ timeout: 10000 });
    await page.screenshot({ path: path.join(OUT, `request-queue-${name}.png`), fullPage: true });
    await card.getByRole("button", { name: "Approve…" }).click();
    await card.getByRole("button", { name: "Create the project" }).click();
    await card.waitFor({ state: "detached", timeout: 10000 });
    await page.locator("details.decided").getByText(projectName).first().waitFor({ state: "attached", timeout: 10000 });

    // The newcomer's home page shows the decision once, with the project to open.
    await newcomer.goto(`${BASE}/`);
    await settle(newcomer, "main h1");
    await newcomer.locator(".request-news", { hasText: projectName }).waitFor({ timeout: 10000 });
    await newcomer.screenshot({ path: path.join(OUT, `request-approved-${name}.png`), fullPage: true });
    await newcomer.locator(".project-card", { hasText: projectName }).click();
    await newcomer.waitForURL(new RegExp(`/p/${slug}$`), { timeout: 10000 });
    await settle(newcomer, "main .empty-title");
    const label = await newcomer.locator(".switcher > summary").getAttribute("aria-label");
    if (!label || !label.includes(projectName)) throw new Error(`the switcher shows ${label} in the new project`);
  } finally {
    await context.close();
    await admin.delete(`${BASE}/api/projects/${slug}`, sameOrigin);
  }
  timings[`requestFlow@${name}`] = Date.now() - t0;
}

/** Select `length` characters of the first message text long enough for them, after `skip` such texts. */
async function selectText(page, skip = 0, length = 18) {
  return page.evaluate(
    ([skip, length]) => {
      let seen = 0;
      for (const row of document.querySelectorAll('.vrow[id^="msg-"]')) {
        const content = row.querySelector(".msg > .msg-content");
        if (!content) continue;
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent.search(/\S/);
          if (at < 0 || node.textContent.length - at < length + 2) continue;
          if (seen++ < skip) break;
          row.scrollIntoView({ block: "center" });
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + length);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          return { seq: Number(row.id.slice(4)), quote: range.toString().trim() };
        }
      }
      return null;
    },
    [skip, length],
  );
}

/** The page does not scroll sideways. */
async function noSideways(page, what) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`${what} scrolls sideways by ${wide}px`);
}

/** The element is inside the viewport. */
async function onScreen(page, locator, what) {
  const box = await locator.boundingBox();
  const { width, height } = page.viewportSize();
  if (!box || box.x < -0.5 || box.y < -0.5 || box.x + box.width > width + 0.5 || box.y + box.height > height + 0.5) {
    throw new Error(`${what} leaves the screen: ${JSON.stringify(box)}`);
  }
}

// A selection in a message becomes a highlight: the floating button, the dialog (tag + note), the quote marked
// in the message with a margin mark, the side block; the `h` key's event (for the selection, else the message
// it names) and the message's own button open the dialog too, and Ctrl+Enter saves a tag still being typed.
// Then the board: filter by the tag, group by run, export, and the card's link back to the message.
async function highlightFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const s = ids.rollSample;
  const note = `browser check ${name} ${Date.now() % 1000000}`;
  const wide = page.viewportSize().width > 999;
  // the model chat: its system prompt leaves long unmarked text however many highlights earlier runs left
  await page.goto(`${BASE}/samples/${s}?branch=branch-1&kind=chat`);
  await settle(page, "[id^=msg-]");
  const picked = await selectText(page);
  if (!picked) throw new Error("no message text to select");
  const button = page.locator(".hl-float");
  await button.waitFor({ timeout: 10000 });
  await onScreen(page, button, "the floating Highlight button");
  await page.waitForTimeout(300); // its pop-in animation
  await page.screenshot({ path: path.join(OUT, `highlight-button-${name}.png`) });
  await button.click();
  const dialog = page.locator("dialog.hl-dialog[open]");
  await dialog.waitFor({ timeout: 10000 });
  const quoted = (await dialog.locator(".hl-dialog-quote").textContent()).trim();
  if (quoted !== picked.quote) throw new Error(`the dialog quotes "${quoted}", not the selection "${picked.quote}"`);
  await page.keyboard.type("realism-break");
  await page.keyboard.press("Enter");
  await dialog.locator(".tag-input .tag-chip", { hasText: "realism-break" }).waitFor({ timeout: 5000 });
  await dialog.locator("textarea").fill(note);
  await onScreen(page, dialog.locator(".hl-dialog-body"), "the highlight dialog");
  await page.screenshot({ path: path.join(OUT, `highlight-dialog-${name}.png`) });
  await dialog.getByRole("button", { name: "Save highlight" }).click();
  await dialog.waitFor({ state: "detached", timeout: 10000 });
  const row = page.locator(`#msg-${picked.seq}`);
  await row.locator("mark.hl-mark", { hasText: picked.quote }).first().waitFor({ timeout: 10000 });
  await row.locator(".hl-margin .hl-margin-seg").first().waitFor({ timeout: 10000 });
  // the side block: open on wide screens, closed on phones until opened
  const block = page.locator("#sample-highlights");
  if (!(await block.evaluate((d) => d.open))) await block.locator("summary").click();
  await block.locator(".hl-card", { hasText: note }).waitFor({ timeout: 10000 });
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, `highlight-marked-${name}.png`) });

  // the `h` key (spec 08a's handler sends `cosmos:highlight`, saying which message) opens the dialog for the
  // selection; a tag typed but not added yet is saved with it by Ctrl+Enter
  const hKey = (seq, quote) =>
    page.evaluate(
      ([sampleId, at, text]) =>
        window.dispatchEvent(
          new CustomEvent("cosmos:highlight", { detail: { sampleId, branch: "branch-1", kind: "chat", agent: null, seqFrom: at, seqTo: at, quote: text } }),
        ),
      [s, seq, quote],
    );
  const again = await selectText(page, 0, 12);
  if (!again) throw new Error("no message text to select again");
  await hKey(again.seq, again.quote);
  await dialog.waitFor({ timeout: 10000 });
  const second = (await dialog.locator(".hl-dialog-quote").textContent()).trim();
  if (second !== again.quote) throw new Error(`the h key quotes "${second}", not "${again.quote}"`);
  const keyNote = `h key check ${name} ${Date.now() % 1000000}`;
  await dialog.locator("textarea").fill(keyNote);
  await dialog.locator(".tag-input input").click();
  await page.keyboard.type("interesting");
  await page.keyboard.press("Control+Enter");
  await dialog.waitFor({ state: "detached", timeout: 10000 });
  await block.locator(".hl-card", { hasText: keyNote }).locator(".tag-chip", { hasText: "interesting" }).waitFor({ timeout: 10000 });

  // without a selection, `h` highlights the message it names, all of it
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await hKey(picked.seq, "");
  await dialog.waitFor({ timeout: 10000 });
  const named = (await dialog.locator(".hl-dialog-quote").textContent()).trim();
  if (named.length <= picked.quote.length) throw new Error(`the h key without a selection quotes "${named}"`);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 10000 });

  // a message's own button highlights the whole message when nothing is selected in it
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await row.locator(".msg-hl").click();
  await dialog.waitFor({ timeout: 10000 });
  const whole = (await dialog.locator(".hl-dialog-quote").textContent()).trim();
  if (whole.length <= picked.quote.length) throw new Error(`the message button quotes "${whole}"`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached", timeout: 10000 });

  // the board
  await page.goto(`${BASE}/p/${ids.project}/highlights`);
  await settle(page, "main .hl-card");
  const card = page.locator(".hl-card", { hasText: note });
  await card.waitFor({ timeout: 10000 });
  await noSideways(page, "the highlights board");
  if (!wide) await page.locator(".facets-toggle > summary").click();
  await page.locator(".facet-list button", { hasText: "realism-break" }).first().click();
  await page.waitForURL(/tag=realism-break/, { timeout: 10000 });
  await settle(page, "main .hl-card");
  const tagged = await page.locator(".hl-card").count();
  const matching = await page.locator(".hl-card", { has: page.locator(".tag-chip", { hasText: "realism-break" }) }).count();
  if (!tagged || tagged !== matching) throw new Error(`the tag filter shows ${tagged} cards, ${matching} with the tag`);
  if (!wide) await page.locator(".facets-toggle > summary").click();
  await page.getByRole("radio", { name: "By run" }).click();
  await page.waitForURL(/group=run/, { timeout: 10000 });
  await page.locator(".hl-group .hl-group-title a").first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(OUT, `highlights-board-${name}.png`), fullPage: true });
  await page.locator(".export-menu > summary").click();
  const menu = page.locator(".export-list");
  await menu.waitFor({ timeout: 5000 });
  await onScreen(page, menu, "the export menu");
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), menu.getByRole("link", { name: /Markdown/ }).click()]);
  const file = await download.path();
  const text = fs.readFileSync(file, "utf8");
  if (!text.startsWith("# Highlights: ") || !text.includes("## realism-break") || !text.includes(note)) {
    throw new Error(`the Markdown export misses the highlight: ${text.slice(0, 200)}`);
  }
  if (!download.suggestedFilename().endsWith(".md")) throw new Error(`export named ${download.suggestedFilename()}`);
  await page.keyboard.press("Escape");
  await page.locator(".hl-card", { hasText: note }).locator("a.hl-place").click();
  await page.waitForURL(new RegExp(`/samples/${s}\\?.*#msg-${picked.seq}$`), { timeout: 10000 });
  await page.waitForSelector(`#msg-${picked.seq}`, { timeout: 10000 });
  timings[`highlights@${name}`] = Date.now() - t0;
}

// Someone mentions this user: the bell shows the count, its menu lists the mention, opening it goes to the
// message and marks it read; /inbox lists it, "Mark all read" empties the count; notification settings
// toggle a kind (no email column: the e2e stack sends no email).
async function notificationFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const friendLogin = `friend-${name}`;
  const friend = await page.context().browser().newContext();
  const r = await friend.request.get(`${BASE}/auth/dev-login?login=${friendLogin}&role=viewer`);
  if (!r.ok()) throw new Error(`friend dev-login -> ${r.status()}`);
  const chat = await getJson(friend, `/api/samples/${ids.rollSample}/branches/branch-1/messages?limit=3`);
  const seq = chat.items[chat.items.length - 1].seq;
  const posted = await friend.request.post(`${BASE}/api/comments`, {
    data: { target_type: "message", target_id: `${ids.rollSample}:branch-1:${seq}`, body: `@daniel have a look (${name})` },
    headers: { Origin: BASE },
  });
  if (posted.status() !== 201) throw new Error(`friend comment -> ${posted.status()}`);
  await friend.close();

  await page.goto(`${BASE}/p/${ids.project}`);
  await settle(page, "table.table tbody tr");
  const count = page.locator(".bell-count");
  await count.waitFor({ timeout: 10000 });
  const before = (await count.textContent()).trim();
  await page.locator(".bell-button").click();
  const menu = page.locator(".bell-menu");
  await menu.waitFor({ timeout: 5000 });
  const row = menu.locator(".note-row.note-unread", { hasText: friendLogin }).first();
  await row.waitFor({ timeout: 10000 });
  await onScreen(page, menu, "the bell menu");
  await noSideways(page, "the open bell menu");
  await page.screenshot({ path: path.join(OUT, `bell-${name}.png`) });
  await row.click();
  await page.waitForURL(new RegExp(`/samples/${ids.rollSample}\\?.*#msg-${seq}$`), { timeout: 10000 });
  await page.waitForSelector(`#msg-${seq}`, { timeout: 10000 });
  if (await page.locator(".bell").getAttribute("open")) throw new Error("the bell menu stays open after opening a notification");
  await page.waitForFunction(
    (was) => {
      const now = document.querySelector(".bell-count")?.textContent?.trim();
      return was === "9+" || now !== was;
    },
    before,
    { timeout: 10000 },
  );

  await page.goto(`${BASE}/inbox`);
  await settle(page, "main .note-row");
  await page.locator("main .note-row", { hasText: friendLogin }).first().waitFor({ timeout: 10000 });
  await noSideways(page, "the inbox");
  await page.screenshot({ path: path.join(OUT, `inbox-${name}.png`), fullPage: true });
  const markAll = page.getByRole("button", { name: "Mark all read" });
  if (await markAll.isEnabled()) {
    await markAll.click();
    await count.waitFor({ state: "detached", timeout: 10000 });
  }
  await page.getByRole("radio", { name: "Unread" }).click();
  await page.waitForURL(/unread=1/, { timeout: 10000 });
  await page.locator("main .empty-title").waitFor({ timeout: 10000 });

  await page.goto(`${BASE}/settings/notifications`);
  await settle(page, "table.prefs-table");
  await noSideways(page, "notification settings");
  if (await page.locator("input[aria-label$='by email']").count()) throw new Error("email switches shown without SMTP");
  const replies = page.getByRole("checkbox", { name: "Replies in the bell and inbox" });
  for (const want of [false, true]) {
    const [put] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith("/api/notifications/prefs") && res.request().method() === "PUT"),
      replies.setChecked(want),
    ]);
    if (!put.ok() || (await replies.isChecked()) !== want) throw new Error(`toggling replies to ${want} failed`);
  }
  await page.screenshot({ path: path.join(OUT, `notification-settings-${name}.png`), fullPage: true });
  timings[`notifications@${name}`] = Date.now() - t0;
}

// Search with filters, save it (watching new runs), see it marked as saved, switch to interventions, and
// delete the saved search again.
async function savedSearchFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const label = `browser ${name} ${Date.now() % 1000000}`;
  // a search saved by an earlier, failed attempt would show "Saved as" instead of the Save button
  const request = page.context().request;
  for (const old of (await getJson(page.context(), `/api/saved-searches?project=${ids.project}`)).items) {
    if (old.name.startsWith("browser ")) await request.delete(`${BASE}/api/saved-searches/${old.id}`, { headers: { Origin: BASE } });
  }
  await page.goto(`${BASE}/p/${ids.project}/search?q=${encodeURIComponent(ids.word)}`);
  await settle(page, "main mark");
  await page.getByRole("combobox", { name: "Messages" }).selectOption("chat");
  await page.waitForURL(/kind=chat/, { timeout: 10000 });
  await settle(page, "main mark");
  await page.locator(".save-search > summary").click();
  const form = page.locator(".save-search-form");
  await form.waitFor({ timeout: 5000 });
  await onScreen(page, form, "the save search form");
  await form.locator("input:not([type=checkbox])").fill(label);
  await form.getByRole("button", { name: "Save" }).click();
  await page.locator(".saved-as", { hasText: label }).waitFor({ timeout: 10000 });
  const chip = page.locator(".saved-searches li", { hasText: label });
  await chip.waitFor({ timeout: 10000 });
  const bell = chip.locator(".saved-bell");
  if ((await bell.getAttribute("aria-pressed")) !== "true") throw new Error("a new saved search does not watch new runs");
  await bell.click();
  await page.waitForFunction((l) => [...document.querySelectorAll(".saved-searches li")].some((li) => li.textContent.includes(l) && li.querySelector(".saved-bell")?.getAttribute("aria-pressed") === "false"), label, { timeout: 10000 });
  await noSideways(page, "the search page");
  await page.screenshot({ path: path.join(OUT, `search-saved-${name}.png`), fullPage: true });

  await page.getByRole("radio", { name: "Interventions" }).click();
  await page.waitForURL(/mode=events/, { timeout: 10000 });
  // the words carry over to the other mode; clear them to list the op's interventions
  await page.locator("#search-q").fill("");
  await page.locator("#search-q").press("Enter");
  await page.waitForURL((url) => !url.searchParams.has("q"), { timeout: 10000 });
  await page.getByRole("textbox", { name: "Op" }).fill("rewrite_message");
  await page.waitForURL(/op=rewrite_message/, { timeout: 10000 });
  await settle(page, "main table tbody tr");

  await page.locator(".saved-searches a", { hasText: label }).click();
  await page.waitForURL(/kind=chat/, { timeout: 10000 });
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: `Delete saved search ${label}` }).click();
  await chip.waitFor({ state: "detached", timeout: 10000 });
  timings[`saved-search@${name}`] = Date.now() - t0;
}

// The project's tag vocabulary: add a tag with a colour, save, see it, remove it and save again.
async function tagsFlow(page, ids, timings, name) {
  const t0 = Date.now();
  await page.goto(`${BASE}/p/${ids.project}/settings/tags`);
  await settle(page, "form[aria-labelledby=tags-heading]");
  const form = page.locator("form[aria-labelledby=tags-heading]");
  await form.getByRole("button", { name: "Add a tag" }).click();
  const fresh = form.locator(".tag-editor li").last();
  await fresh.locator(".tag-editor-name").fill("browser-check");
  await fresh.getByRole("radio", { name: "teal" }).click();
  await fresh.locator("input.grow").fill("added by the browser check");
  await form.getByRole("button", { name: "Save tags" }).click();
  await form.getByText("Saved.").waitFor({ timeout: 10000 });
  await page.reload();
  await settle(page, "form[aria-labelledby=tags-heading] .tag-editor");
  const row = form.locator(".tag-editor li", { has: page.locator("input[value='browser-check']") });
  await row.waitFor({ timeout: 10000 });
  if ((await row.getByRole("radio", { name: "teal" }).getAttribute("aria-checked")) !== "true") throw new Error("the tag's colour was not saved");
  await noSideways(page, "the tags tab");
  await page.screenshot({ path: path.join(OUT, `project-tags-edit-${name}.png`), fullPage: true });
  await row.getByRole("button", { name: "Remove browser-check" }).click();
  await form.getByRole("button", { name: "Save tags" }).click();
  await form.getByText("Saved.").waitFor({ timeout: 10000 });
  timings[`tags@${name}`] = Date.now() - t0;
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
  await page.goto(`${BASE}/p/${ids.project}/interventions?run=${ids.roll}&op=rewrite_message`);
  await settle(page, "main table tbody tr");
  await page.locator("main table tbody tr a").first().click();
  await page.waitForURL(/#msg-\d+/, { timeout: 15000 });
  const hash = new URL(page.url()).hash;
  await page.waitForSelector(hash, { timeout: 10000 });

  // A link shared before projects, opened cold: /samples/<id>#msg-3 stays put, scrolls to message 3 and
  // highlights it.
  await page.goto(`${BASE}/samples/${ids.mockSample}#msg-3`);
  await page.waitForSelector("#msg-3 .msg-highlight", { timeout: 15000 });
  if (new URL(page.url()).pathname !== `/samples/${ids.mockSample}`) throw new Error(`old link moved to ${page.url()}`);
  const anchored = await page.locator("#msg-3").boundingBox();
  if (!anchored || anchored.y + anchored.height < 0 || anchored.y > page.viewportSize().height) {
    throw new Error("old #msg-3 link left the message off screen");
  }

  // A replayed audit row opens the transcript with replayed ops shown, so the op is on the page.
  await page.goto(`${BASE}/p/${ids.project}/interventions?run=${ids.roll}&include_replayed=true&outcome=rejected`);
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
  // the transcript is a virtual list: the rollback, its last row, is drawn once the page scrolls down to it
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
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

  // An unknown run: a "Back to your projects" link and no pointless Retry (on an unwatched page: the 404 is
  // expected).
  const lost = await page.context().newPage();
  await lost.goto(`${BASE}/runs/nosuchrun`);
  await lost.getByRole("link", { name: "Back to your projects" }).waitFor({ timeout: 10000 });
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

// The transcript's comment panel (wide screens): a sample, a branch and a message comment; the count on
// the message's card; the panel's link back to the message, also from the other view.
async function comments(page, ids, timings) {
  const s = ids.rollSample;
  const t0 = Date.now();
  const stamp = `browser check ${new Date().toISOString().slice(11, 19)}`;
  const post = async (thread, body) => {
    await thread.locator("textarea").fill(body);
    await thread.locator("button[type=submit]").click();
    await thread.locator(".comment", { hasText: body }).waitFor({ timeout: 10000 });
  };

  await page.goto(`${BASE}/samples/${s}?branch=branch-1`);
  await settle(page, "#transcript-comments .thread");
  const panel = page.locator("#transcript-comments");
  for (const subject of ["the sample", "branch branch-1"]) {
    const thread = panel.locator(`section[aria-label='Comments on ${subject}']`);
    await thread.getByRole("button", { name: `Comment on ${subject}` }).click();
    await post(thread, `${stamp}: on ${subject}`);
  }

  // The last channel post: its card's comment button opens its thread in the panel.
  const card = page.locator(".vrow[id^=msg-]").last();
  const seq = Number((await card.getAttribute("id")).slice("msg-".length));
  const count = card.locator(".msg-comments span");
  const before = (await count.count()) ? Number(await count.textContent()) : 0;
  await card.locator(".msg-comments").click();
  await post(panel.locator(`section[aria-label='Comments on message #${seq}']`), `${stamp}: on message #${seq}`);
  await page.waitForFunction(
    ([sel, n]) => document.querySelector(sel)?.textContent === String(n),
    [`#msg-${seq} .msg-comments span`, before + 1],
    { timeout: 10000 },
  );
  await page.screenshot({ path: path.join(OUT, "transcript-comments-light-1280.png") });

  // From the top of the page, the thread's #<seq> link scrolls to the message and focuses it.
  await page.evaluate(() => window.scrollTo(0, 0));
  await panel.getByRole("link", { name: `Go to message #${seq}` }).click();
  await page.waitForURL(new RegExp(`#msg-${seq}$`), { timeout: 10000 });
  await page.waitForFunction((n) => document.activeElement?.closest("[id^=msg-]")?.id === `msg-${n}`, seq, { timeout: 10000 });
  const box = await page.locator(`#msg-${seq}`).boundingBox();
  if (!box || box.y + box.height < 0 || box.y > page.viewportSize().height) {
    throw new Error(`jump to #${seq} left it off screen`);
  }

  // In the model chat the channel post's thread says where it is, and its link switches view.
  await page.goto(`${BASE}/samples/${s}?branch=branch-1&kind=chat`);
  await settle(page, "#transcript-comments .thread");
  await panel.getByText("in channel posts").first().waitFor({ timeout: 10000 });
  await panel.getByRole("link", { name: `Go to message #${seq}` }).click();
  await page.waitForURL(new RegExp(`kind=channel.*#msg-${seq}$`), { timeout: 10000 });
  await page.waitForSelector(`#msg-${seq} .msg-highlight`, { timeout: 10000 });
  timings.comments = Date.now() - t0;
}

// The model chat of the rollback l1 sample: auditor events sit at their revision between the chat
// messages, not all above them.
async function chatOrder(page, ids) {
  await page.goto(`${BASE}/samples/${ids.rollSample}?branch=branch-1&kind=chat`);
  await settle(page, "[id^=msg-]");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(400);
  const rows = await page.$$eval(".vlist .vrow", (els) =>
    els
      .map((el) => [Number(el.dataset.index), el.id ? "m" : "e"])
      .sort((a, b) => a[0] - b[0])
      .map(([, type]) => type)
      .join(""),
  );
  if (rows.indexOf("m") < 0 || rows.lastIndexOf("e") < rows.indexOf("m")) {
    throw new Error(`model chat lists the auditor events above the chat (rows: ${rows})`);
  }
  await page.screenshot({ path: path.join(OUT, "transcript-chat-order-light-1280.png") });
}

// A swarm sample: the Agent picker switches between the whole chat and each member's own conversation
// (the answer member starred), the panels draw tables, a store value loads on click; an Inspect run's grid
// is Task x Model.
async function swarm(page, ids) {
  await page.goto(`${BASE}/samples/${ids.swarmSample}`);
  await settle(page, "[id^=msg-]");
  const picker = page.locator(".agent-picker");
  const pills = (await picker.locator(".agent-pill").allInnerTexts()).map((t) => t.split("\n")[0].trim());
  if (pills.join(",") !== "All (chat),react-1,react-2,react-3") throw new Error(`agent picker shows ${pills.join(", ")}`);
  if (!(await picker.locator(".agent-pill", { hasText: "react-2" }).locator(".answer-mark").count())) {
    throw new Error("the answer member is not starred");
  }
  for (const member of ["react-1", "react-3"]) {
    await picker.locator(".agent-pill", { hasText: member }).click();
    await page.waitForURL(new RegExp(`kind=agent&agent=${member}`), { timeout: 10000 });
    await page.locator(".branch-strip", { hasText: `${member}'s own conversation` }).waitFor({ timeout: 10000 });
    await settle(page, "[id^=msg-]");
    const checked = await picker.locator("[aria-checked=true]").innerText();
    if (!checked.startsWith(member)) throw new Error(`picked ${member}, ${checked} is checked`);
  }
  await page.screenshot({ path: path.join(OUT, "transcript-swarm-agent-light-1280.png"), fullPage: true });
  await picker.locator(".agent-pill", { hasText: "All (chat)" }).click();
  await page.waitForURL(/kind=chat/, { timeout: 10000 });
  await settle(page, "[id^=msg-]");

  const panels = page.locator("details.panel-block");
  if ((await panels.count()) !== 2) throw new Error(`expected the ledger and metrics panels, got ${await panels.count()}`);
  await panels.first().locator(".panel-table").first().waitFor({ timeout: 10000 });
  const store = page.locator("details.store-block");
  await store.locator("summary").click();
  await store.getByRole("button", { name: /inspect_swarm:ledger/ }).click();
  await store.locator(".store-value .json-node").first().waitFor({ timeout: 10000 });
  await store.screenshot({ path: path.join(OUT, "store-value-light-1280.png") });

  await page.goto(`${BASE}/runs/${ids.inspect}`);
  await settle(page, ".grid-table");
  const corner = (await page.locator(".grid-corner").innerText()).replace(/\s+/g, " ").trim();
  if (corner !== "Task × Model") throw new Error(`Inspect run grid is labelled ${corner}`);

  // The project's own grid (settings.grid) replaces the layout's on every run of the project.
  const patchGrid = async (grid) => {
    const r = await page.context().request.patch(`${BASE}/api/projects/${ids.project}`, { data: { settings: { grid } }, headers: { Origin: BASE } });
    if (!r.ok()) throw new Error(`PATCH settings.grid -> ${r.status()}`);
  };
  await patchGrid({ rows: "model", cols: "task" });
  try {
    await page.reload();
    await settle(page, ".grid-table");
    const custom = (await page.locator(".grid-corner").innerText()).replace(/\s+/g, " ").trim();
    if (custom !== "Model × Task") throw new Error(`with settings.grid the Inspect run grid is labelled ${custom}`);
    const rows = await page.locator(".grid-table tbody th").allInnerTexts();
    if (!rows.length || !rows.every((row) => row.includes("/"))) throw new Error(`the grid's rows are not full model names: ${rows.join(", ")}`);
  } finally {
    await patchGrid(null);
  }
}

// Phones: the samples grid wraps scenario names between segments, never mid-word, and the page does not
// scroll sideways; the transcript's comments open as a sheet, from the toolbar and from a message.
async function phone(page, ids, timings, name) {
  await page.goto(`${BASE}/runs/${ids.mock}`);
  await settle(page, ".grid-table");
  const broken = await brokenWords(page, ".grid-table th");
  if (broken.length) throw new Error(`samples grid breaks mid-word: ${broken.join(", ")}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`run page scrolls sideways by ${wide}px`);

  await page.goto(`${BASE}/samples/${ids.rollSample}?branch=branch-1`);
  await settle(page, "[id^=msg-]");
  const sheet = page.locator("dialog.comment-sheet");
  await page.getByRole("button", { name: /^Comments/ }).click();
  await sheet.locator(".thread").first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(OUT, `transcript-comments-sheet-${name}.png`) });
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden", timeout: 10000 });

  const card = page.locator(".vrow[id^=msg-]").first();
  const seq = Number((await card.getAttribute("id")).slice("msg-".length));
  await card.locator(".msg-comments").click();
  const thread = sheet.locator(`section[aria-label='Comments on message #${seq}']`);
  await thread.locator("textarea").waitFor({ timeout: 10000 });
  await sheet.getByRole("button", { name: "Close" }).click();
  await sheet.waitFor({ state: "hidden", timeout: 10000 });

  // The swarm transcript's picker wraps instead of pushing the page sideways.
  await page.goto(`${BASE}/samples/${ids.swarmSample}`);
  await settle(page, ".agent-picker");
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (sideways > 0) throw new Error(`swarm transcript scrolls sideways by ${sideways}px`);

  // The side blocks sit two to a row while closed; an opened one takes the whole row, so the swarm ledger's
  // tables fit and the store keys do not break mid-word.
  for (const block of [page.locator("details.panel-block").first(), page.locator("details.store-block")]) {
    await block.locator("summary").click();
  }
  await page.locator("details.panel-block[open] .panel-table").first().waitFor({ timeout: 10000 });
  const fit = await page.evaluate(() => {
    const side = document.querySelector(".transcript-side").getBoundingClientRect().width;
    const open = [...document.querySelectorAll(".transcript-side > details[open]")];
    return {
      narrow: open.filter((d) => d.getBoundingClientRect().width < side - 1).map((d) => d.querySelector("summary").textContent),
      clipped: [...document.querySelectorAll(".transcript-side > details[open] .panel-table-wrap")].filter((w) => w.scrollWidth > w.clientWidth + 1).length,
    };
  });
  if (fit.narrow.length) throw new Error(`open side blocks share their row: ${fit.narrow.join(", ")}`);
  if (fit.clipped) throw new Error(`${fit.clipped} panel table(s) do not fit an open block`);
  const keys = await brokenWords(page, ".store-key .mono");
  if (keys.length) throw new Error(`store keys break mid-word: ${keys.join(", ")}`);
  await page.screenshot({ path: path.join(OUT, `swarm-side-blocks-${name}.png`), fullPage: true });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const timings = {};
  const setup = await browser.newContext();
  await login(setup);
  const ids = await discover(setup);
  await secondProject(setup);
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
    // interactions() signs out, so it goes last
    const checks = {
      "light-1280": [switcher, comments, chatOrder, swarm, highlightFlow, notificationFlow, savedSearchFlow, tagsFlow, requestFlow, interactions],
      "dark-1280": [highlightFlow, notificationFlow],
      "light-390": [switcher, phoneProjects, phone, highlightFlow, notificationFlow, savedSearchFlow, requestFlow],
      "dark-390": [switcher, phone, highlightFlow, notificationFlow, tagsFlow],
    };
    for (const check of checks[name] ?? []) {
      try {
        await check(page, ids, timings, name);
      } catch (err) {
        const waiting = err.message.split("\n").find((line) => line.includes("waiting for"));
        problems.push(`${check.name}@${name}: ${err.message.split("\n")[0]}${waiting ? ` (${waiting.trim()})` : ""}`);
        await page.screenshot({ path: path.join(OUT, `${check.name}-failure-${name}.png`) });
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
