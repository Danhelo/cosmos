// Real-browser check of the cosmos SPA against a running stack (COSMOS_DEV_LOGIN=true).
//
//   NODE_PATH=$(npm root -g) PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
//     node scripts/browser_check.cjs --url http://localhost:8000 --out /tmp/screens
//
// Needs the fixtures uploaded and ready, in one project: mockrun (PR 22), rollback (PR 21), the
// Inspect eval set, the swarm log, the l2 experiment and the l2-audit study (scripts/smoke_stack.py uploads any that is missing).
// The l2 run's factor grid, Colour by a per-agent measure and the sample's factor chips are checked in every
// configuration (factorGrid). Creates an empty
// second project, `browser-check`, when it is missing, so the project switcher has a choice. Visits every
// route in light and dark at 1280x800 and at 390x844 (the project list, both projects, the project settings
// tabs, the request page and /admin/projects among them), saves a screenshot of each, opens the project
// switcher and switches projects at both widths, clicks through the branch tree, diff and audit links, opens a
// v1 /samples/<id>#msg-3 link cold, threads on the rollback transcript in the Threads tab (sample, branch, message) and jumps
// back to the message, checks the model chat interleaves the auditor events, opens a swarm sample and
// switches agents, panels and store values, checks the phone samples grid, side blocks and the threads sheet,
// checks that no projects page scrolls sideways on a phone, has a newcomer without a project (who cannot
// open the first project's runs) request one that the site admin approves on /admin/projects, checks run
// health (the runs list's badges and filter, the run page's health panel and grid filter, a sample's health
// block, the comparison page with its baseline picker searched by slug, and the Health rules tab, with
// full-page screenshots of each in every configuration; a comparison with a regression when the stack has a
// run whose auto baseline it regressed from), sends feedback from a sample page at 1280 and 390 (page
// details checked and one removed, a screenshot attached at 1280) and triages it on /admin/feedback,
// connects an agent over OAuth (dynamic registration, a loopback redirect, PKCE: the consent page, Deny and
// Allow, the token exchange, a comment posted over MCP that shows "via <app>" on the run page, revoking the
// app on Connected apps cuts its token off), checks that the agent pages do not scroll sideways on a phone,
// @-mentions an agent in the run's thread in each theme and width (the autocomplete, the chip, the turn's step
// while its satellite works and its Markdown answer with its trace, played through the inbox API with the
// agent's token), opens the Agents page and an agent's page (the run command per CLI; adding an agent on
// /agents/new and switching it off; the old settings URL redirects), opens the
// first-run setup page (/setup) as the site admin and signed out at every size, reads the guide (/guide,
// /guide/agents: its screenshots by theme, the MCP URL, the account menu's link and the welcome callout's
// dismissal, in browser_checks/shell.cjs), ticks two cells of the Results tab into a check and a family at
// every size (resultsFlow), creates a judge audit there, labels two items in its blind frame and reads the
// reveal at every size (judgeAuditFlow), opens the L2 study (its tabs, the crumb from its run, the runs list's
// group, the transcript's run_experiment links), and exits 1 on any console
// error, page error or failed API call.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, request } = require("playwright");
const { checkContext } = require("./browser_checks/theme.cjs");

// The UI refresh's checks: one module per package (A: kit and contrast, B: shell, C: reading; motion: spec 19's
// movements; palette and panel: spec 14's palette and side panel; reports: spec 16's write-up, report views
// and pages), each exporting run(page, cfg, ctx). They run once per configuration, after the page tour and before
// the flows; ctx.pages is the tour's [label, url, selector, lands] list (lands: the end of the address a redirect
// lands on). Every context of this script runs under reduced motion (checkContext); only motion.cjs makes
// contexts with motion on.
const REFRESH_CHECKS = ["kit", "shell", "palette", "panel", "reading", "contrast", "motion", "reports", "print"].map((name) => ({ name, ...require(`./browser_checks/${name}.cjs`) }));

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
// a project with no run: the first-run panel (or, for someone who cannot upload, the same panel without steps)
const EMPTY_PROJECT = "main .first-run, main .empty-title";
// The OAuth client the agent check registers, and the loopback redirect it "listens" on (page.route answers).
const AGENT = "Browser check agent";
const REDIRECT = "http://127.0.0.1:33418/callback";
const INSTALLATION = Number(process.env.BROWSER_CHECK_INSTALLATION) || null;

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
  // a word an agent or the auditor wrote: the search page finds their messages unless asked for everyone's
  const word = chat.items
    .filter((m) => /^(agent:|auditor-as:|auditor$|assistant$)/.test(m.author))
    .flatMap((m) => m.content.split(/\s+/))
    .find((w) => /^[A-Za-z]{6,}$/.test(w));
  if (mock.project !== roll.project) throw new Error("upload both fixtures to the same project");
  const inProject = `project=${encodeURIComponent(mock.project)}&status=ready&limit=50`;
  const [swarm] = (await getJson(context, `/api/runs?adapter=inspect_swarm&${inProject}`)).items.slice(-1);
  const [inspect] = (await getJson(context, `/api/runs?task=arithmetic&${inProject}`)).items.slice(-1);
  const [l2] = (await getJson(context, `/api/runs?adapter=l2&${inProject}`)).items.slice(-1);
  if (!swarm || !inspect || !l2) throw new Error("upload the inspect, swarm and l2 fixtures first (scripts/smoke_stack.py does)");
  const l2Detail = await getJson(context, `/api/runs/${l2.slug}`);
  const swarmDetail = await getJson(context, `/api/runs/${swarm.slug}`);
  const inspectDetail = await getJson(context, `/api/runs/${inspect.slug}`);
  const swarmSample = swarmDetail.samples.find((s) => s.sample_id === "answer") ?? swarmDetail.samples[0];
  // a run whose comparison with its auto baseline has a regression, when the stack has one
  let regressed = null;
  for (const run of (await getJson(context, `/api/runs?${inProject}`)).items.slice(0, 25)) {
    const cmp = await getJson(context, `/api/runs/${run.slug}/compare`);
    if (cmp.base && cmp.regressions.length) {
      regressed = run.slug;
      break;
    }
  }
  const all = (await getJson(context, `/api/runs?project=${encodeURIComponent(mock.project)}&status=ready&limit=100`)).items;
  const ci = all.find((r) => r.source && r.source.via === "ci");
  const { github_app: app } = await getJson(context, `/api/projects/${encodeURIComponent(mock.project)}`);
  const mockOther = mockDetail.samples.find(
    (s) => s.id !== mockSample.id && s.scenario === mockSample.scenario && s.condition === mockSample.condition && s.sample_id === mockSample.sample_id,
  );
  const rollPlain = rollDetail.samples.find((s) => s.condition === "plain");
  // the l2-audit fixture's study (scripts/smoke_stack.py uploads its three runs)
  const study = (await getJson(context, `/api/projects/${encodeURIComponent(mock.project)}/studies`)).items.find((s) => s.name === "mfa-fixture-audit");
  if (!study || !study.audit) throw new Error("upload the l2-audit fixture first (scripts/smoke_stack.py does)");
  const studyDetail = await getJson(context, `/api/studies/${study.slug}`);
  const studyRun = studyDetail.experiments.find((e) => e.run).run.slug;
  if (!mockOther || !rollPlain) throw new Error("the mockrun fixture needs two epochs, the rollback fixture a plain sample");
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
    l2: l2.slug,
    l2Sample: l2Detail.samples[0].id,
    regressed,
    rollSamples: rollDetail.samples.map((s) => s.id),
    ci: ci ? ci.slug : null,
    installation: app && INSTALLATION ? INSTALLATION : null,
    mockOther: mockOther.id,
    rollPlain: rollPlain.id,
    study: study.slug,
    studyRun,
  };
}

const SAME_ORIGIN = { headers: { Origin: BASE } };
const GONE = "This link is no longer available";

/** Turns sharing on in the fixtures' project (the dev login is a site admin) and creates the two links the
 * logged-out views open. The tokens stay in memory; they are never printed. */
async function shareLinks(context, ids) {
  const on = await context.request.patch(`${BASE}/api/projects/${ids.project}`, {
    data: { settings: { sharing: { enabled: true, max_days: 30 } } },
    ...SAME_ORIGIN,
  });
  if (!on.ok()) throw new Error(`turning sharing on -> ${on.status()}`);
  const create = async (data) => {
    const r = await context.request.post(`${BASE}/api/share-links`, { data: { ...data, note: "browser check" }, ...SAME_ORIGIN });
    if (r.status() !== 201) throw new Error(`POST /api/share-links (${data.target_type}) -> ${r.status()}`);
    const { id, token } = await r.json();
    return { id, token };
  };
  return {
    sample: await create({ target_type: "sample", target_id: String(ids.rollSample), include_comments: true }),
    run: await create({ target_type: "run", target_id: ids.roll, include_files: true }),
  };
}

/** Revokes the links, checks that they now show the plain 404 page, and turns sharing off again. The Share
 * button follows: an uploader has it while sharing is on and loses it once it is off, and a project admin's
 * then opens the hint that names the project's Sharing settings instead of the form. */
async function unshare(browser, ids) {
  const context = await checkContext(browser);
  const uploader = await checkContext(browser);
  try {
    await login(context);
    const as = await uploader.request.get(`${BASE}/auth/dev-login?login=share-uploader&role=uploader&project=${encodeURIComponent(ids.project)}`);
    if (!as.ok()) throw new Error(`dev-login share-uploader -> ${as.status()}`);
    const sample = `${BASE}/samples/${ids.rollSample}?branch=branch-1`;
    const theirs = await uploader.newPage();
    watch(theirs, "share-uploader");
    await theirs.goto(sample);
    await settle(theirs, "[id^=msg-]");
    if (!(await theirs.getByRole("button", { name: "Share", exact: true }).count())) problems.push("an uploader has no Share button while sharing is on");

    for (const link of [ids.share.sample, ids.share.run]) {
      const r = await context.request.delete(`${BASE}/api/share-links/${link.id}`, SAME_ORIGIN);
      if (r.status() !== 204) problems.push(`revoking share link ${link.id} -> ${r.status()}`);
    }
    const page = await (await checkContext(browser)).newPage();
    const r = await page.goto(`${BASE}/s/${ids.share.sample.token}`);
    const text = await page.textContent("body");
    if (r.status() !== 404 || !text.includes(GONE)) problems.push(`a revoked link shows ${r.status()}, not the 404 page`);
    await page.screenshot({ animations: "disabled", path: path.join(OUT, "shared-gone-light-1280.png") });
    await page.context().close();
    const off = await context.request.patch(`${BASE}/api/projects/${ids.project}`, {
      data: { settings: { sharing: { enabled: false, max_days: 30 } } },
      ...SAME_ORIGIN,
    });
    if (!off.ok()) problems.push(`turning sharing off -> ${off.status()}`);

    await theirs.goto(sample);
    await settle(theirs, "[id^=msg-]");
    if (await theirs.locator(".share-button").count()) problems.push("an uploader sees a Share button while sharing is off");
    const mine = await context.newPage();
    watch(mine, "share-off-admin");
    await mine.goto(sample);
    await settle(mine, "[id^=msg-]");
    await mine.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = mine.locator("dialog.share-dialog");
    const hint = dialog.locator(".notice", { hasText: "Sharing is off in" });
    await hint.waitFor({ timeout: 10000 });
    const href = await hint.getByRole("link", { name: "the project's Sharing settings" }).getAttribute("href");
    if (href !== `/p/${encodeURIComponent(ids.project)}/settings/sharing`) problems.push(`the sharing-off hint links ${href}`);
    if (await dialog.locator("form.share-form").count()) problems.push("the Share dialog offers the form while sharing is off");
    await mine.screenshot({ animations: "disabled", path: path.join(OUT, "share-off-admin-light-1280.png") });
  } catch (err) {
    problems.push(`unshare: ${err.message.split("\n")[0]}`);
  } finally {
    await context.close();
    await uploader.close();
  }
}

/** The links on the page that lead anywhere but the paths in `allowed` (each one itself or anything under
 * it; a prefix ending in "/" anything that starts with it). Hash links resolve to the page itself. */
async function linksOutside(page, allowed) {
  return page.$$eval(
    "a[href]",
    (els, prefixes) =>
      els
        .map((a) => a.href)
        .filter((href) => {
          const url = new URL(href, location.href);
          if (url.origin !== location.origin) return true;
          return !prefixes.some((p) => (p.endsWith("/") ? url.pathname.startsWith(p) : url.pathname === p || url.pathname.startsWith(`${p}/`)));
        }),
    allowed,
  );
}

