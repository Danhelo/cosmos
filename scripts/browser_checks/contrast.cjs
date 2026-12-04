// UI refresh contrast check (package A): text at 4.5:1 (3:1 when large), field boundaries and meaningful
// graphics at 3:1 (docs/ui.md, "Checks").
//
// browser_check.cjs calls run() once per configuration (light and dark, 1280 and 390). It audits the pages of
// PAGES from the tour, the parts of OPENED (dialogs, sheets, menus and panels that only show after a click),
// and the shared sample signed out. Text is every text node and the text of every form control (a select's
// chosen option, a field's value or its placeholder), disabled ones included. Each failure is traced to the
// rule that decides it (the text's colour, an opacity, the background behind it, a field's edge) and that
// rule's stylesheet, and so to the package that owns it (A: tokens and kit, B: shell and its pages, C:
// reading). contrast-<config>.txt lists the failures by owner (page › kind › selector › ratio, then the
// rules); contrast-<config>.json has the same as data, and contrast-summary.txt folds the configurations of
// this run into one list per owner.
// Every failure is a problem, whoever owns it (CONTRAST_GATE, default "all": A, B, C and a rule no list names;
// a comma-separated list such as "A" narrows it, one owned by B and C together is gated by either), and so is
// a page or part of the list that cannot be audited (it does not load or open, or the tour has no such page),
// so coverage cannot shrink unseen. In the dark configurations it also checks the sky's budget (skyBudget, spec
// 19 §2.3), which is what makes auditing text against the solid --bg right; a failure there is owned by A.
// kit.cjs runs the same audit on /dev/kit, where every failure is a problem.
//
// Without a server, against a mock build (`npm run build:mock`):
//   node scripts/browser_checks/contrast.cjs [--dist web/dist-mock] [--out DIR] [--configs light-1280,...]
//                                            [--only REGEX] [--gate A,B,C]
// audits the mock app's pages of the same list (MOCK_PAGES) and exits 1 on a failure in the gate.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { REPO, mockDist, serve } = require("./mock.cjs");
const { checkContext } = require("./theme.cjs");

const STYLES = path.join(REPO, "web", "src", "styles");

// The pages of the contrast list (labels of browser_check.cjs's page tour; MOCK_PAGES has the same labels).
const PAGES = [
  "projects",
  "home",
  "runs",
  "studies",
  "run-rollback",
  "run-swarm",
  "run-results",
  "run-l2",
  "run-l2-score",
  // spec 18: the grid coloured by ops and by score, and the baseline line with no baseline (the mock's run only)
  "run-rollback-ops",
  "run-inspect-score",
  "run-no-baseline",
  "sample-l2",
  "compare-rollback",
  "transcript-rollback",
  "transcript-mockrun",
  "transcript-inspect",
  "diff",
  "timeline",
  "timeline-agents",
  "exposure",
  "branches",
  "compare-branches",
  "highlights",
  "inbox",
  "search",
  "interventions",
  "project-settings",
  "project-members",
  "project-repos",
  "project-storage",
  "project-health",
  "project-tags",
  "project-sharing",
  "project-agents",
  // spec 15: the Threads tab, an agent's turn, the Ask tab and one agent's pages
  "run-threads",
  "sample-threads",
  "thread-agent",
  "run-ask",
  "project-agent",
  "project-agent-off",
  "project-agent-new",
  "admin",
  "admin-users",
  "admin-server",
  "admin-projects",
  "admin-feedback",
  "tokens",
  "notification-settings",
  "settings-feedback",
  "connect-agent",
  "connected-apps",
  "consent-empty",
  "setup",
  "guide",
  "guide-agents",
  "study",
  "study-timeline",
  "study-review",
  "study-ledger",
  "study-transcript",
  "study-brief",
  // the study while reviewed blind (the veil) and once closed, and blind review's states (spec 17 §6.3): the
  // mock's pages only (MOCK_ONLY)
  "study-blind",
  "study-seen",
  "study-review-quote",
  "study-review-frame",
  "study-review-results",
  "study-review-many",
  // empty and edge states
  "project-empty",
  "compare",
  "search-events",
  "github-setup-empty",
  "notfound",
  // pages the tour has no label for: the command line's mock pages only (MOCK_ONLY)
  "consent",
  "admin-feedback-report",
  "guide-agents-mcp-off",
  "guide-agents-no-dcr",
  "connect-agent-mcp-off",
  "home-newcomer",
  "highlights-proposals",
  "highlights-not-right",
  // a judge audit (made by browser_check.cjs's judgeAuditFlow on a stack, which audits its own views)
  "judge-audit",
  "judge-audit-item",
  // spec 16's write-up, report views and pages (browser_checks/reports.cjs audits its own views on a stack)
  "writeup",
  "report-image",
  "report-frame",
  "page",
  "page-editor",
  // the message peek in a thread's agent answer (the mock's thread only)
  "thread-message",
  // spec 21's live runs: running, stalled and closed as partial, and a provisional sample (the mock's only)
  "run-live",
  "run-live-stalled",
  "run-live-partial",
  "sample-provisional",
];
const MOCK_ONLY = new Set(["consent", "admin-feedback-report", "guide-agents-mcp-off", "guide-agents-no-dcr", "connect-agent-mcp-off", "home-newcomer", "highlights-proposals", "highlights-not-right", "judge-audit", "judge-audit-item", "study-blind", "study-seen", "study-review-quote", "study-review-frame", "study-review-results", "study-review-many"]);
for (const label of ["writeup", "report-image", "report-frame", "page", "page-editor"]) MOCK_ONLY.add(label);
MOCK_ONLY.add("run-no-baseline");
MOCK_ONLY.add("thread-message");
for (const label of ["run-live", "run-live-stalled", "run-live-partial", "sample-provisional"]) MOCK_ONLY.add(label);

// Opens (PANEL_OPEN) or closes (PANEL_SHUT) the side panel with the page header's toggle, whichever way it starts.
const panelTo = (open) => `(() => { const b = document.querySelector('main .panel-toggle'); if (b && b.getAttribute('aria-expanded') === '${!open}') b.click(); })()`;
const PANEL_OPEN = panelTo(true);
const PANEL_SHUT = panelTo(false);

// The mock's thread whose agent answer cites a message (web/src/mock/threads.ts), and that citation.
const MESSAGE_THREAD = "/runs/k7q2m4xa?panel=threads&thread=message:101:branch-1:14";
const MESSAGE_CHIP = 'a.cite-chip[href="/samples/101?branch=branch-1#msg-9"]';

// Marks the write-up's chip of a call (`call N`), whose card unfurls the call's cells.
const CALL_CHIP = "[...document.querySelectorAll('.writeup a.cite-chip')].find((a) => /^call \\d+$/.test(a.textContent.trim()))?.setAttribute('data-call', '')";

// Parts of a page that show only after a click: audited after a fresh load of that page. `from` is the page's
// label, `label` the one the audit reports under, `steps` open it (click: the first visible match; press: a
// key; wait: a selector), `root` limits the audit to it (a modal dialog makes the page behind it inert, so
// only the dialog is read). `only` keeps it to one width. A part that does not open is a problem.
const OPENED = [
  // the comforts (RULINGS seventh round): a focused column handle's line, the evidence and message peeks, the outline
  { from: "transcript-rollback", label: "panel-handle-focus", only: "1280", steps: [{ eval: PANEL_OPEN }, { wait: "aside.side-panel > .column-handle" }, { eval: "document.querySelector('aside.side-panel > .column-handle').focus()" }, { wait: "aside.side-panel > .column-handle:focus-visible" }], root: ".side-panel" },
  { from: "writeup", label: "writeup-peek", only: "1280", steps: [{ hover: ".writeup a.num-link" }, { wait: ".peek" }], root: ".peek" },
  { from: "writeup", label: "writeup-peek-call", only: "1280", steps: [{ eval: CALL_CHIP }, { hover: ".writeup a.cite-chip[data-call]" }, { wait: ".peek .unfurl-cells" }], root: ".peek" },
  { from: "writeup", label: "writeup-outline-marked", only: "1280", steps: [{ eval: "window.scrollTo(0, document.documentElement.scrollHeight)" }, { wait: ".report-rail .doc-outline a[aria-current=location]" }], root: ".report-rail .doc-outline" },
  { from: "writeup", label: "writeup-outline-fold", only: "390", steps: [{ click: ".doc-outline-fold > summary" }, { wait: ".doc-outline-fold[open] a" }], root: ".doc-outline-fold" },
  { from: "thread-message", label: "thread-message-peek", only: "1280", steps: [{ hover: MESSAGE_CHIP }, { wait: ".peek .peek-message-text" }], root: ".peek" },
  {
    from: "thread-message",
    label: "thread-message-peek-rewrite",
    only: "1280",
    steps: [
      { fill: ["aside.side-panel textarea[placeholder='Reply, or @ an agent']", "The post [#4](/samples/101?branch=branch-1&kind=channel#msg-4)."] },
      { click: "aside.side-panel button.composer-send[aria-label='Send']" },
      { hover: "aside.side-panel a.cite-chip[href='/samples/101?branch=branch-1&kind=channel#msg-4']" },
      { wait: ".peek .peek-message-text" },
    ],
    root: ".peek",
  },
  { from: "thread-message", label: "thread-message-peek-missing", only: "1280", steps: [{ eval: `location.assign(${JSON.stringify(`${MESSAGE_THREAD}&mock_missing=1`)})` }, { wait: MESSAGE_CHIP }, { hover: MESSAGE_CHIP }, { wait: ".peek .peek-message-failed" }], root: ".peek" },
  { from: "project-agent-off", label: "project-agent-off-open", steps: [{ click: ".agent-page summary:has-text('Switch on')" }, { wait: ".agent-page .agent-switch" }] },
  { from: "project-agent", label: "project-agent-delete-open", steps: [{ click: ".agent-page summary:has-text('Delete')" }, { wait: ".agent-page button:has-text('Delete @')" }] },
  { from: "project-agent", label: "project-agent-delete-dialog", steps: [{ click: ".agent-page summary:has-text('Delete')" }, { click: ".agent-page button:has-text('Delete @')" }, { wait: "dialog[open]" }], root: "dialog[open]" },
  { from: "thread-agent", label: "thread-agent-trace", steps: [{ click: ".agent-turn .trace-toggle" }, { wait: ".agent-turn .trace-step" }] },
  // the shell (spec 14): the sidebar's switcher, account menu and bell, the palette, the side panel, the phone's
  // Menu sheet and the rail's overlay sidebar (at 1000px: `width` resizes the page for the part)
  { from: "home", label: "switcher-open", steps: [{ click: ".switcher > summary" }, { wait: ".switcher[open] .switcher-menu" }], root: ".switcher[open] .switcher-menu" },
  { from: "home", label: "avatar-menu-open", only: "1280", steps: [{ click: ".user-menu > summary" }, { wait: ".user-menu [role=menu]" }], root: ".user-menu .popover-panel" },
  { from: "home", label: "bell-open", steps: [{ click: ".bell > summary" }, { wait: ".bell[open] .bell-menu" }], root: ".bell[open] .bell-menu" },
  { from: "home", label: "palette-open", steps: [{ blur: true }, { press: "Control+k" }, { wait: "dialog.palette[open] .palette-row" }], root: "dialog.palette" },
  { from: "home", label: "panel-open", only: "1280", steps: [{ eval: PANEL_OPEN }, { wait: "aside.side-panel .side-panel-body" }], root: ".side-panel" },
  { from: "home", label: "menu-sheet-open", only: "390", steps: [{ click: "header.topbar-phone button[aria-label='Menu']" }, { wait: "dialog.menu-sheet[open]" }], root: "dialog.menu-sheet" },
  { from: "home", label: "sidebar-overlay", only: "1280", steps: [{ eval: PANEL_SHUT }, { width: 1000 }, { click: "nav.app-nav-rail .app-nav-toggle" }, { wait: "nav.app-nav-overlay" }], root: "nav.app-nav-overlay" },
  { from: "runs", label: "runs-filters-sheet", only: "390", steps: [{ click: "main .filter-bar-open" }, { wait: "dialog[open]" }], root: "dialog[open]" },
  {
    from: "run-results",
    label: "run-results-compare",
    steps: [{ click: ".results-table tbody tr:nth-child(1) td:nth-of-type(1) .results-pick input" }, { click: ".results-table tbody tr:nth-child(2) td:nth-of-type(1) .results-pick input" }, { wait: ".results-pickbar .results-pickbar-actions button" }],
  },
  { from: "study-review", label: "study-review-answered", steps: [{ click: ".review-answers button:has-text(\"Can't tell\")" }, { wait: ".review-mark-done" }] },
  // the veil's button, when there is one: on a stack the tour's admin starts blind review at the tour's
  // study-review and keeps the reveal of the next configuration; on the mock the study under ?mock_blind=1
  { from: "study", label: "study-veil-open", steps: [{ eval: "document.querySelector('.study-veil button')?.click()" }, { wait: ".claim-card" }] },
  { from: "study-blind", label: "study-blind-open", steps: [{ click: ".study-claims-main .study-veil button" }, { wait: ".claim-card" }] },
  { from: "run-results", label: "judge-audit-dialog", steps: [{ click: ".results-judge button:has-text('Audit this judge')" }, { wait: "dialog[open] .callout" }], root: "dialog[open]" },
  { from: "judge-audit", label: "judge-audit-cells", steps: [{ click: ".audit-cells > summary" }, { wait: ".audit-cells[open] li" }] },
  { from: "run-rollback", label: "run-share-dialog", steps: [{ click: "main .page-head button:has-text('Share')" }, { wait: "dialog[open]" }], root: "dialog[open]" },
  {
    from: "transcript-rollback",
    label: "feedback-dialog",
    steps: [
      { click: ".user-menu > summary", only: "1280" },
      { click: "[role=menuitem]:has-text('Send feedback')", only: "1280" },
      { click: "header.topbar-phone button[aria-label='Menu']", only: "390" },
      { click: "dialog.menu-sheet .menu-sheet-item:has-text('Send feedback')", only: "390" },
      { wait: "dialog[open]:not(.menu-sheet)" },
    ],
    root: "dialog[open]:not(.menu-sheet)",
  },
  { from: "transcript-rollback", label: "sample-share-dialog", steps: [{ click: "main .sample-head button:has-text('Share')" }, { wait: "dialog[open]" }], root: "dialog[open]" },
  { from: "transcript-rollback", label: "sample-overflow-menu", steps: [{ click: "main .sample-head .overflow-menu > summary" }, { wait: ".overflow-menu-panel [role=menuitem]" }], root: ".overflow-menu-panel" },
  { from: "transcript-rollback", label: "reproduce-dialog", steps: [{ click: "main .sample-head .overflow-menu > summary" }, { click: "[role=menuitem]:has-text('Reproduce')" }, { wait: "dialog[open]" }], root: "dialog[open]" },
  { from: "transcript-rollback", label: "compare-with-open", only: "1280", steps: [{ click: "main .sample-head .overflow-menu > summary" }, { click: "[role=menuitem]:has-text('Compare with')" }, { wait: "dialog.compare-with-dialog[open] .compare-choices" }], root: "dialog.compare-with-dialog[open]" },
  { from: "transcript-rollback", label: "keys-overlay", only: "1280", steps: [{ blur: true }, { press: "Shift+?" }, { wait: "dialog[open]" }], root: "dialog[open]" },
  { from: "transcript-rollback", label: "highlight-dialog", steps: [{ click: "main button.msg-hl" }, { wait: "dialog[open]" }], root: "dialog[open]" },
  // the sample's side panel (spec 18 §2.2: spec 14's panel on members' pages) on its Details tab, and on phones
  // its sheet on Threads and on Details
  { from: "transcript-rollback", label: "sample-panel-details", only: "1280", steps: [{ eval: PANEL_OPEN }, { click: "aside.side-panel [role=tab]:has-text('Details')" }, { wait: "aside.side-panel #side-panel-details .side-block" }], root: ".side-panel" },
  { from: "transcript-rollback", label: "sample-sheet-threads", only: "390", steps: [{ click: "main button.panel-toggle" }, { wait: "dialog.panel-sheet[open] [role=tab]" }, { click: "dialog.panel-sheet[open] [role=tab]:has-text('Threads')" }, { wait: "dialog.panel-sheet[open] .threads-tab" }], root: "dialog.panel-sheet[open]" },
  // the run page's grid view panel and its tag dialog (spec 18 §2.1)
  { from: "run-rollback", label: "run-grid-view", steps: [{ click: ".grid-view > summary" }, { wait: ".grid-view[open] .grid-view-body" }], root: ".grid-view-panel" },
  { from: "transcript-rollback", label: "message-actions-hover", only: "1280", steps: [{ hover: ".vrow[id^=msg-] .msg-head" }, { wait: ".vrow[id^=msg-]:hover .msg-actions" }], root: ".vrow[id^=msg-]:hover" },
  { from: "run-rollback", label: "run-tag-dialog", steps: [{ click: "main .run-head .overflow-menu > summary" }, { click: "[role=menuitem]:has-text('Add a tag')" }, { wait: "dialog.tag-add-dialog[open]" }], root: "dialog.tag-add-dialog[open]" },
  {
    from: "timeline-agents",
    label: "timeline-agents-open",
    steps: [{ click: ".lanes-bar", only: "1280" }, { click: ".lanes-list-toggle", only: "390" }, { wait: ".lanes-detail" }],
  },
  { from: "transcript-rollback", label: "sample-sheet-details", only: "390", steps: [{ click: "main button.panel-toggle" }, { wait: "dialog.panel-sheet[open] [role=tab]" }, { click: "dialog.panel-sheet[open] [role=tab]:has-text('Details')" }, { wait: "dialog.panel-sheet[open] #side-panel-details .side-block" }], root: "dialog.panel-sheet[open]" },
];

// The theme someone picks with the toggle (data-theme), against the system's: a rule that asks the system
// (prefers-color-scheme) instead of reading the tokens shows here.
const FLIP = "document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark'";
for (const from of ["transcript-rollback", "run-rollback", "project-health", "runs"]) OPENED.push({ from, label: `${from}-other-theme`, steps: [{ eval: FLIP }] });