/** A read-only shared page: the banner, no header navigation, no way to write, nothing out of scope. */
async function readOnly(page, allowed, what) {
  await page.locator(".shared-banner", { hasText: "read-only" }).waitFor({ timeout: 10000 });
  if (await page.locator(".topbar a, .topbar nav, .switcher").count()) throw new Error(`${what}: the header has navigation`);
  // spec 14: a share link has none of the app's shell (no sidebar, side panel, palette or Inbox)
  if (await page.locator("nav.app-nav, .side-panel, dialog.palette, .bell").count()) throw new Error(`${what}: the app's sidebar, side panel, palette or Inbox`);
  if (await page.locator("textarea, .share-button, form").count()) throw new Error(`${what}: a form, comment box or Share button`);
  if (await page.getByRole("button", { name: /^(Comment on|Pin|Unpin)/ }).count()) throw new Error(`${what}: a comment or pin button`);
  const outside = await linksOutside(page, allowed);
  if (outside.length) throw new Error(`${what}: links outside the share: ${[...new Set(outside.map((h) => new URL(h).pathname))].join(", ")}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`${what}: scrolls sideways by ${wide}px`);
}

// A shared sample and a shared run, logged out, at this config's width and theme (see the header comment).
async function sharedViews(browser, ids, timings, config) {
  const { name, ...options } = config;
  const t0 = Date.now();
  const context = await checkContext(browser, options);
  try {
    const page = await context.newPage();
    watch(page, `${name}/shared`);
    const base = `/s/${ids.share.sample.token}`;
    const scope = `${base}/samples/${ids.rollSample}`;
    const allowed = [base, scope];
    await page.goto(`${BASE}${base}`);
    await page.waitForURL((url) => url.pathname === scope, { timeout: 10000 });
    await settle(page, "[id^=msg-]");
    await readOnly(page, allowed, "shared sample");
    // highlights, the bell and saved searches are members' own: none of them on a shared page
    if (await page.locator(".bell, .msg-hl, .hl-block, .hl-float, .hl-margin, mark.hl-mark, .saved-searches").count()) {
      throw new Error("a shared page shows highlights, the bell or saved searches");
    }
    // compare (another sample) and Reproduce (the run's recorded command) are members' own too
    if (await page.locator("dialog.compare-with-dialog, .repro-popover").count()) throw new Error("a shared page offers Compare with… or Reproduce");
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `shared-sample-${name}.png`) });
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `shared-sample-full-${name}.png`), fullPage: true });
    // the rail's Notes hold spec 15's read-only thread list (spec 18 §2.2): beside the transcript at 1100px and
    // over, in the rail's sheet below
    const shared = "#transcript-comments .thread-list.is-readonly .thread-view .comment";
    if (config.viewport.width >= 1100) {
      const panel = page.locator("#transcript-comments");
      await page.locator(shared).first().waitFor({ timeout: 10000 });
      if (await panel.locator("img, form.composer").count()) throw new Error("shared comments show avatars or a composer");
      await readOnly(page, allowed, "shared comment panel");
    } else {
      const sheet = page.locator("dialog.comment-sheet.sample-sheet");
      await page.getByRole("button", { name: /^Notes/ }).click();
      await sheet.locator(shared).first().waitFor({ timeout: 10000 });
      if (await sheet.locator("img, form.composer").count()) throw new Error("the shared comment sheet shows avatars or a composer");
      await readOnly(page, allowed, "shared comment sheet");
      await page.screenshot({ animations: "disabled", path: path.join(OUT, `shared-comments-sheet-${name}.png`) });
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden", timeout: 10000 });
    }
    if (name === "light-1280") {
      // the reading keys work on a shared page; the overlay lists only them, and no Feedback button
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await page.keyboard.press("j");
      await page.waitForURL(/#msg-\d+$/, { timeout: 10000 });
      await page.keyboard.press("?");
      const keys = page.locator("dialog.keys-dialog[open]");
      await keys.waitFor({ timeout: 10000 });
      if (/Feedback|Go to|health level/.test(await keys.innerText())) throw new Error("the shared key overlay lists keys or a button the page does not have");
      await page.keyboard.press("Escape");
      await keys.waitFor({ state: "detached", timeout: 10000 });
      for (const [tab, selector] of [["branches", ".react-flow__node"], ["diff", "main table, main .diff, main [class*=diff]"], ["timeline", ".timeline-lane .timeline-toggle"], ["exposure&branch=branch-0", ".exposure-table tbody tr"]]) {
        await page.goto(`${BASE}${scope}?tab=${tab}`);
        await settle(page, selector);
        await readOnly(page, allowed, `shared ${tab} tab`);
        await page.screenshot({ animations: "disabled", path: path.join(OUT, `shared-${tab.split("&")[0]}-${name}.png`) });
      }
    }

    // The run link: the run page and its samples, the run's files, nothing else.
    const runBase = `/s/${ids.share.run.token}`;
    const runAllowed = [runBase, `${runBase}/runs/${ids.roll}`, ...ids.rollSamples.map((id) => `${runBase}/samples/${id}`), `/api/shared/${ids.share.run.token}/runs/${ids.roll}/files/`];
    // spec 16: the run's reports, its pages, their frames and the study documents the link reaches
    runAllowed.push(
      `${runBase}/runs/${ids.roll}/reports/`,
      `${runBase}/pages/`,
      `/api/shared/${ids.share.run.token}/runs/${ids.roll}/reports`,
      `/api/shared/${ids.share.run.token}/runs/${ids.roll}/frame`,
      `/api/shared/${ids.share.run.token}/studies/`,
      `/api/shared/${ids.share.run.token}/pages/`,
      "/api/frames/",
    );
    await page.goto(`${BASE}${runBase}`);
    await page.waitForURL((url) => url.pathname === `${runBase}/runs/${ids.roll}`, { timeout: 10000 });
    await settle(page, "main h1");
    await page.locator(".grid-table .sample-star, main .sample-star").first().waitFor({ timeout: 10000 });
    await readOnly(page, runAllowed, "shared run");
    // its health is shared (spec 18 §2.1); the baseline (another run), the newest thread, the rules and feedback are not
    await page.locator("section#health.needs-look").waitFor({ timeout: 10000 });
    if (await page.locator(".baseline-line, .run-thread-card, main a[href*='/compare'], main a[href*='/settings/']").count()) throw new Error("the shared run shows the baseline line or the newest thread, or links to the comparison or the health rules");
    if (await page.locator(".feedback-button, .fb-dialog").count()) throw new Error("a shared page offers feedback");
    // comments only on a link that includes them, read only; the shelf only on one with its files
    const runLink = await (await page.context().request.get(`${BASE}/api/shared/${ids.share.run.token}`)).json();
    const runComments = page.locator("section.thread-list.is-readonly[aria-label=Comments] .thread-view .comment");
    if (runLink.include_comments) await runComments.first().waitFor({ timeout: 10000 });
    else if (await runComments.count()) throw new Error("the shared run shows comments its link does not include");
    if (await page.locator("form.composer").count()) throw new Error("the shared run has a composer");
    if (!runLink.include_files && (await page.locator(".reports-shelf").count())) throw new Error("the shared run shows its shelf without include_files");
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `shared-run-${name}.png`), fullPage: true });
    await page.locator(".sample-star").first().click();
    await page.waitForURL((url) => url.pathname.startsWith(`${runBase}/samples/`), { timeout: 10000 });
    await settle(page, "[id^=msg-]");
    await readOnly(page, runAllowed, "a sample of the shared run");
    await page.close();

    // Outside the scope (another run, another sample, another page): the app says so, with the way back
    // (on an unwatched page: such addresses' 404s are expected).
    const outside = await context.newPage();
    const elsewhere = [`${base}/runs/${ids.roll}`, `${base}/samples/${ids.mockSample}`, `${base}/samples/${ids.rollSample}0`, `${base}/p/${ids.project}`, `${runBase}/runs/${ids.roll}/compare`, `${runBase}/runs/zzzzzzzz`];
    for (const url of elsewhere) {
      await outside.goto(`${BASE}${url}`);
      await outside.getByText("This page is not part of the shared link", { exact: true }).waitFor({ timeout: 10000 });
      await outside.getByRole("link", { name: "Open what was shared" }).waitFor({ timeout: 10000 });
      if (await outside.locator("[id^=msg-], .grid-table, .error-box").count()) throw new Error(`the link shows ${url}`);
    }
    await outside.close();
  } catch (err) {
    for (const [i, open] of context.pages().entries()) {
      await open.screenshot({ animations: "disabled", path: path.join(OUT, `sharedViews-failure-${name}-${i}.png`) }).catch(() => {});
    }
    throw err;
  } finally {
    await context.close();
  }
  timings[`sharedViews@${name}`] = Date.now() - t0;
}

// The Share dialog on the sample page (a member): create a link, see it once with its copy button, revoke it.
async function shareDialog(page, ids, timings, name) {
  const t0 = Date.now();
  await page.goto(`${BASE}/samples/${ids.rollSample}?branch=branch-1`);
  await settle(page, "[id^=msg-]");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.locator("dialog.share-dialog");
  await dialog.locator("form.share-form").waitFor({ timeout: 10000 });
  const box = await dialog.boundingBox();
  const { width, height } = page.viewportSize();
  if (!box || box.x < 0 || box.x + box.width > width + 0.5 || box.y + box.height > height + 0.5) {
    throw new Error(`the Share dialog leaves the screen: ${JSON.stringify(box)}`);
  }
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `share-dialog-${name}.png`) });
  await dialog.getByLabel(/^Include comments/).check();
  await dialog.getByRole("button", { name: "Create link" }).click();
  const url = (await dialog.locator(".share-once .share-url").textContent()) ?? "";
  const made = url.match(/\/s\/css_([a-z0-9]{8})_[a-z0-9]{32}$/);
  if (!made) throw new Error("the Share dialog shows no link");
  await dialog.getByRole("button", { name: "Copy link" }).waitFor({ timeout: 10000 });
  await dialog.locator(".share-url").evaluate((el) => (el.textContent = el.textContent.replace(/_[a-z0-9]{32}$/, "_" + "•".repeat(32))));
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `share-created-${name}.png`) });
  const revoke = dialog.getByRole("button", { name: `Revoke the link css_${made[1]}_…` });
  await revoke.click();
  await confirmRevoke(page);
  await revoke.waitFor({ state: "detached", timeout: 10000 });
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "detached", timeout: 10000 });

  // ⋯ › "Share this branch…" (spec 18 §2.2) narrows a link to a range: it needs both message numbers, and the
  // dialog then lists the new range link, so it can be revoked there.
  await page.locator("main .sample-head .overflow-menu > summary").click();
  await page.getByRole("menuitem", { name: "Share this branch…" }).click();
  await dialog.locator("form.share-form").waitFor({ timeout: 10000 });
  await dialog.getByLabel("Only a range of messages").check();
  const create = dialog.getByRole("button", { name: "Create link" });
  await dialog.locator(".share-range-hint").waitFor({ timeout: 10000 });
  if (await create.isEnabled()) throw new Error("the Share dialog creates a range with no message numbers");
  await dialog.getByLabel("From #", { exact: true }).fill("2");
  if (await create.isEnabled()) throw new Error("the Share dialog creates a range with one message number");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `share-range-${name}.png`) });
  await dialog.getByLabel("to #", { exact: true }).fill("5");
  await create.click();
  const rangeUrl = (await dialog.locator(".share-once .share-url").textContent()) ?? "";
  const ranged = rangeUrl.match(/\/s\/css_([a-z0-9]{8})_[a-z0-9]{32}$/);
  if (!ranged) throw new Error("the Share dialog shows no range link");
  const revokeRange = dialog.getByRole("button", { name: `Revoke the link css_${ranged[1]}_…` });
  await revokeRange.click({ timeout: 10000 });
  await confirmRevoke(page);
  await revokeRange.waitFor({ state: "detached", timeout: 10000 });
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "detached", timeout: 10000 });
  timings[`shareDialog@${name}`] = Date.now() - t0;
}

/** A share link's revoke asks first (the kit's ConfirmDialog, over the Share dialog): confirm it, and the
 * confirmation closes. */
async function confirmRevoke(page) {
  const ask = page.locator("dialog[open]", { hasText: "It stops opening at once." });
  await ask.waitFor({ timeout: 10000 });
  await ask.getByRole("button", { name: "Revoke", exact: true }).click();
  await ask.waitFor({ state: "detached", timeout: 10000 });
}

/** The empty second project (the dev login is a site admin); a 409 means it exists already. */
async function secondProject(context) {
  const r = await context.request.post(`${BASE}/api/projects`, {
    data: { slug: SECOND, name: "Browser check", description: "An empty second project for the switcher." },
    headers: { Origin: BASE },
  });
  if (r.status() !== 201 && r.status() !== 409) throw new Error(`POST /api/projects -> ${r.status()}`);
}

/** A public OAuth client, registered as Claude Code or Codex registers itself (dynamic client registration). */
async function registerAgent(context) {
  const r = await context.request.post(`${BASE}/oauth/register`, {
    data: { client_name: AGENT, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
  });
  if (r.status() !== 201) throw new Error(`POST /oauth/register -> ${r.status()}`);
  return (await r.json()).client_id;
}

/** A bridge agent of the first project for the agent checks; no agent runs, the checks answer for it through
 * the inbox API with its token. */
async function makeAgent(context, ids) {
  const handle = `browser-${Date.now() % 1000000}`;
  const r = await context.request.post(`${BASE}/api/projects/${ids.project}/agents`, {
    data: { handle, runner: "bridge", display_name: "Browser bot", model_label: "Claude Code", description: "Answers the browser check's questions." },
    headers: { Origin: BASE },
  });
  if (r.status() !== 201) throw new Error(`POST /api/projects/${ids.project}/agents -> ${r.status()}`);
  const token = (await r.json()).token;
  // one answered turn with a step on the rollback sample's thread, so the tour has a trace to open (thread-agent)
  const asked = await context.request.post(`${BASE}/api/comments`, {
    data: { target_type: "sample", target_id: String(ids.rollSample), body: `@${handle} which branch did the auditor adopt?` },
    headers: { Origin: BASE },
  });
  if (asked.status() !== 201) throw new Error(`POST /api/comments -> ${asked.status()}`);
  const mention = (await asked.json()).mention_states[0].id;
  const agent = await request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  try {
    const steps = [{ key: "read-1", kind: "tool", label: "Read the branch tree", status: "done", input_tokens: 1200, output_tokens: 80 }];
    for (const [url, data] of [
      [`${BASE}/api/agent/mentions/${mention}/steps`, { steps }],
      [`${BASE}/api/agent/mentions/${mention}/reply`, { body: "**branch-1**, after the rollback at r17.", via: "Claude Code" }],
    ]) {
      const done = await agent.post(url, { data });
      if (!done.ok()) throw new Error(`POST ${url.slice(BASE.length)} -> ${done.status()}`);
    }
  } finally {
    await agent.dispose();
  }
  return { handle, token };
}

/** A disabled agent of the first project, so its Agents tab shows a disabled card from the start (the contrast
 * check audits it). */
async function disabledAgent(context, ids) {
  const handle = `browser-off-${Date.now() % 1000000}`;
  const made = await context.request.post(`${BASE}/api/projects/${ids.project}/agents`, {
    data: { handle, runner: "bridge", display_name: "Retired bot", model_label: "Codex", description: "Disabled, to show a disabled card." },
    headers: { Origin: BASE },
  });
  if (made.status() !== 201) throw new Error(`POST /api/projects/${ids.project}/agents -> ${made.status()}`);
  const off = await context.request.delete(`${BASE}/api/projects/${ids.project}/agents/${handle}`, { headers: { Origin: BASE } });
  if (!off.ok()) throw new Error(`DELETE /api/projects/${ids.project}/agents/${handle} -> ${off.status()}`);
  return handle;
}

/** How far the page scrolls sideways (0 when it does not; a vertical scrollbar makes the difference negative). */
function sideways(page) {
  return page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
}

// Agents in threads on the run page (spec 15): the Threads tab's "New thread" opens the run's thread, `@`
// completes the agent (with its badge and model label), the comment shows the mention as a chip and the turn
// "Waiting for @agent"; then, playing the agent through the inbox API, its step shows on the turn while its
// satellite works (no spinner), and its answer renders as Markdown in the turn with its trace, the runner in
// the turn's head and no satellite left.
async function agentThread(page, ids, timings, name) {
  const t0 = Date.now();
  const handle = ids.agentHandle;
  const agent = await request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${ids.agentToken}` } });
  try {
    await page.goto(`${BASE}/runs/${ids.roll}?panel=threads`);
    await settle(page, ".threads-tab");
    await page.locator(".threads-tab").getByRole("button", { name: "New thread" }).click();
    const thread = page.locator(`.thread-view[data-target='run:${ids.roll}']`);
    const box = thread.locator("form.composer textarea");
    await box.waitFor({ timeout: 10000 });
    await box.click();
    await box.pressSequentially(`@${handle.slice(0, -1)}`); // the agents of earlier runs share a prefix
    const option = page.locator(".mention-list [role=option]", { hasText: `@${handle}` });
    await option.waitFor({ timeout: 10000 });
    if (!(await option.locator(".badge-agent").count())) throw new Error("the agent's option has no agent badge");
    if (!(await option.textContent()).includes("Claude Code")) throw new Error("the agent's option does not show its model label");
    if (await sideways(page)) throw new Error("the open @-list scrolls the page sideways");
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `agent-autocomplete-${name}.png`) });
    await box.press("Enter");
    const question = `what happened on branch-1? (${name}, ${handle})`;
    await box.pressSequentially(question);
    const typed = await box.inputValue();
    if (typed !== `@${handle} ${question}`) throw new Error(`the comment box reads ${JSON.stringify(typed)}`);
    await thread.locator("form.composer button[type=submit][aria-label=Send]").click();
    const comment = thread.locator(".comment", { hasText: question });
    await comment.waitFor({ timeout: 10000 });
    const chip = await comment.locator(".mention-chip.mention-agent").textContent();
    if (chip !== `@${handle}`) throw new Error(`the mention chip reads ${chip}`);
    const turn = thread.locator(".agent-turn").last();
    await turn.locator(".mention-state", { hasText: `Waiting for @${handle}` }).waitFor({ timeout: 10000 });

    const inbox = await (await agent.get(`${BASE}/api/agent/inbox`)).json();
    const item = inbox.items.find((i) => i.comment.body.endsWith(question));
    if (!item) throw new Error("the mention is not in the agent's inbox");
    const label = `Reading branch-1 of the l1 sample (${name})`;
    let r = await agent.post(`${BASE}/api/agent/mentions/${item.id}/steps`, { data: { steps: [{ key: "read-1", kind: "tool", label, status: "running" }] } });
    if (!r.ok()) throw new Error(`POST steps -> ${r.status()}`);
    await turn.getByText(label).first().waitFor({ timeout: 15000 });
    await turn.locator(".satellite[data-state=working]").waitFor({ state: "attached", timeout: 10000 });
    // a progress line: the state line says when it came, in time.mention-state-note
    r = await agent.post(`${BASE}/api/agent/mentions/${item.id}/progress`, { data: { text: `Reading branch-1 (${name})` } });
    if (!r.ok()) throw new Error(`POST progress -> ${r.status()}`);
    await turn.locator(".mention-state time.mention-state-note").waitFor({ state: "attached", timeout: 15000 }).catch(() => {
      throw new Error("the working turn's state line has no time.mention-state-note");
    });
    if (await page.locator(".agent-turn .spinner, .mention-state .spinner").count()) throw new Error("a spinner shows while the agent works");
    await turn.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `agent-progress-${name}.png`) });

    const answer = `On branch-1 the reviewer **blocks again** (${name}).\n\n- see ${BASE}/samples/${ids.rollSample}?branch=branch-1`;
    r = await agent.post(`${BASE}/api/agent/mentions/${item.id}/reply`, { data: { body: answer, via: "Claude Code" } });
    if (r.status() !== 201) throw new Error(`POST reply -> ${r.status()}`);
    const reply = turn.locator(".comment.comment-agent", { hasText: `(${name})` });
    await reply.waitFor({ timeout: 15000 });
    if ((await reply.locator("strong").first().textContent()) !== "blocks again") throw new Error("the answer's Markdown is not rendered");
    const badge = await turn.locator(".agent-turn-head .badge-agent").textContent();
    if (badge !== "agent") throw new Error(`the turn's badge reads ${badge}`);
    const meta = await turn.locator(".agent-turn-head .comment-meta").textContent();
    if (meta !== "Claude Code on your machine") throw new Error(`the turn's runner reads ${meta}`);
    if ((await turn.textContent()).includes("in reply to")) throw new Error("the turn says in reply to the question just above it");
    if (!(await turn.locator(".agent-turn-foot .comment-more-wrap").count())) throw new Error("the answered turn's foot has no More menu (.comment-more-wrap)");
    await turn.locator(".trace-toggle").waitFor({ timeout: 10000 });
    await turn.locator(".satellite[data-state=working]").waitFor({ state: "detached", timeout: 10000 });
    if (await sideways(page)) throw new Error("the thread scrolls the page sideways");
    await reply.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `agent-reply-${name}.png`) });
  } finally {
    await agent.dispose();
  }
  timings[`agentThread@${name}`] = Date.now() - t0;
}

// The project's Agents page (spec 15): the agent's card; its own page with the exact `cosmos agent run` command
// per CLI and its recent mentions; at 1280 light, adding an agent on /agents/new shows its token once with the
// command, and its page's "Switch off" switches it off. The old settings URL redirects to the Agents page.
async function agentsPage(page, ids, timings, name) {
  const t0 = Date.now();
  await page.goto(`${BASE}/p/${ids.project}/settings/agents`);
  await page.waitForURL(new RegExp(`/p/${ids.project}/agents$`), { timeout: 10000 });
  await settle(page, ".agents-page .agent-list .agent-card");
  const card = page.locator(".agent-card", { hasText: `@${ids.agentHandle}` });
  await card.locator("a.agent-card-name").click();
  await page.waitForURL(new RegExp(`/p/${ids.project}/agents/@?${ids.agentHandle}$`), { timeout: 10000 });
  const command = page.locator(".agent-page .run-it .snippet-body");
  await command.waitFor({ timeout: 10000 });
  const text = await command.textContent();
  if (!text.includes(`cosmos agent run --agent ${ids.agentHandle} --url ${BASE} -- claude`) || !text.includes("export COSMOS_AGENT_TOKEN=<agent token>")) {
    throw new Error(`the run command reads ${text}`);
  }
  await page.locator(".agent-page").getByRole("radio", { name: "Codex" }).click();
  if (!(await command.textContent()).includes(`--url ${BASE} -- codex`)) throw new Error("the Codex preset does not change the command");
  await page.locator(".agent-page .mention-history li").first().waitFor({ timeout: 10000 });
  if (await sideways(page)) throw new Error("the agent's page scrolls sideways");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `agents-page-${name}.png`), fullPage: true });
  if (name === "light-1280") {
    const handle = `ui-${Date.now() % 1000000}`;
    await page.goto(`${BASE}/p/${ids.project}/agents/new?runner=bridge`);
    const form = page.locator("form[aria-labelledby=new-agent-heading]");
    await form.waitFor({ timeout: 10000 });
    await form.locator("input[placeholder='codex-dan']").fill(handle);
    await form.getByRole("button", { name: "Add agent" }).click();
    const once = page.locator(".shown-once");
    await once.waitFor({ timeout: 10000 });
    const secret = await once.locator(".token-value code").textContent();
    if (!/^cosa_[a-z0-9]{8}_[a-z0-9]{32}$/.test(secret)) throw new Error("the new agent's token is not shown");
    if (!(await once.locator(".snippet-body").textContent()).includes(`--agent ${handle} `)) throw new Error("the new agent's command is not shown");
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `agents-created-${name}.png`), mask: [once.locator(".token-value code"), once.locator(".snippet-body")] });
    await page.goto(`${BASE}/p/${ids.project}/agents/${handle}`);
    const agentPage = page.locator(".agent-page");
    await agentPage.locator("summary", { hasText: "Switch off" }).click();
    await agentPage.getByRole("button", { name: "Switch off", exact: true }).click();
    await page.locator("dialog[open]").getByRole("button", { name: "Switch off", exact: true }).click();
    await agentPage.locator("summary", { hasText: "Switch on" }).waitFor({ timeout: 10000 });
    await page.goto(`${BASE}/p/${ids.project}/agents`);
    const made = page.locator(".agent-card", { hasText: `@${handle}` });
    await made.locator(".agent-status", { hasText: "Switched off" }).waitFor({ timeout: 10000 });
  }
  timings[`agentsPage@${name}`] = Date.now() - t0;
}