// The shared sample (signed out), and its phone sheet.
const SHARED_OPENED = [{ label: "shared-sample-notes", only: "390", steps: [{ click: "main .rail-open:has-text('Notes')" }, { wait: "dialog[open]" }], root: "dialog[open]" }];

// The mock app's pages for the same labels (web/src/mock fixtures), for the command line.
const MOCK_PAGES = [
  ["projects", "/", "ul.project-grid .project-card"],
  ["home", "/p/evals-lab", "main .home-runs"],
  ["runs", "/p/evals-lab/runs", "table.table tbody tr"],
  ["studies", "/p/evals-lab/studies", "main .studies-table, main .studies-card, main .empty-title"],
  ["run-rollback", "/runs/k7q2m4xa", ".grid-table"],
  ["run-swarm", "/runs/s8w4rm2x", ".grid-table .sample-star"],
  ["run-results", "/runs/l2gr1d4m?tab=results", ".results-table .results-count"],
  ["run-l2", "/runs/l2b0ard7", ".grid-factors"],
  ["run-l2-score", "/runs/l2b0ard7?colour=score&target=carol", ".grid-table .star-value, .grid-stacked .sample-star"],
  ["run-rollback-ops", "/runs/k7q2m4xa?colour=ops", ".grid-table .sample-star"],
  ["run-inspect-score", "/runs/i5n3pq7t?colour=score", ".grid-table .sample-star"],
  ["run-no-baseline", "/runs/n0b4s3ln", ".baseline-line:not([aria-busy])"],
  ["sample-l2", "/samples/801", ".meta-badge-factor"],
  ["compare-rollback", "/runs/k7q2m4xa/compare", ".verdict"],
  ["transcript-rollback", "/samples/101", "[id^=msg-]"],
  ["transcript-mockrun", "/samples/216", "[id^=msg-]"],
  ["transcript-inspect", "/samples/501", "[id^=msg-]"],
  ["diff", "/samples/101?tab=diff", "main .diff-row, main table"],
  ["timeline", "/samples/101?tab=timeline", ".timeline-lane"],
  ["timeline-agents", "/samples/201?tab=timeline", ".agent-lanes"],
  ["exposure", "/samples/101?tab=exposure", ".exposure-table tbody tr"],
  ["branches", "/samples/101?tab=branches", ".react-flow__node"],
  ["compare-branches", "/compare?a=101:branch-0&b=101:branch-1&kind=channel", ".diff-row"],
  ["highlights", "/p/evals-lab/highlights", "main .hl-card, main .hl-welcome"],
  // proposals waiting with Confirm and Not right; Both, with a proposal marked not right (spec 12 §12.4)
  ["highlights-proposals", "/p/evals-lab/highlights?confirmed=false", "main .hl-decide"],
  ["highlights-not-right", "/p/evals-lab/highlights?confirmed=any", "main .hl-card .badge-danger"],
  ["inbox", "/inbox", "main h1"],
  ["search", "/p/evals-lab/search?q=reviewer", "main mark"],
  ["interventions", "/p/evals-lab/interventions", "main table tbody tr"],
  ["project-settings", "/p/evals-lab/settings", "main .section-nav"],
  ["project-members", "/p/evals-lab/settings/members", "main .section-nav"],
  ["project-repos", "/p/evals-lab/settings/repos", "main .section-nav"],
  ["project-storage", "/p/evals-lab/settings/storage", "main .section-nav"],
  ["project-health", "/p/evals-lab/settings/health", "main .section-nav"],
  ["project-tags", "/p/evals-lab/settings/tags", "main .section-nav"],
  ["project-sharing", "/p/evals-lab/settings/sharing", "main .section-nav"],
  ["project-agents", "/p/evals-lab/agents", ".agents-page .agent-list .agent-card"],
  ["run-threads", "/runs/k7q2m4xa?panel=threads", ".threads-tab .thread-row"],
  ["sample-threads", "/samples/101?panel=threads", ".threads-tab .thread-row"],
  ["thread-agent", "/runs/k7q2m4xa?panel=threads&thread=run%3Ak7q2m4xa", ".thread-view .agent-turn"],
  ["run-ask", "/runs/k7q2m4xa?panel=ask", ".ask-tab"],
  ["project-agent", "/p/evals-lab/agents/triage", ".agent-page .agent-section"],
  ["project-agent-off", "/p/evals-lab/agents/judge-old", ".agent-page"],
  ["project-agent-new", "/p/evals-lab/agents/new?runner=bridge", "form[aria-labelledby=new-agent-heading]"],
  ["admin", "/admin", "main h1"],
  ["admin-users", "/admin/users", "main table"],
  ["admin-server", "/admin/server", "main h1"],
  ["admin-projects", "/admin/projects", "main h1"],
  ["admin-feedback", "/admin/feedback", "main h1"],
  ["tokens", "/settings/tokens", "main h1"],
  ["notification-settings", "/settings/notifications", "table.prefs-table"],
  ["settings-feedback", "/settings/feedback", "main h1"],
  ["connect-agent", "/settings/agents/connect", ".client-guide .steps"],
  ["connected-apps", "/settings/connected-apps", "main h1"],
  ["consent-empty", "/oauth/consent", "main .empty-title"],
  ["setup", "/setup?mock_setup=code", ".setup-steps .setup-step"],
  ["guide", "/guide", ".guide-step"],
  ["guide-agents", "/guide/agents", ".guide-step"],
  ["guide-glossary", "/guide/glossary", ".glossary-title"],
  ["run-inspect-agent", "/runs/b4sh7ask", ".grid-table .sample-star"],
  ["study", "/studies/st4dy7ab", ".claim-card"],
  ["study-blind", "/studies/st4dy7ab?mock_blind=1", ".study-veil"],
  ["study-seen", "/studies/st4dy7ab?mock_seen=1", ".claim-card"],
  ["study-timeline", "/studies/st4dy7ab?tab=search", ".study-launch"],
  ["study-review", "/studies/st4dy7ab/review?claim=7", ".review-claim"],
  ["study-review-quote", "/studies/st4dy7ab/review?claim=5", ".quote-card"],
  ["study-review-frame", "/studies/st4dy7ab/review/samples/101?claim=5", "[id^=msg-]"],
  ["study-review-results", "/studies/st4dy7ab/review?mock_answered=all", ".review-results"],
  ["study-review-many", "/studies/st4dy7ab/review?mock_claims=24", ".review-claim"],
  ["study-ledger", "/studies/st4dy7ab?tab=ledger", ".study-ledger table tbody tr"],
  ["study-transcript", "/studies/st4dy7ab?tab=transcript", "[id^=msg-]"],
  ["study-brief", "/studies/st4dy7ab?tab=brief", ".study-text"],
  ["project-empty", "/p/playground", "main .first-run, main .empty-title"],
  ["compare", "/compare", "main form.compare-pick"],
  ["search-events", "/p/evals-lab/search?mode=events&op=rewrite_message", "main table tbody tr"],
  ["github-setup-empty", "/github/setup", "main .empty-title, main #github-app-heading"],
  ["notfound", "/no/such/page", "main .empty-title"],
  ["consent", "/oauth/consent?request=demo", ".consent-title"],
  ["admin-feedback-report", "/admin/feedback/7", "main h1"],
  ["guide-agents-mcp-off", "/guide/agents?mock_mcp=off", "main .mcp-status"],
  ["guide-agents-no-dcr", "/guide/agents?mock_mcp=no-dcr", "main .mcp-status"],
  ["connect-agent-mcp-off", "/settings/agents/connect?mock_mcp=off", "main .mcp-status"],
  ["home-newcomer", "/?mock_me=newcomer", "main .hero h1"],
  ["judge-audit", "/p/evals-lab/review/1", ".audit-reveal tbody tr"],
  ["judge-audit-item", "/p/evals-lab/review/1/6", "#audit-ask-question"],
  // spec 16 (the study shows by default: spec 17's veil holds only under ?mock_blind=1)
  ["writeup", "/studies/st4dy7ab?tab=writeup", ".writeup-row"],
  ["report-image", "/runs/k7q2m4xa/reports/screenshots/grid.png", "main img"],
  ["report-frame", "/runs/k7q2m4xa/reports/report.html", "iframe.report-frame"],
  ["page", "/pages/32", "article.writeup"],
  ["page-editor", "/pages/new?run=k7q2m4xa", ".page-editor"],
  ["thread-message", MESSAGE_THREAD, MESSAGE_CHIP],
  // spec 21 (?mock_live=hold keeps the scripted run where every visit starts: 7 of 18 done, 2 running)
  // the stars, not the counts in the band: the grid comes after the project's settings, as on a ready run
  ["run-live", "/runs/l7v3k9qz?mock_live=hold", ".sample-star"],
  ["run-live-stalled", "/runs/l2s9t4hw", ".sample-star"],
  ["run-live-partial", "/runs/l5p8r1dm", ".run-live-callout"],
  ["sample-provisional", "/samples/9108?mock_live=hold", ".sample-provisional"],
];
const MOCK_SHARED = "/s/css_demo0001_0123456789abcdefghijklmnopqrstuv";