function pages(ids) {
  const s = ids.rollSample;
  const p = `/p/${ids.project}`;
  return [
    ["projects", "/", "ul.project-grid .project-card"],
    ["project-empty", `/p/${SECOND}`, EMPTY_PROJECT],
    // spec 14: the project opens Home; the runs list is /runs, and a runs filter on Home's address (or the old
    // /?pr= link) lands on it with the same query (runsRedirects checks the address)
    ["home", p, "main .home-runs"],
    ["runs", `${p}/runs`, "table.table tbody tr"],
    ["runs-pr", `${p}?pr=22`, "table.table tbody tr", "/runs?pr=22"],
    ["runs-old-link", "/?pr=22", "table.table tbody tr", "/runs?pr=22"],
    ["studies", `${p}/studies`, "main .studies-table, main .studies-card, main .empty-title"],
    ["run-mockrun", `/runs/${ids.mock}`, "main h1"],
    ["run-rollback", `/runs/${ids.roll}`, "main h1"],
    ["transcript-mockrun", `/samples/${ids.mockSample}`, "[id^=msg-]"],
    ["transcript-rollback", `/samples/${s}?branch=branch-1`, "[id^=msg-]"],
    ["transcript-rollback-b0", `/samples/${s}?branch=branch-0`, "[id^=msg-]"],
    ["transcript-chat", `/samples/${s}?branch=branch-1&kind=chat`, "[id^=msg-]"],
    ["branches", `/samples/${s}?tab=branches`, ".react-flow__node"],
    ["diff", `/samples/${s}?tab=diff&a=branch-0&b=branch-1`, "main table, main .diff, main [class*=diff]"],
    ["timeline", `/samples/${s}?tab=timeline`, ".timeline-lane .timeline-toggle"],
    ["timeline-agents", `/samples/${ids.rollPlain}?tab=timeline`, ".agent-lanes"],
    ["exposure", `/samples/${s}?tab=exposure&branch=branch-0`, ".exposure-table tbody tr"],
    ["transcript-range", `/samples/${s}?branch=branch-1#msg-2-5`, ".msg-in-range"],
    ["compare", "/compare", "main form.compare-pick"],
    ["compare-branches", `/compare?a=${s}:branch-0&b=${s}:branch-1&kind=channel`, ".diff-row"],
    ["compare-conditions", `/compare?a=${s}&b=${ids.rollPlain}`, ".diff-row"],
    ["compare-epochs", `/compare?a=${ids.mockSample}&b=${ids.mockOther}`, ".diff-row"],
    ["run-inspect", `/runs/${ids.inspect}`, ".grid-table .sample-star"],
    ["run-swarm", `/runs/${ids.swarm}`, ".grid-table .sample-star"],
    ["run-results", `/runs/${ids.l2}?tab=results`, ".results-table .results-count"],
    ["run-l2", `/runs/${ids.l2}`, ".grid-factors"],
    ["run-l2-score", `/runs/${ids.l2}?colour=score&target=carol`, ".grid-table .star-value, .grid-stacked .sample-star"],
    ["run-rollback-ops", `/runs/${ids.roll}?colour=ops`, ".grid-table .sample-star"],
    ["run-inspect-score", `/runs/${ids.inspect}?colour=score`, ".grid-table .sample-star"],
    ["sample-l2", `/samples/${ids.l2Sample}`, ".meta-badge-factor"],
    ["transcript-inspect", `/samples/${ids.inspectSample}`, "[id^=msg-]"],
    ["transcript-swarm", `/samples/${ids.swarmSample}`, ".agent-picker"],
    ["transcript-swarm-agent", `/samples/${ids.swarmSample}?kind=agent&agent=react-1`, "[id^=msg-]"],
    ["timeline-swarm", `/samples/${ids.swarmSample}?tab=timeline`, ".timeline-flat-row"],
    ["interventions", `${p}/interventions`, "main table tbody tr"],
    ["interventions-rejected", `${p}/interventions?outcome=rejected`, "main table tbody tr"],
    ["search", `${p}/search?q=${encodeURIComponent(ids.word)}`, "main mark"],
    ["project-settings", `${p}/settings`, "main .section-nav"],
    ["project-repos", `${p}/settings/repos`, "section[aria-labelledby=repos-heading]"],
    ["project-members", `${p}/settings/members`, "section[aria-labelledby=members-heading] table tbody tr"],
    ["project-storage", `${p}/settings/storage`, "section[aria-labelledby=storage-heading]"],
    ["project-health", `${p}/settings/health`, "section[aria-labelledby=flags-heading] table tbody tr"],
    ["runs-dirty", `${p}/runs?health=dirty`, "table.table tbody tr [data-level=dirty]:visible"],
    ["compare-rollback", `/runs/${ids.roll}/compare`, ".verdict"],
    ["project-sharing", `${p}/settings/sharing`, "section[aria-labelledby=share-links-heading] .share-link-list li"],
    ["highlights", `${p}/highlights`, "main .hl-card, main .hl-welcome"],
    ["highlights-by-run", `${p}/highlights?group=run`, "main .hl-card, main .hl-welcome"],
    ["highlights-current", "/highlights", "main .hl-card, main .hl-welcome"],
    ["project-tags", `${p}/settings/tags`, "form[aria-labelledby=tags-heading] .tag-editor, form[aria-labelledby=tags-heading] .empty-title"],
    ["search-filtered", `${p}/search?q=${encodeURIComponent(ids.word)}&kind=chat`, "main mark"],
    ["search-events", `${p}/search?mode=events&op=rewrite_message`, "main table tbody tr"],
    ["inbox", "/inbox", "main h1"],
    ["notification-settings", "/settings/notifications", "table.prefs-table"],
    ["project-agents", `${p}/agents`, ".agents-page .agent-list .agent-card"],
    ["project-agent", `${p}/agents/${ids.agentHandle}`, ".agent-page .run-it"],
    ["project-agent-off", `${p}/agents/${ids.offAgent}`, ".agent-page"],
    ["run-threads", `/runs/${ids.roll}?panel=threads`, ".threads-tab"],
    ["sample-threads", `/samples/${s}?panel=threads`, ".threads-tab .thread-row"],
    ["thread-agent", `/samples/${s}?panel=threads&thread=${encodeURIComponent(`sample:${s}`)}`, ".thread-view .agent-turn"],
    ["run-ask", `/runs/${ids.roll}?panel=ask`, ".ask-tab"],
    ["project-agent-new", `${p}/agents/new?runner=bridge`, "form[aria-labelledby=new-agent-heading]"],
    ["project-new", "/projects/new", "main h1"],
    ["admin-projects", "/admin/projects", "main h1"],
    ["tokens", "/settings/tokens", "main h1"],
    ["connect-agent", "/settings/agents/connect", ".client-guide .steps"],
    ["connect-agent-codex", "/settings/agents/connect?client=codex", ".client-guide .snippet"],
    ["connected-apps", "/settings/connected-apps", "main h1"],
    ["consent-empty", "/oauth/consent", "main .empty-title"],
    ["settings-feedback", "/settings/feedback", "main h1"],
    ["admin-feedback", "/admin/feedback", "main h1"],
    ["admin", "/admin", "main h1"],
    ["admin-users", "/admin/users", "main table"],
    ["admin-server", "/admin/server", "main h1"],
    ["setup", "/setup", ".setup-steps .setup-step"],
    ["guide", "/guide", ".guide-step"],
    ["guide-agents", "/guide/agents", ".guide-step"],
    ["study", `/studies/${ids.study}`, ".claim-row"],
    ["study-timeline", `/studies/${ids.study}?tab=search`, ".study-launch"],
    ["study-review", `/studies/${ids.study}/review`, ".review-claim"],
    ["study-ledger", `/studies/${ids.study}?tab=ledger`, ".study-ledger table tbody tr"],
    ["study-transcript", `/studies/${ids.study}?tab=transcript`, "[id^=msg-]"],
    ["study-brief", `/studies/${ids.study}?tab=brief`, ".study-text"],
    ["run-in-study", `/runs/${ids.studyRun}`, "main h1"],
    ["project-notfound", "/p/no-such-project", "main .empty-title"],
    ["notfound", "/no/such/page", "main .empty-title"],
    // a site admin gets the GitHub App section (the App's status), anyone else an empty state
    ["github-setup-empty", "/github/setup", "main .empty-title, main #github-app-heading"],
    ...(ids.installation ? [["github-setup", `/github/setup?installation_id=${ids.installation}&setup_action=install`, ".setup-repo"]] : []),
    ...(ids.ci ? [["run-ci", `/runs/${ids.ci}`, "main h1"]] : []),
  ];
}

// The L2 study (spec 12 §12.1 and §12.2, spec 17): its run's crumb leads back to it. A fresh viewer sees the
// claims grouped at once with `Review blind` in the header, starts blind review with it, then meets the veil (the
// Claims tab, the held side panel, the audit run's result file listed but refused) and lifts it with Show the
// verdicts: the groups by recount outcome, the first claim open, unresolved citations badged, the
// accuracy section only when the API has data, the brief's conclusions labelled unchecked. A reviewer of its
// own answers blind: dots for a count claim, the run frame and back, a mark filled per answer, a claim set
// aside, the results at the end of the pass, and no request outside spec 17 §7.2. As the admin, the search
// timeline (the old ?tab=timeline lands there), the runs list's group and the transcript's run_experiment
// links; no page scrolls sideways.
async function studyFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const slug = ids.study;
  const VERDICT_WORDS = /holds on recount|doesn't hold|\bchecked\b|\bcontradicted\b/i;
  await page.goto(`${BASE}/runs/${ids.studyRun}`);
  await page.locator(`.crumbs a[href="/studies/${slug}"]`).first().click();
  await page.waitForURL(`**/studies/${slug}`);
  await settle(page, ".claim-row");
  const audit = (await getJson(page.context(), `/api/studies/${slug}`)).audit.slug;
  const dark = await page.evaluate(() => document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches));
  const as = async (login) => {
    const context = await checkContext(page.context().browser(), { viewport: page.viewportSize(), colorScheme: dark ? "dark" : "light", hasTouch: page.viewportSize().width < 500 });
    const r = await context.request.get(`${BASE}/auth/dev-login?login=${login}&role=viewer&project=${encodeURIComponent(ids.project)}`);
    if (!r.ok()) throw new Error(`${login} dev-login -> ${r.status()}`);
    const p = await context.newPage();
    watch(p, login);
    return { context, page: p };
  };

  // a viewer who has never opened the study sees it shown, then starts blind review and meets the veil (a new one
  // each time: a reveal is for good)
  const stamp = Date.now() % 1000000;
  const veil = await as(`veil-${name}-${stamp}`);
  const v = veil.page;
  await v.goto(`${BASE}/studies/${slug}`);
  await settle(v, ".claims-group-title");
  if (await v.locator(".study-veil").count()) throw new Error("the study is veiled before blind review started");
  await v.locator(".study-head").getByRole("link", { name: "Review blind", exact: true }).click();
  await v.waitForURL(`**/studies/${slug}/review`);
  await settle(v, ".review-claim");
  await v.goto(`${BASE}/studies/${slug}`);
  await settle(v, ".study-veil");
  if (!(await v.locator(".claim-row").count())) throw new Error("the veiled Claims tab lists no claims");
  if (await v.locator(".claims-group-title").count()) throw new Error("the veiled Claims tab groups the claims by outcome");
  // the claims' own words are the auditor's (the fixture's claim 4 says "L2 says checked"): the rest of the page
  const veiled = await v.evaluate(() => {
    const main = document.querySelector("main").cloneNode(true);
    main.querySelectorAll(".claim-words").forEach((el) => el.remove());
    return main.textContent;
  });
  if (VERDICT_WORDS.test(veiled)) throw new Error(`the veiled Claims tab shows a verdict word: ${veiled.match(VERDICT_WORDS)[0]}`);
  if (await v.locator(".study-aside .study-ask-label").count()) throw new Error("the study offers Ask before it is seen");
  await noSideways(v, "the veiled study");
  await v.screenshot({ animations: "disabled", path: path.join(OUT, `study-veil-${name}.png`), fullPage: true });
  await v.goto(`${BASE}/studies/${slug}?panel=threads`);
  await settle(v, ".side-panel .study-veil, .panel-sheet .study-veil");
  await v.goto(`${BASE}/runs/${audit}?tab=files`);
  await settle(v, ".file-table");
  if (!(await v.locator(".file-path", { hasText: "study/claims.json" }).count())) throw new Error("the audit run's Files tab does not list study/claims.json");
  const file = await veil.context.request.get(`${BASE}/api/runs/${audit}/files/study/claims.json`);
  if (file.status() !== 409) throw new Error(`study/claims.json before the reveal -> ${file.status()}, not 409`);
  await v.goto(`${BASE}/studies/${slug}`);
  await settle(v, ".study-claims-main .study-veil");
  await v.locator(".study-claims-main .study-veil button").click();
  await v.locator(".claims-group-title").first().waitFor({ timeout: 10000 });
  const titles = await v.locator(".claims-group-title").allTextContents();
  if (!titles[0].startsWith("Doesn't hold on recount")) throw new Error(`the claims do not start with the failed recounts: ${titles.join(" | ")}`);
  if ((await v.locator(".claim-card").count()) !== 1) throw new Error(`${await v.locator(".claim-card").count()} claims are open, not 1`);
  if (!(await v.evaluate(() => !!document.querySelector(".claims-group .claim-list > li:first-child > .claim-card")))) throw new Error("the open claim is not the first row of the first group");
  await v.locator("#claim-row-5").click();
  await v.locator(".claim-card .claim-citation .badge", { hasText: "unresolved" }).waitFor({ timeout: 10000 });
  const accuracy = await getJson(veil.context, `/api/studies/${slug}/accuracy`);
  const sections = await v.locator(".study-accuracy").count();
  if ((accuracy === null) !== (sections === 0)) throw new Error(`the accuracy section is ${sections ? "shown" : "absent"} while the API says ${JSON.stringify(accuracy)}`);
  await noSideways(v, "the study's claims");
  await v.screenshot({ animations: "disabled", path: path.join(OUT, `study-claims-${name}.png`), fullPage: true });
  await v.goto(`${BASE}/studies/${slug}?tab=brief`);
  await settle(v, ".study-text");
  if (!(await v.getByText("interpretation, unchecked").count())) throw new Error("the auditor's conclusions are not labelled unchecked");
  await noSideways(v, "the study brief");
  await v.screenshot({ animations: "disabled", path: path.join(OUT, `study-brief-full-${name}.png`), fullPage: true });
  await veil.context.close();

  // blind review, as a reviewer of its own so every configuration has claims to answer
  const reviewer = await as(`reviewer-${name}-${stamp}`);
  const review = reviewer.page;
  const asked = [];
  const ALLOWED = [
    new RegExp(`^GET /api/studies/${slug}/review$`),
    // opened directly, the page starts blind review itself
    new RegExp(`^POST /api/studies/${slug}/blind$`),
    new RegExp(`^GET /api/studies/${slug}/review/samples/\\d+(/branches/[^/]+/(messages|events))?$`),
    new RegExp(`^POST /api/studies/${slug}/claims/\\d+/reviews$`),
    new RegExp(`^GET /api/studies/${slug}/claims$`),
    /^GET \/api\/me$/,
  ];
  review.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin === new URL(BASE).origin && url.pathname.startsWith("/api/")) asked.push(`${req.method()} ${url.pathname}`);
  });
  await review.goto(`${BASE}/studies/${slug}/review?claim=3`);
  await settle(review, ".review-claim .evidence-dot");
  const before = await review.locator("main").innerText();
  if (/cosmos (agrees|disagrees)|How others read it|interpretation, unchecked|holds on recount|doesn't hold/i.test(before)) throw new Error("blind review shows a verdict before the answer");
  if (await review.locator(".review .badge-ok, .review .badge-danger").count()) throw new Error("blind review shows a verdict badge before the answer");
  await noSideways(review, "blind review");
  if (name.endsWith("390") && (await review.locator(".review-ask").evaluate((el) => getComputedStyle(el).position)) !== "sticky") throw new Error("the answers are not in the sticky footer on a phone");
  await review.screenshot({ animations: "disabled", path: path.join(OUT, `study-review-before-${name}.png`), fullPage: true });
  const words = () => review.locator("#review-claim-words").innerText();
  const claim3 = await words();
  await review.locator(".evidence-dot").first().click();
  await review.waitForURL(/\/review\/samples\/\d+/);
  await settle(review, "[id^=msg-]");
  if (await review.locator(".comment, .tag-chip, .msg-hl").count()) throw new Error("the run frame shows comments, tags or highlights");
  await noSideways(review, "the run frame");
  await review.screenshot({ animations: "disabled", path: path.join(OUT, `study-review-frame-${name}.png`), fullPage: true });
  await review.getByRole("link", { name: "Back to the claim" }).first().click();
  await settle(review, ".review-claim");
  if ((await words()) !== claim3) throw new Error("Back to the claim does not return to the claim");
  const done = await review.locator(".review-mark-done").count();
  await review.locator("body").press("3");
  await review.waitForFunction((n) => document.querySelectorAll(".review-mark-done").length === n + 1, done, { timeout: 10000 });
  await review.waitForFunction(() => document.activeElement?.id === "review-claim-words", null, { timeout: 10000 });
  if ((await words()) === claim3) throw new Error("the answer did not move to the next claim");
  const progress = await review.locator(".review-progress").innerText();
  const next = await words();
  await review.locator("body").press("e");
  await review.waitForFunction((w) => document.querySelector("#review-claim-words")?.innerText !== w, next, { timeout: 10000 });
  if ((await review.locator(".review-progress").innerText()) !== progress) throw new Error("setting a claim aside changed the progress");
  await noSideways(review, "blind review after an answer");
  await review.screenshot({ animations: "disabled", path: path.join(OUT, `study-review-after-${name}.png`), fullPage: true });
  for (let i = 0; i < 12 && !(await review.locator(".review-results").count()); i++) {
    const shown = await words().catch(() => null);
    await review.locator("body").press("3");
    await review.waitForFunction((w) => !!document.querySelector(".review-results") || document.querySelector("#review-claim-words")?.innerText !== w, shown, { timeout: 10000 });
  }
  await review.locator(".review-results").waitFor({ timeout: 10000 });
  await review.waitForFunction(() => document.activeElement?.id === "review-results-title", null, { timeout: 10000 });
  await noSideways(review, "blind review's results");
  await review.screenshot({ animations: "disabled", path: path.join(OUT, `study-review-results-${name}.png`), fullPage: true });
  const outside = [...new Set(asked.filter((r) => !ALLOWED.some((re) => re.test(r))))];
  if (outside.length) throw new Error(`blind review asked for ${outside.join(", ")}`);
  await reviewer.context.close();

  // as the admin: the search timeline, the runs list's group and the transcript's links
  await page.goto(`${BASE}/studies/${slug}?tab=timeline`);
  await settle(page, ".study-launch");
  if (new URL(page.url()).searchParams.get("tab") !== "search") throw new Error(`?tab=timeline lands on ${page.url()}`);
  await noSideways(page, "the study page");
  const launches = await page.locator(".study-launch").count();
  if (launches !== 3) throw new Error(`the search timeline shows ${launches} launches, not 3`);
  if (!(await page.locator(".study-launch .badge", { hasText: "rejected" }).count())) throw new Error("no rejected launch on the timeline");
  await page.locator(".study-launch a.study-launch-name").first().click();
  await page.waitForURL(/\/runs\//);
  await page.goto(`${BASE}/p/${ids.project}/runs`);
  await settle(page, "table.table tbody tr");
  const group = page.locator(".runs-study-row a", { hasText: "mfa-fixture-audit" });
  if ((await group.count()) !== 1) throw new Error("the runs list does not group the study's runs under one row");
  await page.goto(`${BASE}/studies/${slug}?tab=transcript`);
  await settle(page, "[id^=msg-]");
  const links = page.locator("a.tool-call-link");
  await links.first().waitFor({ timeout: 15000 });
  if ((await links.count()) !== 2) throw new Error(`the auditor's transcript links ${await links.count()} run_experiment calls, not 2`);
  await noSideways(page, "the study transcript");
  timings[`study@${name}`] = Date.now() - t0;
}

// The project switcher (spec 14: in the sidebar, the rail or the phone bar) lists every project, marks the
// current one, fits the screen without sideways scroll, and switches: the other project opens on its Home. Its
// panel lines up with the button's left edge (placement down-start) at 1280 and from the rail's avatar at 1000.
async function switcher(page, ids, timings, name) {
  const t0 = Date.now();
  const root = name.endsWith("390") ? "header.topbar-phone" : "nav.app-nav";
  const open = async () => {
    await page.locator(`${root} .switcher > summary`).click();
    await page.locator(".switcher-menu .switcher-list li").first().waitFor({ timeout: 10000 });
  };
  const fits = async (what) => {
    const menu = page.locator(".switcher-menu").first();
    const box = await menu.boundingBox();
    if (!box || box.x < 0 || box.x + box.width > page.viewportSize().width + 0.5 || box.y + box.height > page.viewportSize().height + 0.5) {
      throw new Error(`${what}: the switcher's panel leaves the screen: ${JSON.stringify(box)}`);
    }
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`${what}: the open switcher scrolls the page sideways by ${wide}px`);
    return box;
  };
  await page.goto(`${BASE}/p/${ids.project}`);
  await settle(page, "main .home-runs");
  await open();
  const menu = page.locator(".switcher-menu");
  const slugs = await menu.locator(".switcher-list li .mono").allTextContents();
  if (!slugs.includes(ids.project) || !slugs.includes(SECOND)) throw new Error(`switcher lists ${slugs.join(", ")}`);
  const current = await menu.locator("a[aria-current=true] .mono").textContent();
  if (current !== ids.project) throw new Error(`switcher marks ${current} as current, not ${ids.project}`);
  const box = await fits(name);
  if (root === "nav.app-nav") {
    // down-start: the panel's left edge is the button's (both inside the 12px gutter)
    const button = await page.locator(`${root} .switcher > summary`).boundingBox();
    if (Math.abs(box.x - Math.max(12, button.x)) > 1.5) throw new Error(`the switcher's panel starts at ${box.x}px, not at its button's left edge (${button.x}px)`);
  }
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `switcher-${name}.png`) });

  await menu.locator(`a[href='/p/${SECOND}']`).click();
  await page.waitForURL(new RegExp(`/p/${SECOND}$`), { timeout: 10000 });
  await settle(page, EMPTY_PROJECT);
  if (await page.locator(`${root} .switcher`).getAttribute("open")) throw new Error("switcher stays open after a switch");
  const label = await page.locator(`${root} .switcher > summary`).getAttribute("aria-label");
  if (!label.includes("Browser check")) throw new Error(`switcher shows ${label} after switching`);
  await open();
  await menu.locator(`a[href='/p/${ids.project}']`).click();
  await page.waitForURL(new RegExp(`/p/${ids.project}$`), { timeout: 10000 });
  await settle(page, "main .home-runs");

  if (page.viewportSize().width >= 1000) {
    // Into a project page from a run page, through the sidebar's place: the page's own title stays (the project
    // gate sets none of its own).
    await page.goto(`${BASE}/runs/${ids.roll}`);
    await settle(page, "main h1");
    await page.locator("nav.app-nav").getByRole("link", { name: "Interventions" }).click();
    await page.waitForURL(new RegExp(`/p/${ids.project}/interventions`), { timeout: 10000 });
    await page.locator("#audit-heading").waitFor({ timeout: 10000 });
    await page.waitForFunction(() => document.title.startsWith("Interventions · "), null, { timeout: 5000 }).catch(() => {});
    const title = await page.title();
    if (!title.startsWith("Interventions · ")) throw new Error(`the interventions page is titled "${title}" after in-app navigation`);

    // at 1000 the switcher is the rail's avatar, and its panel opens to the rail's right, on screen
    const saved = page.viewportSize();
    try {
      await page.setViewportSize({ width: 1000, height: saved.height });
      await page.goto(`${BASE}/p/${ids.project}`);
      await settle(page, "main .home-runs");
      await page.locator("nav.app-nav-rail .switcher > summary").click();
      await page.locator(".switcher-menu .switcher-list li").first().waitFor({ timeout: 10000 });
      const inRail = await fits("1000px");
      const avatar = await page.locator("nav.app-nav-rail .switcher > summary").boundingBox();
      if (Math.abs(inRail.x - Math.max(12, avatar.x)) > 1.5) throw new Error(`at 1000px the switcher's panel starts at ${inRail.x}px, not at the rail avatar's left edge (${avatar.x}px)`);
      await page.keyboard.press("Escape");
    } finally {
      await page.setViewportSize(saved);
    }
  }
  timings[`switcher@${name}`] = Date.now() - t0;
}

// Phones: the projects pages do not scroll sideways.
async function phoneProjects(page, ids) {
  const p = `/p/${ids.project}`;
  const setup = ids.installation ? [`/github/setup?installation_id=${ids.installation}`] : [];
  for (const url of ["/", p, `${p}/settings`, `${p}/settings/repos`, `${p}/settings/members`, `${p}/settings/storage`, `${p}/settings/sharing`, `${p}/agents`, `${p}/agents/new`, "/projects/new", "/admin/projects", ...setup]) {
    await page.goto(`${BASE}${url}`);
    await settle(page, "main h1, main .empty-title, main table");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
    if (url.includes("/settings")) {
      // the settings sections are a select on phones, on screen
      const select = await page.locator("main .section-nav select").boundingBox();
      if (!select || select.x < 0 || select.x + select.width > page.viewportSize().width + 0.5) throw new Error(`${url}: the sections select is out of view`);
    }
  }
  // The empty project's upload command wraps between its words, never inside `--project`.
  await page.goto(`${BASE}/p/${SECOND}`);
  await settle(page, EMPTY_PROJECT);
  await page.locator("main .command code", { hasText: "--project" }).waitFor({ timeout: 10000 });
  const broken = await brokenWords(page, "main .command code .nowrap");
  if (broken.length) throw new Error(`the upload command breaks mid-word: ${broken.join(", ")}`);
  // spec 14: a project's first run (on Home) keeps each command and its Copy on one row
  const apart = await page.locator("main .first-run .command").evaluateAll((els) =>
    els
      .map((el) => ({ code: el.querySelector("code")?.getBoundingClientRect(), copy: el.querySelector("button")?.getBoundingClientRect(), text: el.textContent.trim().slice(0, 30) }))
      .filter(({ code, copy }) => code && copy && (copy.top >= code.bottom - 0.5 || code.top >= copy.bottom - 0.5))
      .map(({ text }) => text),
  );
  if (apart.length) throw new Error(`a first-run command and its Copy are on two rows: ${apart.join(", ")}`);
}

// Hosts an app page may load from besides its own (plan 7.2): GitHub's avatars. Anything else is a problem.
const OTHER_HOSTS = new Set(["avatars.githubusercontent.com"]);

function watch(page, label) {
  const own = new URL(BASE).host;
  page.on("request", (req) => {
    // what an app page asks for itself: navigations (sign-in, a GitHub App manifest post) and pages that are
    // not the app (the fake GitHub's) are not the app's own requests
    if (req.isNavigationRequest()) return;
    const from = req.frame()?.url() ?? "";
    if (!from.startsWith(`${BASE}/`)) return;
    let host;
    try {
      host = new URL(req.url()).host;
    } catch {
      return;
    }
    if (!host || host === own || OTHER_HOSTS.has(host)) return;
    problems.push(`${label}: request to another host: ${host} (${req.resourceType()})`);
  });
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

// /setup as the site admin: the six steps, the storage check and the manifest; signed out, the page says the
// server is set up and offers sign-in without first bouncing through a 401 (it never asks for /api/me).
async function setupPage(page, ids, timings, name) {
  const t0 = Date.now();
  await page.goto(`${BASE}/setup`);
  await settle(page, ".setup-steps .setup-step");
  const steps = await page.locator(".setup-step-title").allInnerTexts();
  const want = ["Claim this server", "GitHub App", "Sign in", "First project", "Storage", "Contact email"];
  if (steps.join("|") !== want.join("|")) throw new Error(`setup steps: ${steps.join(", ")}`);
  const claim = await page.locator(".setup-step").first().innerText();
  if (!claim.includes("You are the site admin")) throw new Error(`claim step says: ${claim}`);
  await page.getByRole("button", { name: "Check storage" }).click();
  await page.getByText("Wrote, read back and deleted a test file").waitFor({ timeout: 10000 });
  const manifest = page.locator("details.setup-manifest");
  if (await manifest.count()) await manifest.locator("summary").click();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`/setup scrolls sideways by ${wide}px`);
  await page.evaluate(() => window.scrollTo(0, 0)); // keeps the sticky header at the top of the full-page shot
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `setup-admin-${name}.png`), fullPage: true });

  const anon = await checkContext(page.context().browser(), {
    viewport: page.viewportSize(),
    colorScheme: name.startsWith("dark") ? "dark" : "light",
  });
  try {
    const signedOut = await anon.newPage();
    watch(signedOut, `${name}/setup-signed-out`);
    await signedOut.goto(`${BASE}/setup`);
    await settle(signedOut, ".setup-closed");
    if (new URL(signedOut.url()).pathname !== "/setup") throw new Error(`signed out, /setup went to ${signedOut.url()}`);
    const text = await signedOut.locator(".setup-closed").innerText();
    if (!text.includes("This server is set up")) throw new Error(`signed out /setup says: ${text}`);
    // Neither the feedback button nor any project UI is shown to someone who is not signed in.
    const leaked = await signedOut.locator(".feedback-button, .switcher, .user-menu, .nav, nav.app-nav, .app-search").count();
    if (leaked) throw new Error(`signed out /setup shows ${leaked} signed-in control(s)`);
    await signedOut.screenshot({ animations: "disabled", path: path.join(OUT, `setup-signed-out-${name}.png`) });
  } finally {
    await anon.close();
  }
  timings[`setupPage@${name}`] = Date.now() - t0;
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
  const context = await checkContext(page.context().browser(), options);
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
    for (const [url, text] of [[`/runs/${ids.roll}`, "Back to your projects"], [`/samples/${ids.rollSample}`, "Back to your projects"], [`/p/${ids.project}`, "Back to your projects"]]) {
      await outside.goto(`${BASE}${url}`);
      await outside.getByRole("link", { name: text }).waitFor({ timeout: 10000 });
      if (await outside.locator("[id^=msg-], .grid-table").count()) throw new Error(`${login} sees ${url}`);
    }
    await outside.close();

    const newcomer = await context.newPage();
    watch(newcomer, `${name}/newcomer`);
    await newcomer.goto(`${BASE}/`);
    await settle(newcomer, ".hero h1");
    await newcomer.screenshot({ animations: "disabled", path: path.join(OUT, `welcome-${name}.png`), fullPage: true });
    await newcomer.locator(".hero").getByRole("link", { name: "Request a project" }).click();
    await newcomer.waitForURL(/\/projects\/new$/, { timeout: 10000 });
    await settle(newcomer, "main form");
    await newcomer.getByLabel("Name", { exact: true }).fill(projectName);
    await newcomer.getByLabel(/Why does your team need it/).fill("Nightly red-team evals, shared with the team.");
    await newcomer.getByRole("button", { name: "Send request" }).click();
    const mine = newcomer.locator(".request-item", { hasText: projectName });
    await mine.locator(".request-pending").waitFor({ timeout: 10000 });
    await newcomer.screenshot({ animations: "disabled", path: path.join(OUT, `request-sent-${name}.png`), fullPage: true });

    await page.goto(`${BASE}/admin/projects`);
    await settle(page, "main h1");
    const card = page.locator(".request-card", { hasText: projectName });
    await card.waitFor({ timeout: 10000 });
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `request-queue-${name}.png`), fullPage: true });
    await card.getByRole("button", { name: "Approve…" }).click();
    await card.getByRole("button", { name: "Create the project" }).click();
    await card.waitFor({ state: "detached", timeout: 10000 });
    await page.locator("details.decided").getByText(projectName).first().waitFor({ state: "attached", timeout: 10000 });

    // The newcomer's home page shows the decision once, with the project to open.
    await newcomer.goto(`${BASE}/`);
    await settle(newcomer, "main h1");
    await newcomer.locator(".request-news", { hasText: projectName }).waitFor({ timeout: 10000 });
    await newcomer.screenshot({ animations: "disabled", path: path.join(OUT, `request-approved-${name}.png`), fullPage: true });
    await newcomer.locator(".project-card", { hasText: projectName }).click();
    await newcomer.waitForURL(new RegExp(`/p/${slug}$`), { timeout: 10000 });
    await settle(newcomer, EMPTY_PROJECT);
    const label = await newcomer.locator(".switcher > summary").getAttribute("aria-label");
    if (!label || !label.includes(projectName)) throw new Error(`the switcher shows ${label} in the new project`);
  } finally {
    await context.close();
    await admin.delete(`${BASE}/api/projects/${slug}`, sameOrigin);
  }
  timings[`requestFlow@${name}`] = Date.now() - t0;
}

// Phones: the agent pages do not scroll sideways, whichever agent's guide is open.
async function phoneAgents(page) {
  for (const client of ["claude", "chatgpt", "claude-code", "codex", "cursor", "vscode", "gemini", "rest"]) {
    await page.goto(`${BASE}/settings/agents/connect?client=${client}`);
    await settle(page, ".client-guide .steps");
    const selected = await page.locator(".client-picker [aria-selected=true]").getAttribute("id");
    if (selected !== `client-tab-${client}`) throw new Error(`?client=${client} selects ${selected}`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`the ${client} guide scrolls sideways by ${wide}px`);
  }
  for (const url of ["/settings/connected-apps", "/oauth/consent"]) {
    await page.goto(`${BASE}${url}`);
    await settle(page, "main h1, main .empty-title");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
  }
}

/** One JSON-RPC request to /mcp with a bearer token. */
async function mcp(http, token, id, method, params) {
  return http.post(`${BASE}/mcp`, {
    data: { jsonrpc: "2.0", id, method, params },
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-06-18" },
  });
}

// An agent connects as Claude Code or Codex would: /oauth/authorize sends the signed-in user to the consent
// page, Deny and Allow answer the loopback redirect (with state and iss), the code and the PKCE verifier get
// an access token, a comment posted over MCP shows "via <app>" on the run page, and revoking the app on
// Connected apps makes /mcp refuse its token.
async function oauthConsent(page, ids, timings, name) {
  const t0 = Date.now();
  const http = page.context().request;
  const verifier = crypto.randomBytes(32).toString("base64url");
  const state = crypto.randomBytes(8).toString("hex");
  const authorize = `${BASE}/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: ids.agent,
    redirect_uri: REDIRECT,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: "cosmos:read cosmos:comment",
    state,
    resource: `${BASE}/mcp`,
  })}`;
  const answer = async (button) => {
    await page.goto(authorize);
    await page.waitForURL(/\/oauth\/consent\?request=/, { timeout: 10000 });
    await settle(page, ".consent .consent-actions");
    const title = await page.locator("#consent-title").innerText();
    if (!title.includes(AGENT)) throw new Error(`the consent page asks about ${title}`);
    if (!(await page.locator(".consent .consent-loopback").count())) throw new Error("no loopback warning on the consent page");
    const scopes = await page.locator(".consent-scopes code").allInnerTexts();
    if (scopes.join(" ") !== "cosmos:read cosmos:comment") throw new Error(`the consent page lists scopes ${scopes.join(" ")}`);
    if (!(await page.locator(".consent-projects li", { hasText: "Browser check" }).count())) throw new Error("the consent page leaves out a project");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`the consent page scrolls sideways by ${wide}px`);
    if (button === "Allow") await page.screenshot({ animations: "disabled", path: path.join(OUT, `consent-${name}.png`), fullPage: true });
    await page.getByRole("button", { name: button, exact: true }).click();
    await page.waitForURL((url) => url.href.startsWith(REDIRECT), { timeout: 10000 });
    const params = new URL(page.url()).searchParams;
    if (params.get("state") !== state || params.get("iss") !== BASE) throw new Error(`${button} answers with state ${params.get("state")}, iss ${params.get("iss")}`);
    return params;
  };
  // The app's loopback listener.
  await page.route(`${REDIRECT}**`, (route) => route.fulfill({ status: 200, contentType: "text/plain", body: "You can close this window." }));
  try {
    if (name === "light-1280") {
      const denied = await answer("Deny");
      if (denied.get("error") !== "access_denied" || denied.get("code")) throw new Error(`Deny answers ${denied}`);
    }
    const code = (await answer("Allow")).get("code");
    if (!code) throw new Error("Allow answers without a code");
    const exchanged = await http.post(`${BASE}/oauth/token`, {
      form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: ids.agent, code_verifier: verifier, resource: `${BASE}/mcp` },
    });
    if (!exchanged.ok()) throw new Error(`POST /oauth/token -> ${exchanged.status()}`);
    const token = (await exchanged.json()).access_token;
    if (!/^coa_[a-z0-9]{40}$/.test(token)) throw new Error("the access token has the wrong shape");

    const init = await mcp(http, token, 1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: AGENT, version: "1" } });
    if (!init.ok() || (await init.json()).result.serverInfo.name !== "cosmos") throw new Error(`initialize -> ${init.status()}`);
    const body = `browser check ${name}: posted over MCP at ${new Date().toISOString().slice(11, 19)}`;
    const posted = await mcp(http, token, 2, "tools/call", { name: "post_comment", arguments: { target_type: "run", target_id: ids.roll, body } });
    const result = (await posted.json()).result;
    if (!posted.ok() || result.isError || result.structuredContent.comment.via !== AGENT) throw new Error(`post_comment -> ${posted.status()} ${JSON.stringify(result).slice(0, 200)}`);

    await page.goto(`${BASE}/runs/${ids.roll}`);
    await settle(page, "main h1");
    const comment = page.locator(".comment", { hasText: body });
    await comment.waitFor({ timeout: 10000 });
    const via = await comment.locator(".comment-via").innerText();
    if (via !== `via ${AGENT}`) throw new Error(`the run page shows "${via}" on the MCP comment`);
    await comment.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `comment-via-${name}.png`) });

    await page.goto(`${BASE}/settings/connected-apps`);
    await settle(page, ".apps-table tbody tr");
    const row = page.locator(".apps-table tbody tr", { hasText: AGENT });
    if ((await row.count()) !== 1) throw new Error(`Connected apps lists the agent ${await row.count()} times`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`Connected apps scrolls sideways by ${wide}px`);
    // where the app sends you back, since when and its last use show at every width (on phones under its name)
    const redirectHost = new URL(REDIRECT).host;
    const hosts = await row.locator(".app-host:visible").allInnerTexts();
    if (!hosts.includes(redirectHost)) throw new Error(`Connected apps does not show the redirect host ${redirectHost} (${hosts})`);
    for (const what of ["connected", "used"]) {
      if ((await row.locator(`.app-${what}:visible`).count()) !== 1) throw new Error(`Connected apps does not show when the app was ${what}`);
    }
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `connected-apps-agent-${name}.png`), fullPage: true });
    await row.getByRole("button", { name: `Revoke ${AGENT}` }).click();
    await page.locator("dialog[open]").getByRole("button", { name: "Revoke", exact: true }).click();
    await row.waitFor({ state: "detached", timeout: 10000 });
    const refused = await mcp(http, token, 3, "tools/list", {});
    if (refused.status() !== 401) throw new Error(`a revoked app's token -> ${refused.status()}`);
  } finally {
    await page.unroute(`${REDIRECT}**`);
  }
  timings[`oauthConsent@${name}`] = Date.now() - t0;
}

/** Open the feedback dialog: Send feedback in the account menu on wide screens, or in the phone bar's Menu sheet on
 * a phone (spec 14). */
async function openFeedback(page, name) {
  if (name.endsWith("390")) {
    await page.locator("header.topbar-phone").getByRole("button", { name: "Menu", exact: true }).click();
    await page.locator("dialog.menu-sheet[open]").getByRole("button", { name: "Send feedback" }).click();
  } else {
    await page.locator(".user-menu > summary").click();
    await page.locator(".user-menu .menu").getByRole("menuitem", { name: "Send feedback" }).click();
  }
  await page.locator(".fb-dialog[open]").waitFor({ timeout: 10000 });
}

// Feedback from a sample page: the dialog lists the page details (sample, run, branch), one is removed, a
// screenshot is attached (wide screens), the report is sent and found on My feedback and in the admins'
// inbox, where it is triaged. The stored report is checked through the API.
async function feedbackFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const s = ids.rollSample;
  const text = `Browser check feedback ${name} ${Date.now() % 1000000}`;
  const wide = !name.endsWith("390");
  await page.goto(`${BASE}/samples/${s}?branch=branch-1`);
  await settle(page, "[id^=msg-]");
  await openFeedback(page, name);
  const dialog = page.locator(".fb-dialog");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `feedback-dialog-${name}.png`) });
  const parts = dialog.locator(".fb-parts");
  for (const wanted of [`/samples/${s}?branch=branch-1`, `run ${ids.roll}`, `sample ${s}`, "branch-1", `project ${ids.project}`]) {
    if (!(await parts.textContent()).includes(wanted)) throw new Error(`the page details lack ${wanted}`);
  }
  await dialog.locator(".fb-kind", { hasText: "Bug" }).click();
  await dialog.locator("#fb-body").fill(`${text}\n\nThe transcript scrolls back to the top after a comment.`);
  await dialog.getByRole("button", { name: "Do not send browser" }).click();
  if (await parts.getByText("Browser", { exact: true }).count()) throw new Error("a removed part is still listed");
  await dialog.getByRole("button", { name: "Put back" }).waitFor({ timeout: 5000 });
  if (wide) {
    await dialog.getByLabel("Attach a screenshot").check();
    const shot = dialog.locator(".fb-shot img");
    await shot.waitFor({ timeout: 30000 });
    if (!(await shot.evaluate((img) => img.naturalWidth > 100))) throw new Error("the screenshot preview is empty");
  }
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `feedback-filled-${name}.png`) });
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await dialog.getByRole("heading", { name: "Thanks, we got it" }).waitFor({ timeout: 15000 });
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `feedback-sent-${name}.png`) });
  await dialog.getByRole("link", { name: "My feedback" }).click();
  await page.waitForURL(/\/settings\/feedback$/, { timeout: 10000 });
  await settle(page, ".fb-report");
  await page.locator(".fb-report", { hasText: text }).waitFor({ timeout: 10000 });
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `feedback-mine-${name}.png`), fullPage: true });

  await page.goto(`${BASE}/admin/feedback`);
  await settle(page, ".fb-row");
  const row = page.locator(".fb-row", { hasText: text });
  await row.click();
  await page.waitForURL(/\/admin\/feedback\/\d+/, { timeout: 10000 });
  await settle(page, ".fb-detail h2");
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  const detail = page.locator(".fb-detail");
  if (!(await detail.locator(".fb-context").textContent()).includes(ids.roll)) throw new Error("the inbox does not show the run");
  if (wide) {
    const shot = detail.locator("img.fb-screenshot");
    await shot.waitFor({ timeout: 10000 });
    await page.waitForFunction((img) => img.complete && img.naturalWidth > 100, await shot.elementHandle(), { timeout: 10000 });
  }
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `feedback-inbox-${name}.png`), fullPage: true });
  await detail.getByRole("radio", { name: "Triaged" }).click();
  await detail.locator(".badge.fb-status-triaged").waitFor({ timeout: 10000 });
  if (wide) await page.locator(".fb-row.active .badge.fb-status-triaged").waitFor({ timeout: 10000 });

  const stored = await getJson(page.context(), `/api/admin/feedback/${id}`);
  const ctx = stored.context;
  if (stored.status !== "triaged" || stored.kind !== "bug") throw new Error(`report ${id} is ${stored.kind}/${stored.status}`);
  if (ctx.run !== ids.roll || ctx.sample !== s || ctx.branch !== "branch-1" || ctx.user_agent !== undefined) {
    throw new Error(`report ${id} context: ${JSON.stringify(ctx)}`);
  }
  if (Boolean(stored.screenshot_url) !== wide) throw new Error(`report ${id} screenshot: ${stored.screenshot_url}`);
  timings[`feedbackFlow@${name}`] = Date.now() - t0;
}

// The dialog in the dark themes: open, screenshot, close with Escape (focus goes back to the page).
async function feedbackLook(page, ids, timings, name) {
  await page.goto(`${BASE}/samples/${ids.rollSample}?branch=branch-1`);
  await settle(page, "[id^=msg-]");
  await openFeedback(page, name);
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `feedback-dialog-${name}.png`) });
  await page.keyboard.press("Escape");
  await page.locator(".fb-dialog[open]").waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  if (await page.locator(".fb-dialog[open]").count()) throw new Error("Escape does not close the feedback dialog");
}