// ------------------------------------------------------------------ who owns a stylesheet (docs/ui.md)

const OWNERS = { A: "tokens and kit", B: "shell, lists, run, settings, admin, account", C: "reading" };
const OWNED = {
  A: ["tokens.css", "base.css", "index.css", "motion.css", "ui/", "pages/dev-kit.css"],
  B: ["shell.css", "palette.css", "side-panel.css", ...["projects", "studies", "home", "runs", "run", "stars", "grid", "run-compare", "interventions", "search", "inbox", "settings", "admin", "account", "setup", "guide"].map((p) => `pages/${p}.css`)],
  C: [...["sample", "transcript", "diff", "branches", "timeline", "exposure", "highlights", "share", "comments", "judge-audit", "study", "review"].map((p) => `pages/${p}.css`), "vendor/"],
};

/** The package that owns a stylesheet (a path under web/src/styles), or "?" for one no list names yet. */
function ownerOf(file) {
  if (!file) return "?";
  for (const [owner, files] of Object.entries(OWNED)) if (files.some((f) => (f.endsWith("/") ? file.startsWith(f) : file === f))) return owner;
  return "?";
}

/** The owners whose failures are problems: CONTRAST_GATE (A, B, C, comma-separated, or "all"), default all. */
function gate(value = process.env.CONTRAST_GATE) {
  if (!value || value.trim() === "all") return ["A", "B", "C", "?"];
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

/** Whether a failure's owner is gated: "B+C" (rules of both take part) is gated when B or C is. */
const gatedOwner = (owner, gated) => owner.split("+").some((o) => gated.includes(o));

// ------------------------------------------------------------------ the stylesheets' sources

/** A selector as both sides write it: no space around combinators and commas, no quotes, lower case. */
const norm = (sel) =>
  sel
    .replace(/["']/g, "")
    .replace(/\s*([>+~,()])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/(^|[^:]):(before|after|first-line|first-letter)\b/g, "$1::$2")
    .trim()
    .toLowerCase();

/** The selector list's parts, split at commas outside parentheses. */
function parts(list) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  out.push(list.slice(start));
  return out.map((p) => p.trim()).filter(Boolean);
}

let cachedIndex = null;
/**
 * What the page's stylesheets came from, for the audit: the files of each layer in index.css's import order
 * (the build keeps one `@layer` block per file, in that order), the stylesheet that a lazily loaded component
 * brings (its chunk is named after the component), and every file's selectors (normalised), to check a rule
 * against the file its position names.
 */
function sourceIndex() {
  if (cachedIndex) return cachedIndex;
  const files = {};
  const layerOf = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".css")) {
        const rel = path.relative(STYLES, full).split(path.sep).join("/");
        const css = fs.readFileSync(full, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
        files[rel] = selectorsOf(css);
        const layer = css.match(/@layer\s+([a-z-]+)\s*\{/) ?? css.match(/layer\(([a-z-]+)\)/);
        if (layer) layerOf[rel] = layer[1];
      }
    }
  };
  if (fs.existsSync(STYLES)) walk(STYLES);
  const layers = {};
  const indexCss = path.join(STYLES, "index.css");
  if (fs.existsSync(indexCss)) {
    for (const [, imported] of fs.readFileSync(indexCss, "utf8").matchAll(/@import\s+["']\.\/([^"']+)["']/g)) {
      const layer = layerOf[imported];
      if (layer) (layers[layer] ??= []).push(imported);
    }
  }
  // stylesheets a component imports itself, by the component's name (its chunk's name)
  const chunks = {};
  const src = path.join(REPO, "web", "src");
  const scan = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "styles" && entry.name !== "node_modules") scan(full);
      } else if (/\.tsx?$/.test(entry.name) && entry.name !== "main.tsx") {
        for (const [, css] of fs.readFileSync(full, "utf8").matchAll(/^import\s+["']([^"']+\.css)["']/gm)) {
          const rel = path.relative(STYLES, path.resolve(path.dirname(full), css)).split(path.sep).join("/");
          chunks[entry.name.replace(/\.tsx?$/, "")] = rel;
        }
      }
    }
  };
  scan(src);
  cachedIndex = { files, layers, chunks };
  return cachedIndex;
}

/** The normalised selector parts of a stylesheet's style rules. */
function selectorsOf(css) {
  const out = new Set();
  let buf = "";
  let quote = null;
  for (const ch of css) {
    if (quote) {
      if (ch === quote) quote = null;
      buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === "{") {
      const prelude = buf.trim();
      if (prelude && !prelude.startsWith("@") && !/^(from|to|\d+%)/.test(prelude)) for (const p of parts(prelude)) out.add(norm(p));
      buf = "";
    } else if (ch === "}" || ch === ";") buf = "";
    else buf += ch;
  }
  return [...out];
}

// ------------------------------------------------------------------ the audit

/**
 * The contrast failures on the page as it is: [{ kind, selector, ratio, need, text, owner, causes }]. Text is
 * each element with a text node of its own and each form control's text (a select's chosen option, the value of
 * an input or textarea, else its placeholder in the ::placeholder colour), disabled controls included: the
 * colour and the backgrounds behind it composited as the browser paints them, every element on the way a group
 * faded by its opacity (a faded control fades its fill and its text together; elements over a background image
 * are skipped); fields are the borders of enabled input, select and textarea against their fill and the
 * background around them; graphics are the health and toast icons, health bar segments, status, chip and tag
 * dots, and the agents timeline's bars and post dots. `root` limits it to one part of the page. Each failure's `causes` are the rules that decide it
 * (colour, opacity, background, edge) with their stylesheet and owner; `owner` is the package to fix it: the
 * page's (B or C) when one of its rules takes part, else A's. Animations still running are finished first.
 */