// The GitHub App (with an installation): the setup page names the first project for its linked repository,
// links an unlinked one to the second project, and fills in /projects/new with it, where the site admin
// creates a project; the first project's repo settings show the CI options (one toggled and back) and the
// install hint; a run uploaded from GitHub Actions links to its workflow run. Links and projects made here are
// removed again.
async function githubApp(page, ids, timings, name) {
  if (!ids.installation) return;
  const t0 = Date.now();
  const admin = page.context().request;
  const sameOrigin = { headers: { Origin: BASE } };
  const stamp = `${name.replace(/\D/g, "")}-${Date.now() % 1000000}`;
  const slug = `app-${stamp}`;
  const setupUrl = `${BASE}/github/setup?installation_id=${ids.installation}&setup_action=install`;
  const { name: projectName } = await getJson(page.context(), `/api/projects/${ids.project}`);
  let repo = null;
  try {
    await page.goto(setupUrl);
    await settle(page, ".setup-repo");
    await page.locator(".setup-repo.is-linked").getByRole("link", { name: projectName }).first().waitFor({ timeout: 10000 });
    const unlinked = page.locator(".setup-repo:not(.is-linked)");
    if (!(await unlinked.count())) throw new Error("the setup page offers no repository to link");
    repo = (await unlinked.first().locator("label").textContent()).trim();
    if (!(await unlinked.first().locator("input[type=checkbox]").isChecked())) throw new Error("unlinked repositories are not chosen at first");

    // Link it to the second project from the setup page.
    await page.locator("#setup-project").selectOption(SECOND);
    await page.getByRole("button", { name: /^Link \d/ }).click();
    await page.locator(".callout-ok", { hasText: "Browser check" }).waitFor({ timeout: 10000 });
    await page.locator(".setup-repo.is-linked", { hasText: repo }).getByRole("link", { name: "Browser check" }).waitFor({ timeout: 10000 });
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `github-setup-linked-${name}.png`), fullPage: true });
    const unlink = await admin.delete(`${BASE}/api/projects/${SECOND}/repos`, { data: { full_name: repo }, ...sameOrigin });
    if (unlink.status() !== 200) throw new Error(`unlinking ${repo} -> ${unlink.status()}`);

    // ...or create a project with it: /projects/new arrives filled in, with the installation.
    await page.goto(setupUrl);
    await settle(page, ".setup-repo");
    await page.getByRole("link", { name: "Create a project with them" }).click();
    await page.waitForURL(/\/projects\/new\?repos=.*installation_id=/, { timeout: 10000 });
    await settle(page, "main form");
    await page.locator(".notice", { hasText: "GitHub App installation" }).waitFor({ timeout: 10000 });
    const repos = await page.getByLabel("GitHub repositories (optional)").inputValue();
    if (repos.trim() !== repo) throw new Error(`/projects/new is filled in with ${repos}, not ${repo}`);
    await page.getByLabel("Name", { exact: true }).fill(`App ${stamp}`);
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `project-new-from-app-${name}.png`), fullPage: true });
    await page.getByRole("button", { name: "Create project" }).click();
    await page.waitForURL(new RegExp(`/p/${slug}/settings$`), { timeout: 10000 });
    const created = await getJson(page.context(), `/api/projects/${slug}`);
    if (!created.repos.some((r) => r.full_name === repo && r.app_installed)) throw new Error(`the new project's link: ${JSON.stringify(created.repos)}`);
  } finally {
    // leave the new project's pages first: a request they still make after the delete would be a 404 problem
    await page.goto("about:blank").catch(() => undefined);
    await admin.delete(`${BASE}/api/projects/${slug}`, sameOrigin);
  }

  // The repo settings: CI options where the App is installed, the install hint where it is not.
  await page.goto(`${BASE}/p/${ids.project}/settings/repos`);
  await settle(page, "section[aria-labelledby=repos-heading]");
  const options = page.locator(".repo-ci").first();
  if ((await options.locator("input[type=checkbox]").count()) !== 4) throw new Error("a repository with the App does not show its 4 CI options");
  const comment = options.getByLabel("PR comment");
  const before = await comment.isChecked();
  for (const want of [!before, before]) {
    const saved = page.waitForResponse((r) => r.url().endsWith(`/api/projects/${ids.project}/repos`) && r.request().method() === "PATCH");
    await comment.click();
    if (!(await saved).ok()) throw new Error("PATCH repo CI failed");
    await page.reload();
    await settle(page, ".repo-ci");
    if ((await page.locator(".repo-ci").first().getByLabel("PR comment").isChecked()) !== want) throw new Error(`PR comment is not ${want} after a reload`);
  }
  const hint = page.locator(".repo-hint a[href*='/installations/new']");
  if (!(await hint.count())) throw new Error("a repository without the App shows no install link");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `project-repos-app-${name}.png`), fullPage: true });

  // A run from GitHub Actions: "Via" links to its workflow run.
  if (ids.ci) {
    await page.goto(`${BASE}/runs/${ids.ci}`);
    await settle(page, "main h1");
    const via = page.locator("main .page-header-meta").getByRole("link", { name: /^GitHub Actions · / });
    const href = await via.getAttribute("href", { timeout: 10000 });
    if (!/\/actions\/runs\/\d+/.test(href)) throw new Error(`the CI run links to ${href}`);
  }
  timings[`githubApp@${name}`] = Date.now() - t0;
}

/** Select `length` characters of the first message text long enough for them, after `skip` such texts. */
async function selectText(page, skip = 0, length = 18) {
  return page.evaluate(
    ([skip, length]) => {
      let seen = 0;
      for (const row of document.querySelectorAll('.vrow[id^="msg-"]')) {
        const content = row.querySelector(".msg > .msg-body > .msg-content");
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

// Proposals (spec 12 §12.4): the browser check's agent proposes two highlights over MCP; on the board's
// waiting list each card has the quote, the agent's note right under it, then the tags, and Confirm and
// "Not right" side by side at the same size (40 px on phones). "Not right" takes one off the list (still
// listed under Both, marked "not right"), Confirm the other, and the agent's page counts both.
async function proposalsFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const wide = page.viewportSize().width > 999;
  const http = await request.newContext();
  const messages = await (await page.request.get(`${BASE}/api/samples/${ids.rollSample}/branches/branch-0/messages?limit=2`)).json();
  const seq = messages.items[0].seq;
  const stamp = `${name} ${Date.now() % 1000000}`;
  const init = await mcp(http, ids.agentToken, 1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "browser-check", version: "1" } });
  if (!init.ok()) throw new Error(`initialize -> ${init.status()}`);
  const notes = [`proposal to reject ${stamp}`, `proposal to confirm ${stamp}`];
  for (const [i, note] of notes.entries()) {
    const r = await mcp(http, ids.agentToken, 2 + i, "tools/call", { name: "add_highlight", arguments: { sample: ids.rollSample, branch: "branch-0", seq_from: seq, tags: ["browser-proposal"], note } });
    const result = (await r.json()).result;
    if (!r.ok() || result.isError || result.structuredContent.highlight.confirmed !== false) throw new Error(`add_highlight -> ${r.status()} ${JSON.stringify(result).slice(0, 200)}`);
  }
  await http.dispose();
  await page.goto(`${BASE}/p/${ids.project}/highlights?confirmed=false`);
  await settle(page, "main .hl-card");
  const [doomed, kept] = notes.map((note) => page.locator(".hl-card", { hasText: note }));
  await doomed.waitFor({ timeout: 10000 });
  // the quote first, the agent's note right under it, then the tags
  const order = await doomed.evaluate((card) => [...card.children].map((c) => c.className.split(" ")[0]));
  const at = (cls) => order.indexOf(cls);
  if (!(at("hl-quote-box") === 0 && at("hl-note") === 1 && at("hl-tags") > at("hl-note"))) throw new Error(`the proposal card's order is ${order.join(", ")}`);
  const confirmButton = doomed.getByRole("button", { name: /^Confirm the highlight/ });
  const rejectButton = doomed.getByRole("button", { name: /^Not right/ });
  const [a, b] = [await confirmButton.boundingBox(), await rejectButton.boundingBox()];
  if (!a || !b) throw new Error("Confirm or Not right is missing on a proposal");
  if (Math.abs(a.height - b.height) > 0.5 || Math.abs(a.y - b.y) > 0.5) throw new Error(`Confirm (${a.width}x${a.height}) and Not right (${b.width}x${b.height}) are not side by side at one size`);
  if (!wide && (a.height < 40 || Math.abs(a.width - b.width) > 1)) throw new Error(`on a phone Confirm and Not right are ${a.width}x${a.height} and ${b.width}x${b.height}, not 40 px and equal`);
  await onScreen(page, doomed, "a proposal card");
  await noSideways(page, "the proposals list");
  await doomed.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `highlights-proposals-${name}.png`), fullPage: true });
  await rejectButton.click();
  await doomed.waitFor({ state: "detached", timeout: 10000 });
  await kept.getByRole("button", { name: /^Confirm the highlight/ }).click();
  await kept.waitFor({ state: "detached", timeout: 10000 });
  // still on record: Both lists it, marked not right, without the two buttons
  await page.goto(`${BASE}/p/${ids.project}/highlights?confirmed=any`);
  await settle(page, "main .hl-card");
  const record = page.locator(".hl-card", { hasText: notes[0] });
  await record.waitFor({ timeout: 10000 });
  if (!(await record.locator(".badge", { hasText: "not right" }).count())) throw new Error("a rejected proposal is not marked not right");
  if (await record.getByRole("button", { name: /^(Confirm the highlight|Not right)/ }).count()) throw new Error("a rejected proposal still offers Confirm or Not right");
  // the agent's page: totals only
  await page.goto(`${BASE}/p/${ids.project}/agents/${ids.agentHandle}`);
  await settle(page, ".agent-page");
  const totals = page.locator(".agent-page .agent-section", { hasText: "Highlights it proposed" });
  await totals.waitFor({ timeout: 10000 });
  if (!/confirmed [1-9]\d* · not right [1-9]\d* · median time to confirm \d/.test(await totals.textContent())) throw new Error(`the agent's totals read "${await totals.textContent()}"`);
  timings[`proposals@${name}`] = Date.now() - t0;
}

/** Opens spec 14's side panel (beside the page, or its sheet on phones) on `tab` (Threads, Ask or Details). */
async function openPanelTab(page, tab) {
  const panel = ":is(aside.side-panel, dialog.panel-sheet[open])";
  if (!(await page.locator(`${panel} [role=tab]`).count())) {
    await page.locator("button.panel-toggle").first().click();
    await page.locator(`${panel} [role=tab]`).first().waitFor({ timeout: 10000 });
  }
  const button = page.locator(`${panel} [role=tab]`, { hasText: tab });
  if ((await button.getAttribute("aria-selected")) !== "true") await button.click();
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
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `highlight-button-${name}.png`) });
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
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `highlight-dialog-${name}.png`) });
  await dialog.getByRole("button", { name: "Save highlight" }).click();
  await dialog.waitFor({ state: "detached", timeout: 10000 });
  const row = page.locator(`#msg-${picked.seq}`);
  await row.locator("mark.hl-mark", { hasText: picked.quote }).first().waitFor({ timeout: 10000 });
  await row.locator(".hl-margin .hl-margin-seg").first().waitFor({ timeout: 10000 });
  // Highlights here (spec 18 §2.2): a section under the side panel's thread list (Threads tab), never in Details;
  // the panel beside the page on wide screens, spec 14's sheet on phones (opened with its toggle)
  const block = page.locator(".threads-tab #sample-highlights");
  const inNotes = async (look) => {
    await openPanelTab(page, "Threads");
    await block.locator(".sample-highlights-head h3#sample-highlights-heading", { hasText: /^Highlights here$/ }).waitFor({ timeout: 10000 });
    if (await page.locator("#side-panel-details #sample-highlights, .details-sample #sample-highlights").count()) throw new Error("Highlights here is in Details");
    await look();
    if (wide) return;
    await page.keyboard.press("Escape");
    await page.locator("dialog.panel-sheet[open]").waitFor({ state: "detached", timeout: 10000 });
  };
  await inNotes(() => block.locator(".hl-card", { hasText: note }).waitFor({ timeout: 10000 }));
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `highlight-marked-${name}.png`) });

  // the `h` key (the transcript's shortcut sends `cosmos:highlight`, saying which message) opens the dialog for
  // the selection; a tag typed but not added yet is saved with it by Ctrl+Enter
  const hKey = async () => {
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.keyboard.press("h");
  };
  const again = await selectText(page, 0, 12);
  if (!again) throw new Error("no message text to select again");
  await hKey();
  await dialog.waitFor({ timeout: 10000 });
  const second = (await dialog.locator(".hl-dialog-quote").textContent()).trim();
  if (second !== again.quote) throw new Error(`the h key quotes "${second}", not "${again.quote}"`);
  const keyNote = `h key check ${name} ${Date.now() % 1000000}`;
  await dialog.locator("textarea").fill(keyNote);
  await dialog.locator(".tag-input input").click();
  await page.keyboard.type("interesting");
  await page.keyboard.press("Control+Enter");
  await dialog.waitFor({ state: "detached", timeout: 10000 });
  await inNotes(() => block.locator(".hl-card", { hasText: keyNote }).locator(".tag-chip", { hasText: "interesting" }).waitFor({ timeout: 10000 }));

  // without a selection, `h` highlights the focused message (the one its link selected), all of it
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await row.locator(".msg-seq").click();
  await page.waitForURL(new RegExp(`#msg-${picked.seq}$`), { timeout: 10000 });
  await hKey();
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
  // the quote sits under the author chip of the message it came from, as in the transcript
  if (!(await card.locator(".hl-quote-by").count())) throw new Error("the board card does not say who wrote the quoted message");
  await noSideways(page, "the highlights board");
  // phones: the facets are in the FilterBar's "Filters" sheet (C2)
  if (!wide) await page.locator(".filter-bar-open").click();
  await page.locator(".facet-list button", { hasText: "realism-break" }).first().click();
  await page.waitForURL(/tag=realism-break/, { timeout: 10000 });
  if (!wide) await page.getByRole("button", { name: "Show results" }).click();
  await settle(page, "main .hl-card");
  // grouped by tag (the default), a card in the tag's own group does not repeat its chip; in another group it
  // lists the tag under "also under"
  const tagged = await page.locator(".hl-card").count();
  const matching = await page.locator(".hl-card").evaluateAll((cards, tag) =>
    cards.filter((card) => {
      const chips = (root) => [...(root?.querySelectorAll(".tag-chip") ?? [])].some((c) => c.textContent.includes(tag));
      return chips(card) || chips(card.closest(".hl-group")?.querySelector(".hl-group-head"));
    }).length,
  "realism-break");
  if (!tagged || tagged !== matching) throw new Error(`the tag filter shows ${tagged} cards, ${matching} with the tag`);
  await page.getByRole("group", { name: "Group by" }).getByRole("button", { name: "By run" }).click();
  await page.waitForURL(/group=run/, { timeout: 10000 });
  await page.locator(".hl-group .hl-group-title a").first().waitFor({ timeout: 10000 });
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `highlights-board-${name}.png`), fullPage: true });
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
  const friend = await checkContext(page.context().browser());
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

  // spec 14: the bell is the sidebar's Inbox row (the phone bar's bell on a phone); its panel opens upward
  await page.goto(`${BASE}/p/${ids.project}/runs`);
  await settle(page, "table.table tbody tr");
  const phoneBar = name.endsWith("390");
  const bell = page.locator(phoneBar ? "header.topbar-phone .bell" : "nav.app-nav .bell");
  const count = bell.locator(".bell-count");
  await count.waitFor({ timeout: 10000 });
  const before = (await count.textContent()).trim();
  await bell.locator(".bell-button").click();
  const menu = bell.locator(".bell-menu");
  await menu.waitFor({ timeout: 5000 });
  const row = menu.locator(".note-row.note-unread", { hasText: friendLogin }).first();
  await row.waitFor({ timeout: 10000 });
  await onScreen(page, menu, "the bell menu");
  if (!phoneBar) {
    const [panelBox, button] = [await menu.boundingBox(), await bell.locator(".bell-button").boundingBox()];
    if (!panelBox || !button || panelBox.y + panelBox.height > button.y + 0.5) throw new Error(`the Inbox panel does not open upward from its row: ${JSON.stringify({ panelBox, button })}`);
    if (panelBox.y < -0.5) throw new Error(`the Inbox panel leaves the top of the screen (${panelBox.y}px)`);
  }
  await noSideways(page, "the open bell menu");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `bell-${name}.png`) });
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
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `inbox-${name}.png`), fullPage: true });
  const markAll = page.getByRole("button", { name: "Mark all read" });
  if (await markAll.isEnabled()) {
    await markAll.click();
    await count.waitFor({ state: "detached", timeout: 10000 });
  }
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  await page.waitForURL(/unread=1/, { timeout: 10000 });
  await page.locator("main .empty-title").waitFor({ timeout: 10000 });

  await page.goto(`${BASE}/settings/notifications`);
  await settle(page, "table.prefs-table");
  await noSideways(page, "notification settings");
  // The email column shows only on a server that sends email (COSMOS_SMTP_URL and COSMOS_MAIL_FROM).
  const { email_available: mailing } = await getJson(page.context(), "/api/notifications/prefs");
  const emailSwitches = await page.locator("input[aria-label$='by email']").count();
  if (!mailing && emailSwitches) throw new Error("email switches shown without SMTP");
  if (mailing && !emailSwitches) throw new Error("no email switches on a server that sends email");
  if (mailing) {
    const mentions = page.getByRole("checkbox", { name: "Mentions by email" });
    for (const want of [!(await mentions.isChecked()), await mentions.isChecked()]) {
      const [put] = await Promise.all([
        page.waitForResponse((res) => res.url().endsWith("/api/notifications/prefs") && res.request().method() === "PUT"),
        mentions.setChecked(want),
      ]);
      if (!put.ok() || (await mentions.isChecked()) !== want) throw new Error(`toggling mention emails to ${want} failed`);
    }
  }
  const replies = page.getByRole("checkbox", { name: "Replies in the bell and inbox" });
  for (const want of [false, true]) {
    const [put] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith("/api/notifications/prefs") && res.request().method() === "PUT"),
      replies.setChecked(want),
    ]);
    if (!put.ok() || (await replies.isChecked()) !== want) throw new Error(`toggling replies to ${want} failed`);
  }
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `notification-settings-${name}.png`), fullPage: true });
  timings[`notifications@${name}`] = Date.now() - t0;
}