async function audit(page, root = "body") {
  const index = sourceIndex();
  return page.evaluate(
    ({ root, index, owned }) => {
      // the final look: a fade or a slide still running (a toast coming in, a dialog opening) is finished first
      for (const a of document.getAnimations()) {
        try {
          if (a.playState === "running" && Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish();
        } catch {
          // an animation that cannot finish stays as it is
        }
      }
      // ---- colour arithmetic
      const parse = (value) => {
        let m = value.match(/^rgba?\(([^)]*)\)$/);
        if (m) {
          const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
          return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
        }
        m = value.match(/^color\(srgb ([^)]*)\)$/);
        if (m) {
          const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number);
          return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 };
        }
        return null;
      };
      const over = (top, bottom) => ({
        r: top.r * top.a + bottom.r * (1 - top.a),
        g: top.g * top.a + bottom.g * (1 - top.a),
        b: top.b * top.a + bottom.b * (1 - top.a),
        a: 1,
      });
      // `top` over `bottom` when both may be translucent (source-over)
      const mix = (top, bottom) => {
        const a = top.a + bottom.a * (1 - top.a);
        if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
        const ch = (k) => (top[k] * top.a + bottom[k] * bottom.a * (1 - top.a)) / a;
        return { r: ch("r"), g: ch("g"), b: ch("b"), a };
      };
      const CLEAR = { r: 0, g: 0, b: 0, a: 0 };
      const WHITE = { r: 255, g: 255, b: 255, a: 1 };
      const lum = (c) => {
        const ch = (v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
      };
      const ratio = (a, b) => {
        const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
        return (x + 0.05) / (y + 0.05);
      };
      // the colour behind `el`: its own background and its ancestors', composited up to the first opaque one;
      // null when a background image is in the way
      const behind = (el, own = true) => {
        const layers = [];
        for (let node = own ? el : el.parentElement; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.backgroundImage !== "none") return null;
          const bg = parse(style.backgroundColor);
          if (bg && bg.a > 0) layers.push(bg);
          if (bg && bg.a >= 1) break;
        }
        let colour = { r: 255, g: 255, b: 255, a: 1 };
        for (const layer of layers.reverse()) colour = over(layer, colour);
        return colour;
      };
      const opacity = (el) => {
        let o = 1;
        for (let node = el; node; node = node.parentElement) o *= Number(getComputedStyle(node).opacity);
        return o;
      };
      // What the browser paints for `ink` (a text colour) on `el`, and for its background, as { fg, bg }: from
      // the element up, each one a group (what it holds over its own background) faded by its opacity, over the
      // page's white. null when a background image is in the way.
      const paint = (el, ink) => {
        let fg = ink;
        let bg = CLEAR;
        let opaque = false;
        for (let node = el; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (!opaque && style.backgroundImage !== "none") return null;
          const own = parse(style.backgroundColor) ?? CLEAR;
          fg = mix(fg, own);
          bg = mix(bg, own);
          const o = Number(style.opacity);
          if (o < 1) {
            fg = { ...fg, a: fg.a * o };
            bg = { ...bg, a: bg.a * o };
          }
          if (own.a >= 1) opaque = true;
        }
        return { fg: mix(fg, WHITE), bg: mix(bg, WHITE) };
      };
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const style = getComputedStyle(el);
        return style.visibility !== "hidden" && !el.closest("[hidden], [inert], details:not([open]) > :not(summary)");
      };
      const name = (el) => {
        const part = (node) => node.tagName.toLowerCase() + [...node.classList].slice(0, 2).map((c) => `.${c}`).join("");
        const parent = el.parentElement && el.parentElement !== document.body ? `${part(el.parentElement)} > ` : "";
        return parent + part(el);
      };

      // ---- the rules of the page, with their layer and stylesheet
      const norm = (sel) =>
        sel
          .replace(/["']/g, "")
          .replace(/\s*([>+~,()])\s*/g, "$1")
          .replace(/\s+/g, " ")
          .replace(/(^|[^:]):(before|after|first-line|first-letter)\b/g, "$1::$2")
          .trim()
          .toLowerCase();
      const split = (list) => {
        const out = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < list.length; i++) {
          if (list[i] === "(") depth++;
          else if (list[i] === ")") depth--;
          else if (list[i] === "," && depth === 0) {
            out.push(list.slice(start, i));
            start = i + 1;
          }
        }
        out.push(list.slice(start));
        return out.map((p) => p.trim()).filter(Boolean);
      };
      const known = Object.fromEntries(Object.entries(index.files).map(([f, sels]) => [f, new Set(sels)]));
      const ownerOf = (file) => {
        if (!file) return "?";
        for (const [owner, files] of Object.entries(owned)) if (files.some((f) => (f.endsWith("/") ? file.startsWith(f) : file === f))) return owner;
        return "?";
      };
      // which file a rule is in: the file its position names when that file has the selector, else the one
      // file of its layer that has it
      const fileOf = (selector, layer, guess) => {
        const want = split(selector).map(norm);
        const has = (f) => known[f] && want.every((p) => known[f].has(p));
        if (guess && has(guess)) return guess;
        const top = (layer || "").split(".")[0];
        const candidates = Object.keys(known).filter((f) => has(f) && (!top || (index.layers[top] ?? []).includes(f) || !Object.values(index.layers).flat().includes(f)));
        return candidates.length === 1 ? candidates[0] : guess ?? candidates[0] ?? null;
      };
      let ranks = { "": 99 };
      const rules = [];
      let order = 0;
      const walk = (list, layer, file, top) => {
        const seen = {};
        for (const rule of list) {
          if (rule.constructor.name === "CSSLayerStatementRule" && !layer) {
            ranks = Object.fromEntries(rule.nameList.map((n, i) => [n, i]));
            ranks[""] = 99;
          } else if (rule.constructor.name === "CSSLayerBlockRule") {
            let f = file;
            if (top && !file) {
              seen[rule.name] = (seen[rule.name] ?? -1) + 1;
              f = (index.layers[rule.name] ?? [])[seen[rule.name]] ?? null;
            }
            walk(rule.cssRules, layer ? `${layer}.${rule.name}` : rule.name, f, false);
          } else if (rule.constructor.name === "CSSMediaRule") {
            if (matchMedia(rule.media.mediaText).matches) walk(rule.cssRules, layer, file, false);
          } else if (rule.constructor.name === "CSSSupportsRule") {
            if (CSS.supports(rule.conditionText)) walk(rule.cssRules, layer, file, false);
          } else if (rule.constructor.name === "CSSImportRule") {
            if (rule.styleSheet) walk(rule.styleSheet.cssRules, rule.layerName ?? layer, file, false);
          } else if (rule.constructor.name === "CSSStyleRule") {
            rules.push({ selector: rule.selectorText, style: rule.style, layer: layer ?? "", guess: file, order: order++ });
          } else if (rule.cssRules) walk(rule.cssRules, layer, file, false);
        }
      };
      for (const sheet of document.styleSheets) {
        let list;
        try {
          list = sheet.cssRules;
        } catch {
          continue;
        }
        const node = sheet.ownerNode;
        const dev = node && node.dataset && node.dataset.viteDevId ? node.dataset.viteDevId.split("/styles/").pop() : null;
        const chunk = sheet.href ? (sheet.href.match(/\/([A-Za-z]+)-[\w-]+\.css$/) ?? [])[1] : null;
        walk(list, null, dev ?? (chunk && chunk !== "index" ? index.chunks[chunk] ?? null : null), true);
      }

      // ---- the cascade, enough to name the rule that wins
      const skip = (s, i) => {
        while (i < s.length && /[\w-]/.test(s[i])) i++;
        return i;
      };
      const specificity = (sel) => {
        let a = 0;
        let b = 0;
        let c = 0;
        for (let i = 0; i < sel.length; ) {
          const ch = sel[i];
          if (ch === "#") {
            a++;
            i = skip(sel, i + 1);
          } else if (ch === ".") {
            b++;
            i = skip(sel, i + 1);
          } else if (ch === "[") {
            b++;
            i = sel.indexOf("]", i) + 1 || sel.length;
          } else if (ch === ":") {
            const element = sel[i + 1] === ":";
            let j = i + (element ? 2 : 1);
            const start = j;
            j = skip(sel, j);
            const pseudo = sel.slice(start, j).toLowerCase();
            let args = null;
            if (sel[j] === "(") {
              let depth = 0;
              let k = j;
              for (; k < sel.length; k++) {
                if (sel[k] === "(") depth++;
                else if (sel[k] === ")" && --depth === 0) break;
              }
              args = sel.slice(j + 1, k);
              j = k + 1;
            }
            if (element || ["before", "after", "first-line", "first-letter"].includes(pseudo)) c++;
            else if (pseudo === "where") {
              /* nothing */
            } else if (["not", "is", "has", "matches"].includes(pseudo) && args) {
              const best = split(args).map(specificity).sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2])[0] ?? [0, 0, 0];
              a += best[0];
              b += best[1];
              c += best[2];
            } else b++;
            i = j;
          } else if (/[a-zA-Z]/.test(ch)) {
            c++;
            i = skip(sel, i + 1);
          } else i++;
        }
        return [a, b, c];
      };
      // the specificity of the most specific part of the list that matches `el` (or, with `pseudo`, that styles
      // that pseudo-element of `el`, such as its ::placeholder), or null
      const matching = (el, selector, pseudo = null) => {
        let best = null;
        for (let part of split(selector)) {
          if (pseudo) {
            const tail = `::${pseudo}`;
            if (!part.toLowerCase().endsWith(tail)) continue;
            part = part.slice(0, -tail.length) || "*";
          } else if (/::/.test(part)) continue; // styles a pseudo-element, not the element
          let ok = false;
          try {
            ok = el.matches(part);
          } catch {
            ok = false;
          }
          if (!ok) continue;
          const s = specificity(part);
          if (pseudo) s[2]++;
          if (!best || s[0] > best[0] || (s[0] === best[0] && (s[1] > best[1] || (s[1] === best[1] && s[2] > best[2])))) best = s;
        }
        return best;
      };
      const before = (x, y) => {
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i];
        return false;
      };
      // a longhand set through a shorthand that holds a var() reads as "" in the CSSOM: look at the shorthands too
      const SHORTHANDS = {
        "background-color": ["background"],
        "border-top-color": ["border-top", "border-color", "border"],
      };
      const declared = (style, prop) => {
        for (const p of [prop, ...(SHORTHANDS[prop] ?? [])]) {
          const value = style.getPropertyValue(p);
          if (value) return { value, important: style.getPropertyPriority(p) === "important" };
        }
        return null;
      };
      /** The declaration of `prop` that wins on `el` (or its `pseudo` element): { selector, file, layer, value } or null (the browser's own). */
      const winner = (el, prop, pseudo = null) => {
        let best = null;
        let bestKey = null;
        const inline = el.style && !pseudo ? declared(el.style, prop) : null;
        if (inline) {
          best = { selector: "style attribute", file: null, layer: "", value: inline.value, inline: true };
          bestKey = [inline.important ? 1 : 0, 1000, 0, 0, 0, 0];
        }
        for (const rule of rules) {
          const decl = declared(rule.style, prop);
          if (!decl) continue;
          const spec = matching(el, rule.selector, pseudo);
          if (!spec) continue;
          const important = decl.important;
          const rank = ranks[rule.layer.split(".")[0]] ?? 99;
          const key = [important ? 1 : 0, important ? 100 - rank : rank, ...spec, rule.order];
          if (!bestKey || before(bestKey, key)) {
            bestKey = key;
            best = rule;
          }
        }
        if (!best) return null;
        if (best.inline) return best;
        return { selector: best.selector, layer: best.layer, value: declared(best.style, prop).value, file: fileOf(best.selector, best.layer, best.guess) };
      };
      const cause = (what, node, rule, el) => {
        const file = rule ? rule.file : null;
        return {
          what,
          node: node === el ? null : name(node),
          selector: rule ? rule.selector : "the browser's default",
          value: rule ? rule.value.trim() : "",
          file,
          owner: rule && !rule.inline ? ownerOf(file) : "?",
        };
      };
      // the rule that gives `el` its colour: its own, or the nearest ancestor's when it inherits
      const inkOf = (el, prop) => {
        for (let node = el; node; node = node.parentElement) {
          const rule = winner(node, prop);
          if (rule && !/^(inherit|unset|currentcolor)$/i.test(rule.value.trim())) return cause(prop === "color" ? "colour" : prop, node, rule, el);
          if (prop !== "color") return cause(prop, node, rule, el);
        }
        return null;
      };
      // the rule that paints the background nearest behind `el`
      const backdropOf = (el, own = true) => {
        for (let node = own ? el : el.parentElement; node; node = node.parentElement) {
          const bg = parse(getComputedStyle(node).backgroundColor);
          if (bg && bg.a > 0) return cause("background", node, winner(node, "background-color"), el);
        }
        return null;
      };
      const opacityOf = (el) => {
        const out = [];
        for (let node = el; node; node = node.parentElement) if (Number(getComputedStyle(node).opacity) < 1) out.push(cause("opacity", node, winner(node, "opacity"), el));
        return out;
      };
      const blame = (causes) => {
        const owners = [...new Set(causes.filter(Boolean).map((c) => c.owner))];
        const pages = owners.filter((o) => o !== "A" && o !== "?");
        if (pages.length) return pages.sort().join("+");
        return owners.includes("A") ? "A" : "?";
      };

      const out = [];
      const fail = (kind, el, value, need, text, causes) => {
        if (value + 0.005 >= need) return;
        const list = causes.filter(Boolean);
        out.push({ kind, selector: name(el), ratio: Math.round(value * 100) / 100, need, text: text.slice(0, 40), owner: blame(list), causes: list });
      };

      // large text needs 3:1: 24px and up, or 18.66px (14pt) and up at 600
      const large = (style) => {
        const size = parseFloat(style.fontSize);
        return size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 600);
      };
      const scope = document.querySelector(root) ?? document.body;
      for (const el of scope.querySelectorAll("*")) {
        // a textarea's text node is its first value: the controls' loop below reads what it holds now
        if (["SCRIPT", "STYLE", "SVG", "svg", "OPTION", "TEXTAREA"].includes(el.tagName)) continue;
        const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
        // text hidden from assistive technology is decoration (a separator, a glyph)
        if (!own || !visible(el) || el.closest("[aria-hidden=true]")) continue;
        if (opacity(el) < 0.05) continue;
        const style = getComputedStyle(el);
        const ink = parse(style.color);
        const seen = ink && paint(el, ink);
        if (!seen) continue;
        const need = large(style) ? 3 : 4.5;
        const value = ratio(seen.fg, seen.bg);
        if (value + 0.005 < need) fail("text", el, value, need, own, [inkOf(el, "color"), ...opacityOf(el), backdropOf(el)]);
      }
      // a form control's text: a select's chosen option, the value, else the placeholder (its own colour and
      // opacity); a disabled control's too (WCAG exempts its edge, not its text)
      const controls = "select, textarea, input:not([type=checkbox], [type=radio], [type=hidden], [type=range], [type=color], [type=file], [type=image])";
      for (const el of scope.querySelectorAll(controls)) {
        if (!visible(el) || el.closest("[aria-hidden=true]") || opacity(el) < 0.05) continue;
        const style = getComputedStyle(el);
        let text = "";
        let ink = null;
        let rule = null;
        if (el.tagName === "SELECT") {
          if (el.multiple || el.size > 1) continue; // a list box: its options are drawn as elements of their own
          text = (el.selectedOptions[0]?.textContent ?? "").trim();
          ink = parse(style.color);
        } else if (el.value) {
          text = el.value;
          ink = parse(style.color);
        } else if (el.placeholder) {
          const ph = getComputedStyle(el, "::placeholder");
          text = el.placeholder;
          ink = parse(ph.color);
          if (ink) ink = { ...ink, a: ink.a * Number(ph.opacity || 1) };
          const r = winner(el, "color", "placeholder");
          rule = cause("placeholder colour", el, r, el);
        }
        if (!text.trim() || !ink) continue;
        const seen = paint(el, ink);
        if (!seen) continue;
        const need = large(style) ? 3 : 4.5;
        const value = ratio(seen.fg, seen.bg);
        if (value + 0.005 < need) fail(el.disabled ? "disabled control" : "control text", el, value, need, text, [rule ?? inkOf(el, "color"), ...opacityOf(el), backdropOf(el)]);
      }
      // a disabled control's edge is exempt (WCAG 1.4.11: inactive components); its text is not
      const fields = "input:not([type=checkbox], [type=radio], [type=hidden], [type=range], [type=color], :disabled), select:not(:disabled), textarea:not(:disabled)";
      for (const el of scope.querySelectorAll(fields)) {
        if (!visible(el)) continue;
        const style = getComputedStyle(el);
        const edge = parse(style.borderTopColor);
        const fill = behind(el);
        const around = behind(el, false);
        if (!edge || !fill || !around || parseFloat(style.borderTopWidth) === 0) continue;
        const value = Math.min(ratio(over(edge, fill), fill), ratio(over(edge, around), around));
        if (value + 0.005 < 3) fail("field", el, value, 3, "", [inkOf(el, "border-top-color"), backdropOf(el), backdropOf(el, false)]);
      }
      // the health marks (spec 18: the stars of the grid, the level stars, the runs list's strips) draw their shape in
      // currentColor, so their ink is their colour, against the tile or row behind them
      const graphics = ".health-icon, .toast-icon, .health-seg, .star-mark, .level-star, .strip-star, .status-dot, .chip-dot, .chip-agent-dot, .dot, .lanes-bar, .lanes-post";
      for (const el of scope.querySelectorAll(graphics)) {
        if (!visible(el) || opacity(el) < 0.05) continue;
        const style = getComputedStyle(el);
        const icon = el.matches(".health-icon, .toast-icon");
        const star = el.matches(".star-mark, .level-star, .strip-star");
        const ink = parse(icon || star ? style.color : style.backgroundColor);
        // a bar's segments fill its track, so they are seen against what is around the bar (the kit's HealthBar)
        const seg = el.matches(".health-seg");
        const around = seg ? behind(el.parentElement, false) : behind(el, icon);
        if (!ink || !around || ink.a === 0) continue;
        const value = ratio(over(ink, around), around);
        if (value + 0.005 < 3) fail("graphic", el, value, 3, "", [inkOf(el, icon || star ? "color" : "background-color"), ...opacityOf(el), seg ? backdropOf(el.parentElement, false) : backdropOf(el, icon)]);
      }
      // a column handle draws its line in its ::after (2px; --focus while focused): a graphic against the column
      for (const el of scope.querySelectorAll(".column-handle")) {
        if (!visible(el)) continue;
        const ink = parse(getComputedStyle(el, "::after").backgroundColor);
        const around = behind(el.parentElement, false);
        if (!ink || !around || ink.a === 0) continue;
        const value = ratio(over(ink, around), around);
        if (value + 0.005 < 3) fail("graphic", el, value, 3, "", [backdropOf(el.parentElement, false)]);
      }
      return out;
    },
    { root, index, owned: OWNED },
  );
}

/** What decides a failure, in one line: "colour pages/run.css .seg-count (var(--fg-muted)) · …". */
const why = (f) =>
  (f.causes ?? [])
    .map((c) => `${c.what} ${c.file ?? (c.selector === "style attribute" ? "inline" : "?")} ${c.selector}${c.node ? ` (on ${c.node})` : ""}${c.value ? ` = ${c.value}` : ""}`)
    .join(" · ");

/** One line per failure: page › kind › selector › ratio (need) "text", and with `detail` the rules behind it. */
const lines = (label, failures, detail = false) =>
  failures.map((f) => `${label} › ${f.kind} › ${f.selector} › ${f.ratio} (need ${f.need})${f.text ? ` "${f.text}"` : ""}${detail && f.causes?.length ? `\n      ${why(f)}` : ""}`);

/**
 * Collects one configuration's results and writes contrast-<config>.txt and .json. Its problems are the
 * failures with a gated owner and every page or part that could not be audited.
 */
class Report {
  constructor(config, gated) {
    this.config = config;
    this.gated = gated;
    this.failures = [];
    this.audited = [];
    this.missed = [];
  }
  add(label, failures) {
    this.audited.push(label);
    for (const f of failures) this.failures.push({ page: label, ...f });
  }
  miss(label, why) {
    this.missed.push(`${label} not audited: ${why}`);
  }
  byOwner() {
    const out = {};
    for (const f of this.failures) (out[f.owner] ??= []).push(f);
    return out;
  }
  summary() {
    const by = this.byOwner();
    const counts = ["A", "B", "C", ...Object.keys(by).filter((o) => !["A", "B", "C"].includes(o))].map((o) => `${o} ${(by[o] ?? []).length}`).join(", ");
    return `${this.audited.length} page(s) and part(s) audited, ${this.failures.length} failure(s) (${counts}; gate: ${this.gated.join(",")})${this.missed.length ? `, ${this.missed.length} not audited` : ""}`;
  }
  write(dir) {
    const by = this.byOwner();
    const out = [`contrast@${this.config}: ${this.summary()}`, ""];
    for (const owner of [...new Set(["A", "B", "C", ...Object.keys(by)])]) {
      const list = by[owner] ?? [];
      const title = owner.split("+").map((o) => `${o} (${OWNERS[o] ?? "owner unknown: a stylesheet no list names"})`).join(" and ");
      out.push(`== ${title}: ${list.length}${gatedOwner(owner, this.gated) ? " (gated)" : ""}`);
      for (const f of list) out.push(...lines(f.page, [f], true));
      out.push("");
    }
    if (this.missed.length) out.push("== not audited (problems)", ...this.missed, "");
    out.push(`audited: ${this.audited.join(", ")}`);
    fs.writeFileSync(path.join(dir, `contrast-${this.config}.txt`), out.join("\n") + "\n");
    fs.writeFileSync(path.join(dir, `contrast-${this.config}.json`), JSON.stringify({ config: this.config, gate: this.gated, audited: this.audited, missed: this.missed, failures: this.failures }, null, 1) + "\n");
  }
  problems() {
    return [...this.failures.filter((f) => gatedOwner(f.owner, this.gated)).map((f) => `${lines(f.page, [f])[0]} [${f.owner}: ${why(f)}]`), ...this.missed];
  }
}