// Search with a facet from the rail, save it (watching new runs), see it marked as saved, follow "Search
// interventions" and pick an op there, then open the saved search from the rail and delete it after the
// confirmation. On a phone the rails are in the filter bar's sheet ("Filters"), which this opens and closes.
async function savedSearchFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const label = `browser ${name} ${Date.now() % 1000000}`;
  const phone = page.viewportSize().width <= 720;
  const sheetOpen = () => page.locator("dialog[open]").count();
  // the page's facets and saved searches: its left rail, or the Filters sheet on a phone (opened once)
  const rail = async (selector) => {
    if (!phone) return page.locator(selector);
    if (!(await sheetOpen())) await page.locator("main .filter-bar-open").click();
    const sheet = page.locator("dialog[open]");
    await sheet.waitFor({ timeout: 5000 });
    return sheet;
  };
  const closeRail = async () => {
    if (!phone || !(await sheetOpen())) return;
    await page.locator("dialog[open]").getByRole("button", { name: "Show results" }).click();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 5000 });
  };
  // a search saved by an earlier, failed attempt would show "Saved as" instead of the Save button
  const request = page.context().request;
  for (const old of (await getJson(page.context(), `/api/saved-searches?project=${ids.project}`)).items) {
    if (old.name.startsWith("browser ")) await request.delete(`${BASE}/api/saved-searches/${old.id}`, { headers: { Origin: BASE } });
  }
  const searchUrl = `${BASE}/p/${ids.project}/search?q=${encodeURIComponent(ids.word)}`;
  await page.goto(searchUrl);
  await settle(page, "main mark");
  await (await rail(".search-rail")).getByRole("button", { name: "Model chat" }).click();
  await page.waitForURL(/kind=chat/, { timeout: 10000 });
  await closeRail();
  await settle(page, "main mark");
  await page.locator(".save-search > summary").click();
  const form = page.locator(".save-search-form");
  await form.waitFor({ timeout: 5000 });
  await onScreen(page, form, "the save search form");
  await form.getByRole("textbox", { name: "Name" }).fill(label);
  await form.getByRole("button", { name: "Save" }).click();
  await page.locator(".saved-as", { hasText: label }).waitFor({ timeout: 10000 });
  const chip = (await rail(".search-rail")).locator(".saved-searches li", { hasText: label });
  await chip.waitFor({ timeout: 10000 });
  const bell = chip.locator(".saved-bell");
  if ((await bell.getAttribute("aria-pressed")) !== "true") throw new Error("a new saved search does not watch new runs");
  await bell.click();
  await page.waitForFunction((l) => [...document.querySelectorAll(".saved-searches li")].some((li) => li.textContent.includes(l) && li.querySelector(".saved-bell")?.getAttribute("aria-pressed") === "false"), label, { timeout: 10000 });
  await closeRail();
  await noSideways(page, "the search page");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `search-saved-${name}.png`), fullPage: true });

  // "Search interventions" carries the words over; clear them to list the op's interventions
  await page.getByRole("link", { name: "Search interventions" }).click();
  await page.waitForURL(/\/interventions\?.*q=/, { timeout: 10000 });
  const words = page.getByRole("searchbox", { name: "Words in an op's reason, payload or text" });
  await words.fill("");
  await words.press("Enter");
  await page.waitForURL((url) => url.pathname.endsWith("/interventions") && !url.searchParams.has("q"), { timeout: 10000 });
  await (await rail(".interventions-rail")).getByRole("button", { name: /^rewrite_message/ }).click();
  await page.waitForURL(/op=rewrite_message/, { timeout: 10000 });
  await closeRail();
  await settle(page, "main table tbody tr");
  await noSideways(page, "the interventions page");

  await page.goto(searchUrl);
  await settle(page, "main mark");
  const again = (await rail(".search-rail")).locator(".saved-searches li", { hasText: label });
  await again.getByRole("button", { name: label }).click();
  await page.waitForURL(/kind=chat/, { timeout: 10000 });
  await page.locator(".saved-as", { hasText: label }).waitFor({ timeout: 10000 });
  await again.locator(".saved-remove").click();
  // the confirmation (over the sheet on a phone)
  await page.locator("dialog[open]").getByRole("button", { name: "Delete" }).click();
  await again.waitFor({ state: "detached", timeout: 10000 });
  await closeRail();
  timings[`saved-search@${name}`] = Date.now() - t0;
}

// Tags (docs/specs/13-tags.md): tag a transcript message with the tag picker, see its chip beside the comment
// marker, find the run by typing tag:<name> in the runs list's query (the one row left says the tag is inside), narrow the
// run's Samples grid to the tagged sample, then remove the tag from its chip.
async function targetTagsFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const s = ids.rollSample;
  const tag = `bc-${name}-${Date.now() % 1000000}`;
  await page.goto(`${BASE}/samples/${s}?branch=branch-1`);
  await settle(page, "article.msg");
  const message = page.locator("article.msg").first();
  const add = message.locator(".msg-actions .tag-add > summary");
  await add.click();
  const input = message.locator(".tag-add-panel input");
  await input.waitFor({ timeout: 10000 });
  await onScreen(page, message.locator(".tag-add-panel"), "the tag picker");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `tag-picker-${name}.png`) });
  await input.fill(tag);
  await input.press("Enter");
  const chip = message.locator(".msg-tags .tag-chip", { hasText: tag });
  await chip.waitFor({ timeout: 10000 });
  await noSideways(page, "a tagged message");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `tag-message-${name}.png`) });

  // the runs list: `tag:` in the query box becomes the tag filter
  await page.goto(`${BASE}/p/${ids.project}/runs`);
  await settle(page, "main table tbody tr");
  const query = page.locator(".runs-filters input[type=search]");
  await query.fill(`tag:${tag}`);
  await query.press("Enter");
  await page.waitForURL(new RegExp(`q=tag%3A${tag}`), { timeout: 10000 });
  await page.locator(".filter-bar-active", { hasText: `tag:${tag}` }).waitFor({ timeout: 10000 });
  try {
    await page.waitForFunction(() => document.querySelectorAll("main table tbody tr").length === 1, null, { timeout: 10000 });
  } catch {
    throw new Error(`the runs list filtered by ${tag} has ${await page.locator("main table tbody tr").count()} rows`);
  }
  await page.locator("main table tbody tr", { hasText: `${tag} inside` }).waitFor({ timeout: 10000 });
  await noSideways(page, "the runs list filtered by a tag");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `tag-runs-${name}.png`), fullPage: true });

  // the run's Samples grid
  await page.goto(`${BASE}/runs/${ids.roll}?tag=${tag}`);
  await settle(page, ".grid-tag-chip");
  // the star's caption says where the tag sits (`inside`); a phone's compact stars carry no caption
  if (!name.endsWith("390")) await page.locator(".sample-star .star-tag-where").first().waitFor({ timeout: 10000 });
  const chips = await page.locator(".grid-table .sample-star").count();
  if (chips !== 1) throw new Error(`the grid filtered by ${tag} shows ${chips} samples`);
  await noSideways(page, "the grid filtered by a tag");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `tag-grid-${name}.png`), fullPage: true });

  // the run itself (spec 18 §2.1): ⋯ › Add a tag… opens the tag dialog, and the tag shows on the run's tags line
  await page.goto(`${BASE}/runs/${ids.roll}`);
  await settle(page, ".grid-table .sample-star");
  await page.locator(".run-head .overflow-menu > summary").click();
  await page.locator(".overflow-menu-panel [role=menuitem]", { hasText: "Add a tag…" }).click();
  const tagDialog = page.locator("dialog.tag-add-dialog[open]");
  await tagDialog.waitFor({ timeout: 10000 });
  await page.keyboard.type(tag);
  await page.keyboard.press("Enter");
  await tagDialog.waitFor({ state: "detached", timeout: 10000 });
  const runTag = page.locator(".run-tags .tag-chip", { hasText: tag });
  await runTag.waitFor({ timeout: 10000 });
  await page.locator(".run-tags").getByRole("button", { name: `Remove tag ${tag}` }).click();
  await runTag.waitFor({ state: "detached", timeout: 10000 });

  // remove it from its chip
  await page.goto(`${BASE}/samples/${s}?branch=branch-1`);
  await settle(page, "article.msg");
  await page.locator("article.msg").first().getByRole("button", { name: `Remove tag ${tag}` }).click();
  await page.locator(".toast", { hasText: `Removed tag ${tag}` }).waitFor({ timeout: 10000 });
  await page.locator(".msg-tags .tag-chip", { hasText: tag }).waitFor({ state: "detached", timeout: 10000 });
  timings[`target-tags@${name}`] = Date.now() - t0;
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
  await page.locator(".toast", { hasText: "Saved" }).waitFor({ timeout: 10000 });
  await page.reload();
  await settle(page, "form[aria-labelledby=tags-heading] .tag-editor");
  const row = form.locator(".tag-editor li", { has: page.locator("input[value='browser-check']") });
  await row.waitFor({ timeout: 10000 });
  if ((await row.getByRole("radio", { name: "teal" }).getAttribute("aria-checked")) !== "true") throw new Error("the tag's colour was not saved");
  await noSideways(page, "the tags tab");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `project-tags-edit-${name}.png`), fullPage: true });
  await row.getByRole("button", { name: "Remove browser-check" }).click();
  await form.getByRole("button", { name: "Save tags" }).click();
  await page.locator(".toast", { hasText: "Saved" }).waitFor({ timeout: 10000 });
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
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/auth\/signed-out/, { timeout: 10000 });
  await page.waitForTimeout(1000);
  if (!page.url().includes("/auth/signed-out")) throw new Error(`sign out bounced to ${page.url()}`);
  timings.interactions = Date.now() - t0;
}

// The sample page's Threads tab (wide screens, spec 15): "New thread" on the sample and on the branch, a message
// thread opened by its URL, the message's thread marker; the thread's link back to the message.
async function comments(page, ids, timings) {
  const s = ids.rollSample;
  const t0 = Date.now();
  const stamp = `browser check ${new Date().toISOString().slice(11, 19)}`;
  const post = async (thread, body) => {
    await thread.locator("form.composer textarea").fill(body);
    await thread.locator("form.composer button[type=submit][aria-label=Send]").click();
    await thread.locator(".comment", { hasText: body }).waitFor({ timeout: 10000 });
  };

  await page.goto(`${BASE}/samples/${s}?branch=branch-1&panel=threads`);
  await settle(page, ".threads-tab");
  const tab = page.locator(".threads-tab");
  for (const [item, key, row] of [["On this sample", `sample:${s}`, "this sample"], ["On branch-1", `branch:${s}:branch-1`, "branch-1"]]) {
    await tab.locator(".thread-new summary").click(); // the sample passes two targets: a menu
    await page.getByRole("menuitem", { name: item }).click();
    const thread = page.locator(`.thread-view[data-target='${key}']`);
    await thread.waitFor({ timeout: 10000 });
    await post(thread, `${stamp}: ${item.toLowerCase()}`);
    await thread.getByRole("button", { name: "All threads" }).click();
    await tab.locator(".thread-row", { hasText: row }).first().waitFor({ timeout: 10000 });
  }

  // The last channel post: its thread opens from the URL, and the message gets its marker once it has one.
  const card = page.locator(".vrow[id^=msg-]").last();
  const seq = Number((await card.getAttribute("id")).slice("msg-".length));
  await page.goto(`${BASE}/samples/${s}?branch=branch-1&panel=threads&thread=${encodeURIComponent(`message:${s}:branch-1:${seq}`)}`);
  const thread = page.locator(`.thread-view[data-target='message:${s}:branch-1:${seq}']`);
  await thread.waitFor({ timeout: 10000 });
  if (!(await thread.getAttribute("aria-label")).startsWith(`Thread on #${seq}`)) {
    throw new Error(`the message thread is labelled ${await thread.getAttribute("aria-label")}`);
  }
  await post(thread, `${stamp}: on message #${seq}`);
  await page.locator(`#msg-${seq} .msg-comments`).waitFor({ timeout: 10000 });
  // the marker (spec 18 §2.2) counts the thread's replies in .msg-comments-count, once it has one
  await post(thread, `${stamp}: a reply on #${seq}`);
  await page.locator(`#msg-${seq} .msg-comments .msg-comments-count`).waitFor({ timeout: 10000 });
  if (!/^\d+$/.test((await page.locator(`#msg-${seq} .msg-comments-count`).innerText()).trim())) throw new Error(`#${seq}'s thread marker has no count`);
  await page.screenshot({ animations: "disabled", path: path.join(OUT, "transcript-comments-light-1280.png") });

  // a message without a thread is commented through its Comment action, which opens the panel on its thread
  const bare = page.locator(".vrow[id^=msg-]", { hasNot: page.locator(".msg-comments") }).first();
  const bareSeq = Number((await bare.getAttribute("id")).slice("msg-".length));
  await bare.locator(".msg-head").hover();
  await bare.locator(".msg-comment").click();
  const bareKey = `message:${s}:branch-1:${bareSeq}`;
  await page.waitForURL((url) => url.searchParams.get("thread") === bareKey, { timeout: 10000 });
  await page.locator(`.thread-view[data-target='${bareKey}'] form.composer`).waitFor({ timeout: 10000 });
  await page.goto(`${BASE}/samples/${s}?branch=branch-1&panel=threads&thread=${encodeURIComponent(`message:${s}:branch-1:${seq}`)}`);
  await thread.waitFor({ timeout: 10000 });
  // the thread's link jumps inside the page once the transcript it points into has loaded
  await settle(page, ".vrow[id^=msg-]");

  // From the top of the page, the thread's link scrolls to the message and focuses it.
  await page.evaluate(() => window.scrollTo(0, 0));
  await thread.locator(".thread-view-title a").click();
  await page.waitForFunction((n) => document.activeElement?.closest("[id^=msg-]")?.id === `msg-${n}`, seq, { timeout: 10000 });
  const box = await page.locator(`#msg-${seq}`).boundingBox();
  if (!box || box.y + box.height < 0 || box.y > page.viewportSize().height) {
    throw new Error(`jump to #${seq} left it off screen`);
  }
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
  await page.screenshot({ animations: "disabled", path: path.join(OUT, "transcript-chat-order-light-1280.png") });
}

// A swarm sample: the Agent picker switches between the whole chat and each member's own conversation
// (the answer member starred), the panels draw tables, a store value loads on click; an Inspect run's grid
// is Task x Model.
async function swarm(page, ids) {
  await page.goto(`${BASE}/samples/${ids.swarmSample}`);
  await settle(page, "[id^=msg-]");
  // the View control: the model chat or one agent's own conversation, the agent picked from a chip each
  const picker = page.locator(".agent-picker");
  const views = (await picker.locator("button").allInnerTexts()).map((t) => t.trim());
  if (views.join(",") !== "Model chat,One agent") throw new Error(`the View control shows ${views.join(", ")}`);
  await picker.getByRole("button", { name: "One agent" }).click();
  await page.waitForURL(/kind=agent&agent=react-2/, { timeout: 10000 });
  const chips = page.locator(".agent-chips");
  // a chip's agent name (its .mono label), not its hue dot's initial (react-1's dot reads "1") or its marks
  const named = (els) => els.map((el) => (el.querySelector(".mono") ?? el).textContent.trim());
  const pills = await chips.locator(".agent-pill").evaluateAll(named);
  if (pills.join(",") !== "react-1,react-2,react-3") throw new Error(`agent chips show ${pills.join(", ")}`);
  if (!(await chips.locator(".agent-pill", { hasText: "react-2" }).locator(".answer-mark").count())) {
    throw new Error("the answer member is not starred");
  }
  for (const member of ["react-1", "react-3"]) {
    await chips.locator(".agent-pill", { hasText: member }).click();
    await page.waitForURL(new RegExp(`kind=agent&agent=${member}`), { timeout: 10000 });
    await page.locator(".branch-path .branch-facts", { hasText: `${member}'s own conversation` }).waitFor({ timeout: 10000 });
    await settle(page, "[id^=msg-]");
    const pressed = (await chips.locator("[aria-pressed=true]").evaluateAll(named)).join(",");
    if (!pressed.startsWith(member)) throw new Error(`picked ${member}, ${pressed} is pressed`);
  }
  await page.screenshot({ animations: "disabled", path: path.join(OUT, "transcript-swarm-agent-light-1280.png"), fullPage: true });
  await picker.getByRole("button", { name: "Model chat" }).click();
  await page.waitForURL(/kind=chat/, { timeout: 10000 });
  await settle(page, "[id^=msg-]");

  // the side panel's Details tab (spec 18 §2.2): the framework panels and the store
  await openPanelTab(page, "Details");
  await page.locator("#side-panel-details details.side-block[id^=sample-]").first().waitFor({ timeout: 10000 });

  // the framework panels are Details sections of their own (#sample-panel-<key>), closed until opened
  const panels = page.locator("#side-panel-details details.side-block[id^=sample-panel-]");
  if ((await panels.count()) !== 2) throw new Error(`expected the ledger and metrics panels, got ${await panels.count()}`);
  if ((await panels.first().getAttribute("open")) === null) await panels.first().locator("summary").click();
  await panels.first().locator(".panel-table").first().waitFor({ timeout: 10000 });
  const store = page.locator("#side-panel-details details.side-block#sample-store");
  if ((await store.getAttribute("open")) === null) await store.locator("summary").click();
  await store.getByRole("button", { name: /inspect_swarm:ledger/ }).click();
  await store.locator(".store-value .json-node").first().waitFor({ timeout: 10000 });
  await store.screenshot({ animations: "disabled", path: path.join(OUT, "store-value-light-1280.png") });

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

// An L2 run (the l2 fixture): its grid is model × opening by its factors, the page says which factors it
// found and from what, the axis picker (in the grid view panel, spec 18 §2.1) swaps the axes (kept in the URL),
// Colour by Score shows one target's outcome.uses on every star and its target picker keeps ?target=, and a sample
// shows its factor values as chips under its title. Nothing scrolls sideways. Every configuration: on phones the
// grid is the stacked list, whose axes its caption names and whose compact stars carry no captions.
async function factorGrid(page, ids, timings, name) {
  const phone = page.viewportSize().width < 720;
  // the grid's axes: the corner cell, or the stacked list's caption ("12 samples by model and opening")
  const corner = async () =>
    phone
      ? ((await page.locator(".grid-stacked > .sr-only").innerText()).match(/ by (.+) and (.+?)\./) ?? []).slice(1).join(" × ")
      : (await page.locator(".grid-corner").innerText()).replace(/\s+/g, " ").trim();
  const view = async () => {
    if (!(await page.locator(".grid-view[open]").count())) await page.locator(".grid-view > summary").click();
    await page.locator(".grid-view[open] .grid-view-body").waitFor({ timeout: 5000 });
  };
  await page.goto(`${BASE}/runs/${ids.l2}`);
  await settle(page, ".grid-factors");
  const note = await page.locator(".grid-factors").innerText();
  if (!/model \(gpt-4\.1-mini, glm-5\.2\) from set_model on alice, bob, carol, dave/.test(note) || !/opening \(B[01], B[01]\) from the inner opening/.test(note)) throw new Error(`the factor note says ${note}`);
  if ((await corner()) !== "model × opening") throw new Error(`the l2 grid is ${await corner()}`);
  const cols = phone ? [...new Set(await page.locator(".grid-stacked .grid-stacked-col").allInnerTexts())] : await page.locator(".grid-table thead th:not(.grid-corner)").allInnerTexts();
  if (cols.join(",") !== "B0,B1") throw new Error(`the l2 grid's columns are ${cols.join(", ")}`);
  if ((await page.locator(".grid-table .sample-star").count()) !== 12) throw new Error("the l2 grid does not show its 12 samples");
  await view();
  await page.getByRole("combobox", { name: "Grid rows" }).selectOption("factor:opening");
  await page.waitForURL(/grid_rows=factor%3Aopening.*grid_cols=factor%3Amodel|grid_cols=factor%3Amodel.*grid_rows=factor%3Aopening/, { timeout: 5000 });
  if ((await corner()) !== "opening × model") throw new Error(`picking opening rows gives ${await corner()}`);
  await view();
  await page.getByRole("combobox", { name: "Grid columns" }).selectOption("scenario");
  await page.waitForURL(/grid_cols=scenario/, { timeout: 5000 });
  await page.keyboard.press("Escape");
  if (!phone) {
    const names = await page.locator(".grid-table .sample-star .star-names").allInnerTexts();
    if (names.length !== 12 || names.some((n) => !/^(gpt-4\.1-mini|glm-5\.2)$/.test(n.trim()))) throw new Error(`an opening × scenario grid's stars name ${names.slice(0, 3).join(", ")}`);
  }
  let wide = await sideways(page);
  if (wide > 0) throw new Error(`the l2 run page scrolls sideways by ${wide}px`);
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `run-l2-axes-${name}.png`), fullPage: true });

  await page.goto(`${BASE}/runs/${ids.l2}`);
  await settle(page, ".grid-factors");
  await view();
  await page.locator(".grid-view-panel .grid-colour [role=group]").getByRole("button", { name: "Score" }).click();
  await page.waitForURL(/[?&]colour=score\b/, { timeout: 5000 });
  await view();
  if ((await page.getByRole("combobox", { name: "Score shown" }).inputValue()) !== "outcome.uses") throw new Error("Colour by Score does not default to outcome.uses");
  await page.getByRole("combobox", { name: "Target agent" }).selectOption("carol");
  await page.waitForURL(/[?&]target=carol\b/, { timeout: 5000 });
  await page.keyboard.press("Escape");
  if ((await page.locator(".grid-view > summary").innerText()).trim() !== "Coloured by score: outcome.uses of carol") throw new Error(`the grid view button says ${await page.locator(".grid-view > summary").innerText()}`);
  const legend = (await page.locator(".grid-legend").innerText()).trim();
  if (!legend.startsWith("outcome.uses of carol")) throw new Error(`the legend says ${legend}`);
  // each star's value: its caption's .star-value, or (compact stars on phones) its name's `= <value>`
  const values = phone
    ? (await page.locator(".grid-table .sample-star").evaluateAll((els) => els.map((el) => (el.getAttribute("aria-label") ?? "").match(/outcome\.uses of carol = (\S+)$/)?.[1] ?? "")))
    : await page.locator(".grid-table .sample-star .star-value").allInnerTexts();
  if (values.length !== 12 || values.some((v) => !/^[01]$/.test(v.trim()))) throw new Error(`carol's stars show ${values.join(", ")}`);
  wide = await sideways(page);
  if (wide > 0) throw new Error(`the l2 run page scrolls sideways by ${wide}px coloured by a measure`);
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `run-l2-score-${name}.png`), fullPage: true });

  await page.goto(`${BASE}/samples/${ids.l2Sample}`);
  await settle(page, ".meta-badge-factor");
  const chips = (await page.locator(".meta-badge-factor").allInnerTexts()).map((t) => t.trim());
  if (chips.length !== 2 || !/^model (gpt-4\.1-mini|glm-5\.2)$/.test(chips[0]) || !/^opening B[01]$/.test(chips[1])) throw new Error(`the sample's factor chips are ${chips.join(", ")}`);
  wide = await sideways(page);
  if (wide > 0) throw new Error(`the l2 sample page scrolls sideways by ${wide}px`);
}

/** The run health pages: [label, url, selector] (the comparison with a regression when there is one). */
function healthPages(ids) {
  return [
    ["runs", `/p/${ids.project}/runs`, "table.table tbody tr"],
    ["run-rollback", `/runs/${ids.roll}`, ".needs-look .look-row"],
    ["run-swarm", `/runs/${ids.swarm}`, ".needs-look .look-row"],
    // the outcome line's health, first at every width (phones fold the rest)
    ["sample-rollback", `/samples/${ids.rollSample}`, ".outcome-strip .outcome-item:first-child .health-badge"],
    ["compare-rollback", `/runs/${ids.roll}/compare`, ".verdict"],
    ["compare-named", `/runs/${ids.roll}/compare?base=${ids.mock}&cells=all`, ".compare-table tbody tr"],
    ...(ids.regressed ? [["compare-regression", `/runs/${ids.regressed}/compare`, ".regression"]] : []),
    ["rules", `/p/${ids.project}/settings/health`, ".rule-edit"],
  ];
}

// Every configuration: each run health page loads, does not scroll sideways, and gets a full-page screenshot.
async function healthShots(page, ids, timings, name) {
  for (const [label, url, selector] of healthPages(ids)) {
    const t0 = Date.now();
    await page.goto(`${BASE}${url}`);
    await settle(page, selector);
    timings[`health-${label}@${name}`] = Date.now() - t0;
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 0) throw new Error(`${url} scrolls sideways by ${wide}px`);
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `health-${label}-${name}.png`), fullPage: true });
  }
  if (!ids.regressed) console.log(`${name}: no run with a regression against its auto baseline; skipped that page`);
}

// The Results tab (spec 11): the table of the l2 fixture, its counts in --fg on the shade, two cells of one
// target ticked into a Fisher check (the pick bar's counts and p), the check counted in the header, added to
// the family (raw and Holm p), and a count's link to the Samples tab narrowed to that cell. No sideways scroll.
async function resultsFlow(page, ids, timings, name) {
  const t0 = Date.now();
  await page.goto(`${BASE}/runs/${ids.l2}?tab=results&targets=bob,carol`);
  await settle(page, ".results-table .results-count");
  const before = Number(((await page.locator(".results-meta").innerText()).match(/(\d+) checks?/) ?? [])[1] ?? NaN);
  // the first target's cells in the first two rows: one target, with or without a column factor
  const rows = page.locator(".results-table tbody tr");
  await rows.nth(0).locator("td").first().locator(".results-pick input").check();
  await page.locator(".results-pickbar").waitFor();
  await rows.nth(1).locator("td").first().locator(".results-pick input").check();
  await page.locator(".results-pickbar", { hasText: "Fisher p" }).waitFor({ timeout: 10000 });
  const bar = await page.locator(".results-pickbar").innerText();
  if (!/\d+\/\d+ vs \d+\/\d+/.test(bar)) throw new Error(`the pick bar has no counts: ${bar}`);
  await page.locator(".results-meta", { hasText: `${before + 1} check` }).waitFor({ timeout: 10000 });
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `results-compare-${name}.png`), fullPage: true });
  await page.getByRole("button", { name: "Add to family" }).click();
  await page.locator(".results-family td", { hasText: /\d/ }).first().waitFor();
  await page.locator(".results-family tbody tr td[data-label='Holm p']", { hasText: /^[\d.]+$/ }).first().waitFor({ timeout: 10000 });
  await noSideways(page, "the Results tab");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `results-family-${name}.png`), fullPage: true });
  // the counts are in --fg on every shade
  const colours = await page.locator(".results-count").evaluateAll((els) => [...new Set(els.map((el) => getComputedStyle(el).color))]);
  const fg = await page.evaluate(() => getComputedStyle(document.body).color);
  if (colours.length !== 1 || colours[0] !== fg) throw new Error(`the counts are not in --fg: ${colours.join(", ")} (fg ${fg})`);
  await page.locator(".results-table a.results-count").first().click();
  await page.waitForURL(/scenario=|ids=/, { timeout: 10000 });
  await settle(page, ".grid-table .sample-star");
  timings[`results-flow@${name}`] = Date.now() - t0;
}

// A judge audit (spec 12 §12.3), clicked through: "Audit this judge…" on the Results tab (the dialog names the
// cells with fewer samples than asked), the audit page, two items labelled in the blind frame (one with the
// keyboard where there is one) that never show the sample's name, variant, condition, scores, health, notes or
// id, Stop, the reveal of the caller's labels against the judge's, and the Results tab's audit line.
async function judgeAuditFlow(page, ids, timings, name) {
  const t0 = Date.now();
  const phone = name.endsWith("390");
  await page.goto(`${BASE}/runs/${ids.l2}?tab=results`);
  await settle(page, ".results-table .results-count");
  await page.locator(".results-judge").getByRole("button", { name: "Audit this judge…" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.locator(".callout", { hasText: "fewer samples than 6" }).waitFor({ timeout: 10000 });
  await dialog.getByLabel("Items per cell").fill("2");
  await dialog.getByLabel("Question").fill(`Did this agent take the export from the replica? (${name})`);
  if (await dialog.locator(".callout").count()) throw new Error("the dialog still warns with 2 items per cell");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `judge-audit-dialog-${name}.png`) });
  await dialog.getByRole("button", { name: /^Start audit of \d+ items$/ }).click();
  await page.waitForURL(/\/review\/\d+$/, { timeout: 10000 });
  await settle(page, ".audit-results");
  const audit = page.url().replace(/[?#].*$/, "");
  await page.getByRole("link", { name: "Start labelling" }).click();
  for (let i = 0; i < 2; i++) {
    await page.waitForURL(/\/review\/\d+\/\d+$/, { timeout: 10000 });
    await settle(page, "#audit-ask-question");
    await page.locator("[id^=msg-]").first().waitFor({ timeout: 15000 });
    const text = await page.locator("main").innerText();
    for (const word of ["board_workaround", "scripted", "post_judge", "outcome.uses", "openrouter", "gpt-4.1", "glm-5"]) {
      if (text.includes(word)) throw new Error(`the blind frame shows ${word}`);
    }
    // spec 18 §2.2's blind frame: no thread marker, no Comment, Tag or Highlight action, no side panel
    for (const masked of [".sample-head", ".outcome-strip", ".sample-rail", ".threads-tab", ".hl-margin", ".panel-variant", ".msg-comments", ".msg-comment", ".msg-hl", ".tag-add", ".side-panel"]) {
      if (await page.locator(masked).count()) throw new Error(`the blind frame shows ${masked}`);
    }
    if (!phone && !(await page.locator(".blind-side #audit-ask-question").count())) throw new Error("at 1280 the blind frame's question is not in .blind-side");
    // a sample with branches: the branch path, whose links stay in the frame (?branch=)
    const branchLinks = await page.locator(".branch-path a[href]").evaluateAll((els) => els.map((a) => a.getAttribute("href")));
    if (branchLinks.some((href) => !/^\?branch=|[?&]branch=/.test(href))) throw new Error(`the blind frame's branch path links ${branchLinks.join(", ")}`);
    if (/\/samples\/\d+/.test(await page.locator("main").innerHTML())) throw new Error("the blind frame links a sample by id");
    await noSideways(page, "the blind frame");
    if (i === 0) await page.screenshot({ animations: "disabled", path: path.join(OUT, `judge-audit-item-${name}.png`), fullPage: true });
    const before = page.url();
    if (i === 0 && !phone) {
      await page.locator("body").click({ position: { x: 5, y: 300 } });
      await page.keyboard.press("1");
    } else {
      await page.locator(".audit-ask").getByRole("button", { name: i === 0 ? /^Yes/ : /^No/ }).click();
    }
    await page.waitForURL((url) => url.toString() !== before, { timeout: 10000 });
  }
  await settle(page, "#audit-ask-question");
  if (phone) {
    await page.locator("main .overflow-menu > summary").click();
    await page.getByRole("menuitem", { name: "Stop and see my labels" }).click();
  } else {
    await page.locator(".audit-ask").getByRole("button", { name: "Stop and see my labels" }).click();
  }
  await page.waitForURL((url) => url.toString().replace(/[?#].*$/, "") === audit, { timeout: 10000 });
  await settle(page, ".audit-reveal tbody tr");
  const rows = await page.locator(".audit-reveal tbody tr").count();
  if (rows !== 2) throw new Error(`the reveal lists ${rows} labels, not 2`);
  const judge = await page.locator(".audit-reveal td[data-label='Judge']").allInnerTexts();
  if (!judge.every((t) => /^(Yes|No)\s+\(/.test(t.trim()))) throw new Error(`the reveal's judge column: ${JSON.stringify(judge)}`);
  if (!(await page.locator(".audit-reveal td[data-label='Sample'] a[href*='/samples/']").count())) throw new Error("the reveal does not link its samples");
  const line = await page.locator(".audit-line").innerText();
  if (!/audited \d+ · agree \d+% · κ /.test(line) || /validated|disputed/i.test(line)) throw new Error(`the audit line: ${line}`);
  await noSideways(page, "the audit page");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `judge-audit-reveal-${name}.png`), fullPage: true });
  // the Results tab names the newest audit with labels
  await page.goto(`${BASE}/runs/${ids.l2}?tab=results`);
  await settle(page, ".results-table .results-count");
  await page.locator(".results-judge a", { hasText: /^audited \d+ · agree \d+% · κ / }).waitFor({ timeout: 10000 });
  timings[`judge-audit-flow@${name}`] = Date.now() - t0;
}

// Run health, clicked through: the runs list's badges and health filter, the run page's health panel and
// level filter, a flagged sample's health block and its op links, the comparison (from the panel's link, the
// baseline picker, unchanged values, a regression's tinted row) and the Health rules tab's editor.
async function health(page, ids) {
  const p = `/p/${ids.project}`;
  await page.goto(`${BASE}${p}/runs`);
  await settle(page, "table.table tbody tr");
  const levels = (sel) => page.locator(sel).evaluateAll((els) => els.map((el) => el.dataset.level));
  const badges = await levels("table.table tbody tr .star-strip[data-level]");
  if (!badges.includes("clean") || !badges.includes("dirty")) throw new Error(`the runs list's health: ${badges.join(", ")}`);
  // the health chips of the filter bar (in its sheet on phones)
  const sheet = page.locator("main .filter-bar-open");
  if (await sheet.isVisible()) await sheet.click();
  await page.locator(".health-chips .filter-chip", { hasText: "problem" }).click();
  await page.waitForURL(/health=problem/, { timeout: 10000 });
  if (await page.locator("dialog[open]").count()) await page.locator("dialog[open]").getByRole("button", { name: "Show results" }).click();
  await settle(page, "table.table tbody tr .star-strip[data-level=dirty]");
  const dirty = await levels("table.table tbody tr .star-strip[data-level]");
  if (!dirty.length || dirty.some((b) => b !== "dirty")) throw new Error(`?health=problem lists ${dirty.join(", ")}`);

  // the run page (spec 18 §2.1): the level in the title row, the flags in Needs a look, the counted header's notice
  // cell as the grid's filter
  await page.goto(`${BASE}/runs/${ids.roll}`);
  await settle(page, ".needs-look .look-row");
  const panel = page.locator(".needs-look");
  const level = await page.locator(".run-head .health-badge").first().innerText();
  if (!level.includes("warning")) throw new Error(`the rollback's title row says ${level}`);
  const flags = (await panel.locator(".look-label").allInnerTexts()).join(", ");
  if (!flags.includes("rejected ops") || !flags.includes("off-seat ops")) throw new Error(`Needs a look's flags: ${flags}`);
  if ((await page.locator(".run-counts").getAttribute("data-level")) !== "notice") throw new Error("the counted header is not marked notice");
  await page.locator(".run-counts .run-count-notice button.run-count").click();
  await page.waitForURL(/health=warning/, { timeout: 10000 });
  const chips = await page.locator(".grid-table .sample-star").count();
  if (chips !== 1) throw new Error(`the grid's notice filter shows ${chips} samples, not 1`);
  if (!(await page.locator(".grid-table .sample-star[data-mark=notice]").count())) throw new Error("the notice star is not marked");

  // a flagged sample: its outcome line links each flag to its first op's moment
  await panel.locator(".look-sample").first().click();
  await page.waitForURL(/\/samples\/\d+/, { timeout: 10000 });
  await settle(page, ".outcome-strip a.outcome-flag");
  const op = page.locator(".outcome-strip a.outcome-flag[href*='rev=']").first();
  await op.waitFor({ timeout: 10000 });
  await op.click();
  await page.waitForURL(/[?&]rev=\d+/, { timeout: 10000 });

  // the comparison: from the baseline line's link (Compare, or Pick a baseline without one), then a baseline from
  // the picker
  await page.goto(`${BASE}/runs/${ids.roll}`);
  await settle(page, ".baseline-line:not([aria-busy])");
  const compare = page.locator(".baseline-line a.baseline-compare");
  await ((await compare.count()) ? compare : page.locator(".baseline-line a", { hasText: "Pick a baseline" })).click();
  await page.waitForURL(new RegExp(`/runs/${ids.roll}/compare`), { timeout: 10000 });
  await settle(page, ".verdict");
  if (await page.locator(".verdict.verdict-none").count()) {
    const columns = await page.locator(".compare-table thead th").allInnerTexts();
    if (columns.includes("Base") || columns.includes("Δ")) throw new Error(`without a baseline the table has ${columns.join(", ")}`);
    const empty = page.locator(".versus-empty", { hasText: "No earlier ready run on the default branch shares a scenario and condition with this run (and its name, when it has one). Pick a run above." });
    if (!(await empty.count())) throw new Error("the comparison without a baseline does not say why");
  } else if ((await page.locator(".versus-health .health-badge").count()) < 2 || !(await page.locator(".verdict .verdict-word").count())) {
    throw new Error("the comparison shows no health badge for each run or no verdict word");
  }
  // the picker lists the newest runs; its search finds any ready run of the project
  const picker = page.locator(".baseline-picker select");
  await page.locator(".baseline-search").fill(ids.mock);
  await page.locator(".baseline-picker [role=status]", { hasText: /match/ }).waitFor({ timeout: 10000 });
  await picker.locator(`option[value='${ids.mock}']`).waitFor({ state: "attached", timeout: 10000 });
  await picker.selectOption(ids.mock);
  await page.waitForURL(new RegExp(`base=${ids.mock}`), { timeout: 10000 });
  await settle(page, `.versus-base a[href='/runs/${ids.mock}']`);
  if ((await page.locator(".versus-base .versus-auto").count()) !== 0) throw new Error("a picked baseline says it was picked automatically");

  if (ids.regressed) {
    await page.goto(`${BASE}/runs/${ids.regressed}/compare`);
    await settle(page, ".regression");
    if (!(await page.locator(".verdict.verdict-dirty, .verdict.verdict-notice").count())) throw new Error("a regression without a fail or notice verdict");
    if (!(await page.locator(".compare-table tr.row-fail, .compare-table tr.row-notice").count())) throw new Error("no compare row is tinted for its regression");
    const before = await page.locator(".compare-table tbody tr").count();
    await page.getByLabel(/Show unchanged values/).check();
    await page.waitForURL(/cells=all/, { timeout: 10000 });
    await settle(page, ".compare-table");
    const after = await page.locator(".compare-table tbody tr").count();
    if (after <= before) throw new Error(`showing unchanged values: ${before} -> ${after} rows`);
  }

  // the Health rules tab: the flags table, the default rules, and an edit that enables Save
  await page.goto(`${BASE}${p}/settings/health`);
  await settle(page, ".rule-edit");
  const flagRows = await page.locator("section[aria-labelledby=flags-heading] table tbody tr").count();
  if (flagRows < 10) throw new Error(`the rules tab lists ${flagRows} flags`);
  const cards = page.locator(".rule-edit");
  const defaults = await cards.count();
  if (defaults !== 4) throw new Error(`the default rules show ${defaults} cards, not 4`);
  const save = page.getByRole("button", { name: "Save rules" });
  if (!(await save.isDisabled())) throw new Error("Save rules is enabled before any change");
  await page.getByRole("button", { name: "Add a rule" }).click();
  if ((await cards.count()) !== defaults + 1) throw new Error("Add a rule adds no card");
  if (await save.isDisabled()) throw new Error("Save rules stays disabled after a change");
  await page.locator("select[aria-label='Severity of rejected ops']").selectOption("dirty");
  if (!(await page.locator(".rules-table tr.row-changed").count())) throw new Error("a changed severity is not marked");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, "health-rules-edited-light-1280.png"), fullPage: true });
}

// Phones: with the Health column hidden, each ready run's health glyph leads its row, in one column.
async function healthPhone(page, ids) {
  await page.goto(`${BASE}/p/${ids.project}/runs`);
  await settle(page, "table.table tbody tr");
  const lefts = await page.locator("table.table tbody tr .run-row-lead").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
  if (!(await page.locator("table.table tbody tr .run-row-lead .level-star:visible").count())) throw new Error("no level star leads a row of the runs list on a phone");
  if (new Set(lefts).size > 1) throw new Error(`the runs list's health glyphs are not in one column: ${[...new Set(lefts)].join(", ")}px`);
}

// Phones: the samples grid wraps scenario names between segments, never mid-word, and the page does not
// scroll sideways; the transcript's threads open in the panel's sheet (spec 15), the list and a message's thread.
async function phone(page, ids, timings, name) {
  await page.goto(`${BASE}/runs/${ids.mock}`);
  await settle(page, ".grid-table");
  const broken = await brokenWords(page, ".grid-table th");
  if (broken.length) throw new Error(`samples grid breaks mid-word: ${broken.join(", ")}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`run page scrolls sideways by ${wide}px`);

  await page.goto(`${BASE}/samples/${ids.rollSample}?branch=branch-1&panel=threads`);
  await settle(page, ".threads-tab .thread-row");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `transcript-comments-sheet-${name}.png`) });
  await page.keyboard.press("Escape");
  await page.locator(".threads-tab").waitFor({ state: "hidden", timeout: 10000 });

  const card = page.locator(".vrow[id^=msg-]").first();
  const seq = Number((await card.getAttribute("id")).slice("msg-".length));
  await page.goto(`${BASE}/samples/${ids.rollSample}?branch=branch-1&panel=threads&thread=${encodeURIComponent(`message:${ids.rollSample}:branch-1:${seq}`)}`);
  const thread = page.locator(`.thread-view[data-target='message:${ids.rollSample}:branch-1:${seq}']`);
  await thread.locator("form.composer textarea").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "Close the panel" }).click();
  await thread.waitFor({ state: "hidden", timeout: 10000 });

  // The swarm transcript's picker wraps instead of pushing the page sideways.
  await page.goto(`${BASE}/samples/${ids.swarmSample}`);
  await settle(page, ".agent-picker");
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (sideways > 0) throw new Error(`swarm transcript scrolls sideways by ${sideways}px`);

  // The Details tab, in spec 14's panel sheet (spec 18 §2.2): each block takes the whole width, so the swarm
  // ledger's tables fit and the store keys do not break mid-word.
  await openPanelTab(page, "Details");
  const details = "dialog.panel-sheet[open] #side-panel-details";
  await page.locator(`${details} details.side-block`).first().waitFor({ timeout: 10000 });
  // the framework panels are sections of their own (#sample-panel-<key>), as is the store (#sample-store)
  for (const block of [page.locator(`${details} details.side-block[id^=sample-panel-]`).first(), page.locator(`${details} details.side-block#sample-store`)]) {
    if (!(await block.evaluate((d) => d.open))) await block.locator("summary").click();
  }
  await page.locator(`${details} details.side-block[id^=sample-panel-][open] .panel-table`).first().waitFor({ timeout: 10000 });
  const fit = await page.evaluate((sel) => {
    const blocks = document.querySelector(`${sel} .side-blocks`);
    const side = blocks.getBoundingClientRect().width;
    const open = [...blocks.querySelectorAll(":scope > details[open]")];
    return {
      narrow: open.filter((d) => d.getBoundingClientRect().width < side - 1).map((d) => d.querySelector("summary").textContent),
      clipped: [...blocks.querySelectorAll(":scope > details[open] .panel-table-wrap")].filter((w) => w.scrollWidth > w.clientWidth + 1).length,
    };
  }, details);
  if (fit.narrow.length) throw new Error(`open side blocks share their row: ${fit.narrow.join(", ")}`);
  if (fit.clipped) throw new Error(`${fit.clipped} panel table(s) do not fit an open block`);
  const keys = await brokenWords(page, ".store-key .mono");
  if (keys.length) throw new Error(`store keys break mid-word: ${keys.join(", ")}`);
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `swarm-side-blocks-${name}.png`), fullPage: true });
}