/**
 * contrast-summary.txt: the reports of this run's configurations (`configs`; the reports of other runs in
 * `dir` are left out) folded into one list per owner, one line per failing element and rule (with the
 * configurations, pages and ratios), so each package sees its own work.
 */
function summarise(dir, configs) {
  const rows = new Map();
  for (const config of configs) {
    const file = path.join(dir, `contrast-${config}.json`);
    if (!fs.existsSync(file)) continue;
    const report = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const f of report.failures) {
      const key = `${f.owner}\t${f.kind} › ${f.selector}\t${why(f)}`;
      const row = rows.get(key) ?? { configs: new Set(), pages: new Set(), ratios: new Set(), need: f.need };
      row.configs.add(report.config);
      row.pages.add(f.page);
      row.ratios.add(f.ratio);
      rows.set(key, row);
    }
  }
  const out = [`contrast: ${rows.size} failing element(s) and rule(s) in this run's ${configs.join(", ")}`, ""];
  for (const owner of [...new Set(["A", "B", "C", ...[...rows.keys()].map((k) => k.split("\t")[0])])]) {
    const mine = [...rows].filter(([k]) => k.split("\t")[0] === owner);
    out.push(`== ${owner} (${owner.split("+").map((o) => OWNERS[o] ?? "owner unknown").join(" and ")}): ${mine.length}`);
    for (const [key, row] of mine) {
      const [, what, rules] = key.split("\t");
      out.push(`${what} › ${[...row.ratios].sort((a, b) => a - b).join(", ")} (need ${row.need})`, `      ${rules}`, `      on ${[...row.pages].join(", ")} in ${[...row.configs].sort().join(", ")}`);
    }
    out.push("");
  }
  fs.writeFileSync(path.join(dir, "contrast-summary.txt"), out.join("\n"));
}

// ------------------------------------------------------------------ the sky's budget (spec 19 §2.3)

// Text over the sky is audited against the solid --bg (the sky is no ancestor of any text), which is right only
// while the sky stays faint: every star (--sky-stars) at most 40 % alpha, every glow (an ellipse, --sky-glow) at
// most 8 % and never in the aurora's hue, and --fg-muted on --bg under the brightest glow still 4.5:1.
const SKY = { star: 40, glow: 8, text: 4.5 };

/** rgb(r g b / a%), rgb(r, g, b, a) and the like as { r, g, b, a } (a from 0 to 1), or null. */
function rgbOf(text) {
  const m = /rgba?\(([^)]*)\)/.exec(text || "");
  if (!m) return null;
  const [r, g, b, a] = m[1].split(/[\s,/]+/).filter(Boolean);
  const alpha = a === undefined ? 1 : a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
  const out = { r: parseFloat(r), g: parseFloat(g), b: parseFloat(b), a: alpha };
  return Object.values(out).every(Number.isFinite) ? out : null;
}

/** WCAG contrast of two opaque colours. */
function contrastOf(x, y) {
  const lum = ({ r, g, b }) =>
    [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [lum(x), lum(y)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * What breaks the sky's budget, as contrast failures owned by A (tokens): `sky` is a dark theme's computed
 * --sky-glow and --sky-stars ({ glow, stars }), `colours` the computed --fg-muted, --bg and --aurora (rgb()
 * strings). [] when it holds.
 */
function skyBudget(sky, colours) {
  const out = [];
  const fail = (token, ratio, need, text) => out.push({ kind: "sky", selector: token, ratio, need, text, owner: "A", causes: [{ what: "token", file: "tokens.css", selector: token }] });
  const [muted, bg, aurora] = [colours.fgMuted, colours.bg, colours.aurora].map(rgbOf);
  if (!muted || !bg || !aurora) return fail("--sky-glow", 0, "colours", `unreadable --fg-muted, --bg or --aurora: ${JSON.stringify(colours)}`), out;
  let worst = contrastOf(muted, bg);
  for (const [token, value] of [["--sky-glow", sky.glow], ["--sky-stars", sky.stars]]) {
    if (!value || value.trim() === "none") {
      fail(token, 0, "a sky", `no ${token} in the dark theme`);
      continue;
    }
    for (const layer of parts(value)) {
      const colour = rgbOf(layer);
      const glow = /\bellipse\b/.test(layer);
      if (!colour) {
        fail(token, 0, "an rgb() colour", `a layer whose colour cannot be read: ${layer.slice(0, 60)}`);
        continue;
      }
      const pct = Math.round(colour.a * 1000) / 10;
      if (pct > (glow ? SKY.glow : SKY.star)) fail(token, pct, `≤ ${glow ? SKY.glow : SKY.star}%`, `${glow ? "a glow" : "a star"} at ${pct}%: ${layer.slice(0, 60)}`);
      if (!glow) continue;
      if (colour.r === aurora.r && colour.g === aurora.g && colour.b === aurora.b) fail(token, pct, "not the aurora", `a glow in the aurora's hue: ${layer.slice(0, 60)}`);
      const under = { r: colour.r * colour.a + bg.r * (1 - colour.a), g: colour.g * colour.a + bg.g * (1 - colour.a), b: colour.b * colour.a + bg.b * (1 - colour.a) };
      worst = Math.min(worst, contrastOf(muted, under));
    }
  }
  worst = Math.round(worst * 100) / 100;
  if (worst + 0.005 < SKY.text) fail("--sky-glow", worst, SKY.text, "--fg-muted on --bg under the brightest glow");
  return out;
}

/** Reads the sky and the colours it is measured with on `page` and adds the budget to `report` (dark only). */
async function auditSky(page, cfg, report) {
  if (cfg.colorScheme !== "dark") return;
  try {
    const read = await page.evaluate(() => {
      const probe = document.createElement("span");
      document.body.append(probe);
      const colour = (token) => {
        probe.style.color = `var(${token})`;
        return getComputedStyle(probe).color;
      };
      const root = getComputedStyle(document.documentElement);
      const out = { sky: { glow: root.getPropertyValue("--sky-glow"), stars: root.getPropertyValue("--sky-stars") }, fgMuted: colour("--fg-muted"), bg: colour("--bg"), aurora: colour("--aurora") };
      probe.remove();
      return out;
    });
    report.add("sky-budget", skyBudget(read.sky, read));
  } catch (err) {
    report.miss("sky-budget", err.message.split("\n")[0]);
  }
}

const fits = (part, cfg) => !part.only || cfg.name.includes(part.only);

/** Runs a part's steps. */
async function open(page, part, cfg) {
  const steps = part.steps.filter((s) => !s.only || cfg.name.includes(s.only));
  for (const step of steps) {
    if (step.click) await page.locator(`${step.click} >> visible=true`).first().click({ timeout: 5000 }); else if (step.press) await page.keyboard.press(step.press);
    else if (step.blur) await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    else if (step.eval) await page.evaluate(step.eval);
    else if (step.hover) await page.locator(`${step.hover} >> visible=true`).first().hover({ timeout: 5000 });
    else if (step.fill) await page.locator(`${step.fill[0]} >> visible=true`).first().fill(step.fill[1], { timeout: 5000 });
    else if (step.width) await page.setViewportSize({ width: step.width, height: page.viewportSize().height });
    else if (step.wait) await page.locator(step.wait).first().waitFor({ timeout: 10000 });
  }
}

async function load(page, url, selector) {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  await page.locator(selector).first().waitFor({ timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 }).catch(() => undefined);
}

/** Audits `pages` ([label, url, selector]) and their OPENED parts on `page` into `report`. */
async function auditPages(page, cfg, pages, report) {
  for (const [label, url, selector] of pages.filter(([l]) => PAGES.includes(l))) {
    try {
      await load(page, url, selector);
      report.add(label, await audit(page));
    } catch (err) {
      report.miss(label, err.message.split("\n")[0]);
      continue;
    }
    for (const part of OPENED.filter((p) => p.from === label && fits(p, cfg))) {
      const size = page.viewportSize();
      try {
        await load(page, url, selector);
        await open(page, part, cfg);
        report.add(part.label, await audit(page, part.root ?? "body"));
      } catch (err) {
        report.miss(part.label, `(from ${label}) ${err.message.split("\n")[0]}`);
      } finally {
        if (part.steps.some((s) => s.width)) await page.setViewportSize(size);
      }
    }
  }
}

/** The shared sample, signed out, in a context of the configuration's own. */
async function auditShared(browser, cfg, url, report) {
  const { name, ...options } = cfg;
  const context = await checkContext(browser, options);
  try {
    const page = await context.newPage();
    try {
      await load(page, url, "[id^=msg-]");
      report.add("shared-sample", await audit(page));
    } catch (err) {
      report.miss("shared-sample", err.message.split("\n")[0]);
      return;
    }
    for (const part of SHARED_OPENED.filter((p) => fits(p, cfg))) {
      try {
        await load(page, url, "[id^=msg-]");
        await open(page, part, cfg);
        report.add(part.label, await audit(page, part.root ?? "body"));
      } catch (err) {
        report.miss(part.label, err.message.split("\n")[0]);
      }
    }
  } finally {
    await context.close();
  }
}

/** The pages of PAGES that `labels` (a tour) has not got: each one is a problem, as a page that does not load. */
function absent(labels, report) {
  for (const label of PAGES) if (!MOCK_ONLY.has(label) && !labels.includes(label)) report.miss(label, "the page tour has no page by this label");
}

// the configurations this process has audited, for contrast-summary.txt (browser_check calls run() per one)
const ran = [];

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[], pages?: [string, string, string][] }} ctx
 */
async function run(page, cfg, ctx) {
  if (!ctx.pages) return;
  const report = new Report(cfg.name, gate());
  absent(
    ctx.pages.map(([label]) => label),
    report,
  );
  await auditPages(
    page,
    cfg,
    ctx.pages.map(([label, url, selector]) => [label, `${ctx.base}${url}`, selector]),
    report,
  );
  await auditSky(page, cfg, report);
  const token = ctx.ids && ctx.ids.share && ctx.ids.share.sample && ctx.ids.share.sample.token;
  if (token) await auditShared(page.context().browser(), cfg, `${ctx.base}/s/${token}`, report);
  else report.miss("shared-sample", "the tour made no share link for the sample");
  report.write(ctx.out);
  if (!ran.includes(cfg.name)) ran.push(cfg.name);
  summarise(ctx.out, ran);
  for (const p of report.problems()) ctx.problems.push(`contrast.cjs@${cfg.name}: ${p}`);
  console.log(`contrast@${cfg.name}: ${report.summary()}; see contrast-${cfg.name}.txt`);
}

/**
 * The gate's own logic on made-up results, so a change to it cannot quietly pass every page: a joint owner is
 * gated by either package, the default gate takes every owner, a page that was not audited is a problem, and
 * the summary reads this run's configurations only. Returns what is wrong ([] when nothing is). kit.cjs and
 * the command line run it.
 */
function selfTest() {
  const wrong = [];
  const expect = (ok, msg) => ok || wrong.push(`contrast.cjs self-test: ${msg}`);
  expect(gatedOwner("B+C", ["A", "B", "C"]) && gatedOwner("B+C", ["C"]) && !gatedOwner("B+C", ["A"]) && gatedOwner("A", gate("all")), "a joint owner B+C is not gated by B or C alone");
  const failure = (owner) => ({ kind: "text", selector: "p.x", ratio: 3.1, need: 4.5, text: "x", owner, causes: [] });
  const report = new Report("light-1280", gate("A,B,C"));
  report.add("runs", [failure("B+C"), failure("C"), failure("?")]);
  report.miss("admin-users", "Timeout");
  const found = report.problems();
  expect(found.length === 3, `gate A,B,C: ${found.length} problem(s) from a B+C and a C failure, an unowned one and a page not audited (want 3)`);
  expect(found.some((p) => p.startsWith("admin-users not audited")), "a page that was not audited is not a problem");
  const all = new Report("light-1280", gate(""));
  all.add("runs", [failure("A"), failure("?")]);
  expect(all.problems().length === 2, `the default gate: ${all.problems().length} problem(s) from an A and an unowned failure (want 2)`);
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "contrast-self-"));
  try {
    for (const [config, owner] of [["light-1280", "A"], ["dark-390", "B"]]) {
      const r = new Report(config, ["A"]);
      r.add("runs", [failure(owner)]);
      r.write(dir);
    }
    summarise(dir, ["light-1280"]);
    const summary = fs.readFileSync(path.join(dir, "contrast-summary.txt"), "utf8");
    expect(/^contrast: 1 failing/.test(summary) && summary.includes("light-1280") && !summary.includes("dark-390"), "the summary folds in a report of another run");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // the sky's budget: today's dark sky holds; a bright star, a strong glow, a teal glow and a glow that drowns
  // the muted text are each caught
  const colours = { fgMuted: "rgb(141, 151, 183)", bg: "rgb(7, 10, 20)", aurora: "rgb(111, 231, 221)" };
  const star = (a) => `radial-gradient(circle at 6% 38%, rgb(236 239 250 / ${a}%) 0 1px, transparent 1.6px)`;
  const glow = (rgb, a) => `radial-gradient(ellipse 55% 45% at 92% 4%, rgb(${rgb} / ${a}%), transparent 70%)`;
  // the layers given, sorted into the two tokens; a token given no layer keeps today's value
  const split = (...layers) => ({
    glow: layers.filter((l) => l.includes("ellipse")).join(", ") || glow("199 214 255", 6),
    stars: layers.filter((l) => !l.includes("ellipse")).join(", ") || star(40),
  });
  const sky = (...layers) => skyBudget(split(...layers), colours).map((f) => f.need);
  expect(sky(star(40), glow("199 214 255", 6), glow("157 177 255", 6)).length === 0, `the dark sky breaks its own budget: ${sky(star(40), glow("199 214 255", 6)).join(", ")}`);
  expect(sky(star(45)).join() === "≤ 40%", `a star at 45 % is not caught (${sky(star(45))})`);
  expect(sky(glow("199 214 255", 10)).join() === "≤ 8%", `a glow at 10 % is not caught (${sky(glow("199 214 255", 10))})`);
  expect(sky(glow("111 231 221", 6)).join() === "not the aurora", `a teal glow is not caught (${sky(glow("111 231 221", 6))})`);
  expect(skyBudget(split(glow("236 239 250", 8)), { ...colours, fgMuted: "rgb(80, 88, 112)" }).some((f) => f.need === SKY.text), "muted text under the brightest glow is not measured");
  expect(skyBudget({ glow: "none", stars: "none" }, colours).length === 2, "a dark theme without a sky passes");
  expect(skyBudget({ ...split(), stars: "none" }, colours).map((f) => f.selector).join() === "--sky-stars", "a dark theme without its stars passes");
  return wrong;
}

// ------------------------------------------------------------------ command line: a mock build, no server

const CONFIGS = [
  { name: "light-1280", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "dark-1280", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "light-390", viewport: { width: 390, height: 844 }, colorScheme: "light", isMobile: true, hasTouch: true },
  { name: "dark-390", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
];

async function main(argv) {
  const arg = (key, fallback) => {
    const i = argv.indexOf(`--${key}`);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/, or pass --dist DIR");
  const out = path.resolve(arg("out", "contrast-mock"));
  fs.mkdirSync(out, { recursive: true });
  const only = arg("only") ? new RegExp(arg("only")) : null;
  const names = (arg("configs") || CONFIGS.map((c) => c.name).join(",")).split(",");
  const gated = gate(arg("gate"));
  const wrong = selfTest();
  for (const w of wrong) console.log(`  PROBLEM ${w}`);
  const { chromium } = require("playwright");
  const server = await serve(dist);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  let problems = wrong.length;
  const done = [];
  try {
    for (const cfg of CONFIGS.filter((c) => names.includes(c.name))) {
      const { name, ...options } = cfg;
      const context = await checkContext(browser, options);
      const page = await context.newPage();
      page.on("pageerror", (err) => console.log(`  ${name}: page error: ${err.message}`));
      const report = new Report(name, gated);
      if (!only) absent(MOCK_PAGES.map(([label]) => label), report);
      const pages = MOCK_PAGES.filter(([label]) => !only || only.test(label)).map(([label, url, selector]) => [label, `${base}${url}`, selector]);
      await auditPages(page, cfg, pages, report);
      if (!only || only.test("sky-budget")) await auditSky(page, cfg, report);
      if (!only || only.test("shared-sample")) await auditShared(browser, cfg, `${base}${MOCK_SHARED}`, report);
      await context.close();
      report.write(out);
      done.push(name);
      summarise(out, done);
      const found = report.problems();
      problems += found.length;
      console.log(`contrast@${name}: ${report.summary()}`);
      for (const p of found) console.log(`  PROBLEM ${p}`);
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  console.log(`reports in ${out} (contrast-summary.txt: this run's configurations, by owner)`);
  return problems ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(2);
    },
  );
}

module.exports = { run, audit, lines, why, ownerOf, gate, gatedOwner, Report, summarise, selfTest, sourceIndex, skyBudget, PAGES, MOCK_ONLY, OPENED, MOCK_PAGES };