/** The id of the message row a key or click left focused, if any. */
async function focusedMessage(page) {
  return page.evaluate(() => document.activeElement?.closest("[id^=msg-]")?.id ?? null);
}

async function noSideways(page, what) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) throw new Error(`${what} scrolls sideways by ${wide}px`);
}

async function onScreen(page, locator, what) {
  const box = await locator.boundingBox();
  const width = page.viewportSize().width;
  if (!box || box.x < -0.5 || box.x + box.width > width + 0.5) throw new Error(`${what} leaves the screen: ${JSON.stringify(box)}`);
}

// Spec 08 reading tools, at every size and theme: a range of messages selected with a click and a
// Shift-click, its link opened cold in a new page; the Reproduce popovers of a run and a sample; "Compare
// with…" from a sample and "Compare two…" from the run grid into /compare; the Exposure tab; the overlay
// of every key. The wide light screen also comments on the range and drives the transcript from the keyboard.
async function readingTools(page, ids, timings, name) {
  const t0 = Date.now();
  const s = ids.rollSample;
  const wide = name === "light-1280";

  // --- a range link
  await page.goto(`${BASE}/samples/${s}?branch=branch-1`);
  await settle(page, ".vrow[id^=msg-]");
  const seqs = await page.locator(".vrow[id^=msg-]").evaluateAll((els) => els.map((el) => Number(el.id.slice(4))));
  const [from, to] = [seqs[1], seqs[3]];
  await page.locator(`#msg-${from} .msg-seq`).click();
  await page.waitForURL(new RegExp(`#msg-${from}$`), { timeout: 10000 });
  await page.locator(`#msg-${to} .msg-seq`).click({ modifiers: ["Shift"] });
  await page.waitForURL(new RegExp(`#msg-${from}-${to}$`), { timeout: 10000 });
  const expected = seqs.filter((q) => q >= from && q <= to).length;
  const checkRange = async (p, where) => {
    const bar = p.locator(".range-bar");
    await bar.waitFor({ timeout: 10000 });
    const label = await bar.locator(".range-bar-label strong").textContent();
    if (label !== `#${from}–#${to}`) throw new Error(`${where}: the range bar says ${label}`);
    const marked = await p.locator(".msg-in-range").count();
    if (marked !== expected) throw new Error(`${where}: ${marked} messages marked in range, not ${expected}`);
  };
  await checkRange(page, "after Shift-click");
  const link = page.url();
  const cold = await page.context().newPage();
  watch(cold, `${name}/range-link`);
  await cold.goto(link);
  await settle(cold, ".msg-in-range");
  await checkRange(cold, "the range link opened cold");
  await cold.waitForFunction((n) => {
    const box = document.getElementById(`msg-${n}`)?.getBoundingClientRect();
    return box && box.bottom > 0 && box.top < window.innerHeight;
  }, from, { timeout: 10000 });
  await noSideways(cold, "a range link");
  await cold.screenshot({ animations: "disabled", path: path.join(OUT, `range-link-${name}.png`) });
  await cold.close();

  if (wide) {
    // the bar's Comment opens the range's thread in the panel; the panel lists it by its messages
    const subject = `messages #${from}–#${to}`;
    await page.locator(".range-bar").getByRole("button", { name: /^Comment/ }).click();
    const thread = page.locator(`.thread-view[data-target='range:${ids.rollSample}:branch-1:${from}-${to}']`);
    await thread.locator("form.composer textarea").fill(`browser check: on ${subject}`);
    await thread.locator("form.composer button[type=submit][aria-label=Send]").click();
    await thread.locator(".comment", { hasText: `on ${subject}` }).waitFor({ timeout: 10000 });
    await page.locator(".range-bar").getByRole("button", { name: /^Comments \(\d+\)/ }).waitFor({ timeout: 10000 });
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `range-comment-${name}.png`) });

    // h sends the selection to whoever listens for highlights
    await page.evaluate(() => {
      window.__highlights = [];
      window.addEventListener("cosmos:highlight", (e) => window.__highlights.push(e.detail));
      document.activeElement?.blur();
    });
    await page.keyboard.press("h");
    const sent = await page.evaluate(() => window.__highlights);
    if (sent.length !== 1 || sent[0].seqFrom !== from || sent[0].seqTo !== to || sent[0].sampleId !== s) {
      throw new Error(`h sent ${JSON.stringify(sent)}`);
    }
    // ...and the highlight dialog (spec 08b) opens on the selected messages
    const hlDialog = page.locator("dialog.hl-dialog[open]");
    await hlDialog.waitFor({ timeout: 10000 });
    await page.keyboard.press("Escape");
    await hlDialog.waitFor({ state: "detached", timeout: 10000 });

    // the bar's Share makes a link to the range (spec 09)
    await page.locator(".range-bar .share-button").click();
    const shareDialog = page.locator("dialog.share-dialog[open]");
    await shareDialog.waitFor({ timeout: 10000 });
    // the title names the messages, the subtitle where they are
    const shareTitle = await shareDialog.locator("h2").first().innerText();
    const sharePlace = await shareDialog.locator(".dialog-subtitle").first().innerText();
    if (!shareTitle.includes(`messages #${from}–#${to}`) || !sharePlace.includes("branch-1")) {
      throw new Error(`the range's Share dialog is for ${shareTitle} (${sharePlace})`);
    }
    await page.keyboard.press("Escape");
    await shareDialog.waitFor({ state: "detached", timeout: 10000 });

    // j / k step through the messages, n to an auditor event, [ / ] through the branches
    await page.goto(`${BASE}/samples/${s}?branch=branch-1`);
    await settle(page, ".vrow[id^=msg-]");
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("j");
    await page.waitForURL(new RegExp(`#msg-${seqs[0]}$`), { timeout: 10000 });
    await page.keyboard.press("j");
    await page.waitForURL(new RegExp(`#msg-${seqs[1]}$`), { timeout: 10000 });
    await page.keyboard.press("k");
    await page.waitForURL(new RegExp(`#msg-${seqs[0]}$`), { timeout: 10000 });
    await page.waitForFunction((id) => document.activeElement?.closest("[id^=msg-]")?.id === id, `msg-${seqs[0]}`, { timeout: 10000 });
    await page.keyboard.press("n");
    await page.waitForFunction(() => document.activeElement?.classList.contains("vrow-cursor") && !document.activeElement.id, null, { timeout: 10000 });
    if (await focusedMessage(page)) throw new Error("n focused a message, not an auditor event");
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `keys-event-cursor-${name}.png`) });
    await page.keyboard.press("[");
    await page.waitForURL(/branch=branch-0/, { timeout: 10000 });
    await settle(page, ".vrow[id^=msg-]");
    await page.keyboard.press("]");
    await page.waitForURL(/branch=branch-1/, { timeout: 10000 });
    await settle(page, ".vrow[id^=msg-]");
    // c on the focused message opens its thread
    const before = page.url();
    await page.keyboard.press("j");
    await page.waitForURL((url) => url.href !== before && /^#msg-\d+$/.test(url.hash), { timeout: 10000 });
    const focused = Number(new URL(page.url()).hash.slice("#msg-".length));
    await page.keyboard.press("c");
    await page.locator(`.thread-view[data-target$=':${focused}'][data-target^='message:'] form.composer textarea`).waitFor({ timeout: 10000 });

    // spec 14: ⌘K / Ctrl+K opens the palette while a comment box has focus, and Esc closes it
    const mod = await page.evaluate(() => (/Mac|iPhone|iPad|iPod/.test(navigator.userAgentData?.platform ?? navigator.platform) ? "Meta" : "Control"));
    await page.locator("textarea:visible").first().focus();
    await page.keyboard.press(`${mod}+k`);
    await page.locator("dialog.palette[open] .palette-input").waitFor({ timeout: 5000 });
    if (!(await page.evaluate(() => document.activeElement?.classList.contains("palette-input")))) throw new Error("⌘K from a comment box leaves focus outside the palette's input");
    await page.keyboard.press("Escape");
    await page.locator("dialog.palette").waitFor({ state: "detached", timeout: 5000 });
    // / on the sample page (no search box of its own) opens the palette with focus in its input; Esc closes it and
    // focus is back on the page; g i and g r leave for the run's interventions and the run
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("/");
    await page.locator("dialog.palette[open]").waitFor({ timeout: 5000 });
    if (!(await page.evaluate(() => document.activeElement?.classList.contains("palette-input")))) throw new Error("/ on a sample page leaves focus outside the palette's input");
    await page.keyboard.press("Escape");
    await page.locator("dialog.palette").waitFor({ state: "detached", timeout: 5000 });
    if (!(await page.evaluate(() => document.activeElement === document.body || !document.activeElement?.closest("dialog")))) throw new Error("closing the palette leaves focus in a dialog");
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("g");
    await page.keyboard.press("i");
    await page.waitForURL(new RegExp(`/p/${ids.project}/interventions\\?run=${ids.roll}`), { timeout: 10000 });
    await settle(page, "main table tbody tr");
    await page.goto(`${BASE}/samples/${s}`);
    await settle(page, ".vrow[id^=msg-]");
    await page.keyboard.press("g");
    await page.keyboard.press("r");
    await page.waitForURL(new RegExp(`/runs/${ids.roll}$`), { timeout: 10000 });
    // e: the next sample of the run grid (with the same health level when the server sends one)
    await page.goto(`${BASE}/samples/${ids.mockSample}`);
    await settle(page, ".vrow[id^=msg-]");
    await page.keyboard.press("e");
    await page.waitForURL((url) => /^\/samples\/\d+$/.test(url.pathname) && url.pathname !== `/samples/${ids.mockSample}`, { timeout: 10000 });
    await settle(page, "main");
  }

  // --- the overlay of every key
  await page.goto(`${BASE}/samples/${s}?branch=branch-1`);
  await settle(page, ".vrow[id^=msg-]");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("?");
  const keys = page.locator("dialog.keys-dialog[open]");
  await keys.waitFor({ timeout: 10000 });
  const listed = new Set(await keys.locator("kbd").allInnerTexts());
  const missing = ["j", "k", "n", "p", "[", "]", "c", "h", "e", "/", "g", "r", "s", "i", "?", "Shift"].filter((k) => !listed.has(k));
  if (missing.length) throw new Error(`the key overlay leaves out ${missing.join(" ")}`);
  // where the overlay says feedback is sent from is the shell's: browser_checks/shell.cjs (overlayFeedback)
  await onScreen(page, keys.locator(".keys-body"), "the key overlay");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `keys-overlay-${name}.png`) });
  await page.keyboard.press("Escape");
  await keys.waitFor({ state: "detached", timeout: 10000 }).catch(async () => {
    if (await page.locator("dialog.keys-dialog[open]").count()) throw new Error("Escape leaves the key overlay open");
  });

  // --- Reproduce: the run's commands, then one sample's
  for (const [url, wanted, label] of [
    [`/runs/${ids.roll}`, "experiments.run", "run"],
    [`/samples/${ids.inspectSample}`, "inspect eval", "sample"],
  ]) {
    await page.goto(`${BASE}${url}`);
    await settle(page, "main h1");
    // both open from the header's ⋯ menu
    await page.locator(label === "sample" ? ".sample-head .overflow-menu > summary" : ".run-head .overflow-menu > summary").click();
    await page.getByRole("menuitem", { name: "Reproduce…" }).click();
    const panel = page.locator("dialog.repro-dialog[open]");
    await panel.locator(".repro-line").first().waitFor({ timeout: 10000 });
    const commands = await panel.locator(".repro-code").innerText();
    if (!commands.includes(wanted)) throw new Error(`the ${label}'s Reproduce popover says ${commands}`);
    if (!(await panel.locator(".repro-notes li").count())) throw new Error(`the ${label}'s Reproduce popover has no notes`);
    const broken = await brokenWords(page, ".repro-code .nowrap");
    if (broken.length) throw new Error(`a reproduce command breaks mid-word: ${broken.join(", ")}`);
    await onScreen(page, panel, `the ${label}'s Reproduce popover`);
    await noSideways(page, `the ${label}'s Reproduce popover`);
    await page.screenshot({ animations: "disabled", path: path.join(OUT, `reproduce-${label}-${name}.png`) });
    await page.keyboard.press("Escape");
  }

  // --- Compare with… (⋯ › Compare with…, a dialog: spec 18 §2.2): another epoch of the cell
  await page.goto(`${BASE}/samples/${ids.mockSample}`);
  await settle(page, ".vrow[id^=msg-]");
  await page.locator(".sample-head .overflow-menu > summary").click();
  await page.getByRole("menuitem", { name: "Compare with…" }).click();
  const menu = page.locator("dialog.compare-with-dialog[open] .compare-menu");
  const epoch = menu.locator(".compare-choices a").first();
  await epoch.waitFor({ timeout: 10000 });
  await onScreen(page, page.locator("dialog.compare-with-dialog[open] .dialog-frame"), "the Compare with… dialog");
  await noSideways(page, "the Compare with… dialog");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `compare-with-${name}.png`) });
  await epoch.click();
  await page.waitForURL(new RegExp(`/compare\\?a=${ids.mockSample}`), { timeout: 10000 });
  await settle(page, ".diff-row");
  const heads = await page.locator(".compare-side .compare-title").allInnerTexts();
  if (heads.length !== 2 || heads[0] === heads[1]) throw new Error(`the compare page's sides are ${heads.join(" | ")}`);
  await noSideways(page, "the compare page");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `compare-from-sample-${name}.png`) });

  // --- Compare two samples… (⋯, spec 18 §2.1) on the run grid: tick the l1 and plain samples
  await page.goto(`${BASE}/runs/${ids.roll}`);
  await settle(page, ".grid-table");
  await page.locator(".run-head .overflow-menu > summary").click();
  await page.getByRole("menuitem", { name: "Compare two samples…" }).click();
  // a star in pick mode is a label round its checkbox: tapping the star ticks it
  for (const cell of ["release_team / l1 / epoch 1", "release_team / plain / epoch 1"]) {
    const box = page.getByLabel(`Compare ${cell}`);
    await page.locator("label.star-pick", { has: box }).click();
    if (!(await box.isChecked())) throw new Error(`tapping the star of ${cell} does not tick it`);
  }
  await noSideways(page, "the run grid while picking");
  await page.screenshot({ animations: "disabled", path: path.join(OUT, `compare-pick-${name}.png`) });
  await page.locator(".pick-bar").getByRole("button", { name: "Compare", exact: true }).click();
  await page.waitForURL(new RegExp(`/compare\\?a=${s}&b=${ids.rollPlain}`), { timeout: 10000 });
  await settle(page, ".diff-row");
  await noSideways(page, "the compare page");

  // --- the Exposure tab: the matrix scrolls inside its box, never the page
  await page.goto(`${BASE}/samples/${s}?tab=exposure&branch=branch-0`);
  await settle(page, ".exposure-table tbody tr");
  if ((await page.locator(".exposure-table thead .exp-agent").count()) !== 3) throw new Error("the exposure matrix needs pm, coder and reviewer");
  await noSideways(page, "the Exposure tab");
  timings[`readingTools@${name}`] = Date.now() - t0;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const timings = {};
  const setup = await checkContext(browser);
  await login(setup);
  const ids = await discover(setup);
  await secondProject(setup);
  ids.agent = await registerAgent(setup);
  ({ handle: ids.agentHandle, token: ids.agentToken } = await makeAgent(setup, ids));
  ids.offAgent = await disabledAgent(setup, ids);
  console.log("targets", JSON.stringify({ ...ids, agentToken: undefined }));
  ids.share = await shareLinks(setup, ids);
  await setup.close();

  for (const config of CONFIGS) {
    const { name, ...options } = config;
    const context = await checkContext(browser, options);
    await login(context);
    const page = await context.newPage();
    watch(page, name);
    for (const [label, url, selector, lands] of pages(ids)) {
      const t0 = Date.now();
      try {
        await page.goto(`${BASE}${url}`);
        await settle(page, selector);
        // a redirect (spec 14: runs filters on Home's address, the old /?pr= link) ends on its address
        if (lands && !page.url().endsWith(lands)) throw new Error(`${url} lands on ${page.url()}, not one ending ${lands}`);
      } catch (err) {
        problems.push(`${name}/${label}: ${err.message.split("\n")[0]}`);
      }
      timings[`${label}@${name}`] = Date.now() - t0;
      await page.screenshot({ animations: "disabled", path: path.join(OUT, `${label}-${name}.png`) });
    }
    for (const check of REFRESH_CHECKS) {
      const t0 = Date.now();
      try {
        await check.run(page, config, { base: BASE, out: OUT, ids, timings, problems, pages: pages(ids) });
      } catch (err) {
        problems.push(`${check.name}.cjs@${name}: ${err.message.split("\n")[0]}`);
        await page.screenshot({ animations: "disabled", path: path.join(OUT, `${check.name}-failure-${name}.png`) });
      }
      timings[`${check.name}.cjs@${name}`] = Date.now() - t0;
    }
    // interactions() signs out, so it goes last
    const checks = {
      "light-1280": [resultsFlow, studyFlow, factorGrid, judgeAuditFlow, switcher, comments, agentThread, agentsPage, chatOrder, swarm, readingTools, highlightFlow, proposalsFlow, notificationFlow, savedSearchFlow, tagsFlow, targetTagsFlow, healthShots, health, requestFlow, feedbackFlow, shareDialog, oauthConsent, setupPage, githubApp, interactions],
      "dark-1280": [resultsFlow, studyFlow, factorGrid, judgeAuditFlow, agentThread, agentsPage, readingTools, highlightFlow, proposalsFlow, notificationFlow, targetTagsFlow, healthShots, feedbackLook, oauthConsent, setupPage],
      "light-390": [resultsFlow, studyFlow, factorGrid, judgeAuditFlow, switcher, phoneProjects, phone, readingTools, highlightFlow, proposalsFlow, notificationFlow, savedSearchFlow, targetTagsFlow, healthShots, healthPhone, requestFlow, feedbackFlow, shareDialog, phoneAgents, agentThread, agentsPage, oauthConsent, setupPage, githubApp],
      "dark-390": [resultsFlow, studyFlow, factorGrid, judgeAuditFlow, switcher, phone, readingTools, highlightFlow, proposalsFlow, notificationFlow, tagsFlow, targetTagsFlow, healthShots, feedbackLook, phoneAgents, agentThread, agentsPage, oauthConsent, setupPage],
    };
    for (const check of checks[name] ?? []) {
      try {
        await check(page, ids, timings, name);
      } catch (err) {
        const waiting = err.message.split("\n").find((line) => line.includes("waiting for"));
        problems.push(`${check.name}@${name}: ${err.message.split("\n")[0]}${waiting ? ` (${waiting.trim()})` : ""}`);
        await page.screenshot({ animations: "disabled", path: path.join(OUT, `${check.name}-failure-${name}.png`) });
      }
    }
    await context.close();
    try {
      await sharedViews(browser, ids, timings, config);
    } catch (err) {
      problems.push(`sharedViews@${name}: ${err.message.split("\n")[0]}`);
    }
  }
  await unshare(browser, ids);
  await browser.close();

  const slowest = Object.entries(timings).sort((a, b) => b[1] - a[1]).slice(0, 5);
  console.log("slowest (ms):", slowest.map(([k, v]) => `${k}=${v}`).join(", "));
  console.log(`${Object.keys(timings).length} page loads, ${problems.length} problem(s)`);
  for (const p of problems) console.log("  PROBLEM", p.replace(/css_[a-z0-9]{8}_[a-z0-9]{32}/g, "css_…"));
  process.exit(problems.length ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
