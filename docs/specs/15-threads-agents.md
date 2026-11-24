# 15 Threads, Markdown answers, agent traces, Ask, Agents page

Status: proposed (night sky redesign) · Depends on: [14](14-shell-home-palette.md) (side panel frame,
`web/src/lib/sidePanel.ts`: `usePanel`, `openPanel`, `setTabCount`, `hold`; routes, sidebar, the Home Agents
block), [16](16-reports.md) (the `block` target, its resolver, labels and places, and its enum value in
`0030`), [17](17-study-review.md) (the veil: `studies.has_seen`, `studies.veiled_idx`, the `seen` flag),
[19](19-motion-detail.md) (motion tokens, `Satellite`, `.prose`, `.serif`, empty drawings) · Used by:
[14](14-shell-home-palette.md) (agent activity, `now`, `last_answer`), [16](16-reports.md) (the Markdown
renderer with `renderText`, `renderLink` and `renderImage`, citation chips, `ThreadView`, `Composer`,
`threadKey`), [17](17-study-review.md) (claim threads through `openThread`, the brief's Markdown),
[18](18-run-sample-pages.md) (`ThreadsTab`, `ThreadList`, `threadKey`, `GET /api/threads`, `toPlainText`), live
runs later (the live stream) · Migrations: `0025_threads`, `0026_agent_steps`, `0027_asks`, written by package
`00-schema` from §4.2 · Boards: `Sample.dc.html` (thread
open in the side panel), `Agents.dc.html`, `Main.dc.html` (the panel on Home)

## 1. Goal and what changes for the person using it

Threads become the place where people and agents work together, on the model of an agent in a Slack thread.

- Any thread on any target (run, sample, branch, message, range of messages, study, claim, write-up block)
  can be resolved and reopened. Resolved threads fold to one line.
- Comments and agent answers render a safe subset of Markdown: headings, lists, tables, code, links, quotes.
  A link to a message becomes a chip that jumps there. Transcripts stay plain text.
- An agent at work is visible: its current step shows live, its answer carries a trace of what it read
  (steps, time, tokens), it can be stopped, and any answer can be asked again.
- The side panel's Ask tab is a private conversation with a project agent about the page you are on. It
  stays private until you move it into a thread.
- Agents get their own place in the navigation: each agent as a teammate with what it is doing now, and one
  page per agent that keeps every setting of today's settings tab.
- One generic live stream (named streams with sequence numbers, read after a cursor, one SSE endpoint)
  carries threads and agent traces now and live runs later.
- Human first: on a study the person is reviewing blind (spec 17's veil; RULINGS sixth round), its threads and
  the Ask tab are held, and the server sends nothing of them.

What does not change: who may comment (any member who can open the project), who may mention whom, the loop
guards, the credentials policy, the inbox API and MCP tools of spec 05 (they only grow), and the secret scan
on everything an agent or a person posts.

## 2. What you see

Copy in quotes is exact. `<x>` is a value. Counted numbers are IBM Plex Mono with tabular figures. Names of
places (`branch-1`, `#16`, `r9`) are mono. Times are relative ("2m ago", "5h ago", "yesterday", then a date)
with the full date in `title`. Sizes are tokens from `tokens.css` (spec 19 adds `--lh-prose-14`); no other
value is used.

### 2.1 Where threads show

Spec 14 owns the side panel frame (`web/src/lib/sidePanel.ts`): its tabs "Threads", "Ask", "Details", its
width, ⌘J, the drawer and the phone sheet, the URL parameter `panel`, the tab count, `hold`, and where it is
not shown (outside a project, on share links, in the review layout). This spec owns what is inside the Threads
and Ask tabs (`ThreadsTab`, `AskTab`), and the read-only thread list that spec 18 places on share links
(2.14). `ThreadsTab` calls spec 14's `setTabCount("threads", n)` with the number of open threads in scope
(spec 14 hides it at 0).

A page tells the panel what it is about through spec 14's `usePanel({kind, scope, context, targets, …})`
(5.4). `ThreadsTab` lists the threads of its `scope`:

| Page (spec 14's `scope`) | The Threads tab shows |
| --- | --- |
| Home (`{project}`) | spec 14's Agents block above (`threadsLead`, 2.3), then the open threads of the project |
| Runs, Studies, Interventions, Highlights, Search, Agents (`{project}`) | the open threads of the project |
| Run (`{run}`) | the run's own thread, then a group "In this run's samples": every thread on the run's samples, branches, messages and ranges, then the block threads of the run's documents (spec 16) |
| Sample (`{sample}`) | the sample's own thread, then a group "On <branch>" (the branch being read, the `branch` entry of `targets`: its own thread, then its message and range threads by first `seq`), then one line "Also on" with the other branches' keys (each a link to that branch of the sample) and counts; then spec 18's "Highlights here" (`threadsAfter`) |
| Study (`{study}`), seen | the study's own thread, the claims' threads by `idx`, then the block threads of the study's documents (spec 16) |
| Study, not seen | the panel shows spec 17's `hold` (its `Veil`) instead of this tab (spec 14); `ThreadsTab` is not rendered and the server sends none of these threads (4.12) |
| A report or write-up page of spec 16 | the scope of the run or study that holds the document (`{run}` or `{study}`), so its block threads list with the rest; spec 16 opens the selected block's thread |
| Blind review | no panel (spec 14's review layout) |
| Share link pages | no panel; spec 18 places the read-only `ThreadList` (2.14) |

The order of rows is the server's (4.1). The client never reorders them; it only replaces rows that change.

### 2.2 The threads list (the tab's default view, `.threads-tab`)

1. **Head row.** When the page passes `targets` (spec 14's `ThreadTarget[]`), a button "New thread" (kit
   `Button`, secondary, `sm`), right aligned:
   - one target (the run page, the study page): it opens the thread view on that target at once;
   - several (the sample page passes the sample, the branch being read and, when there is one, the selected
     message or range): it opens a kit `Menu` with "On this sample" and "On <branch>" (the sample and branch
     entries; messages and ranges are started from the transcript: `c`, the range bar, spec 18).
   No button without `targets` (project-wide pages) and none for blocks (spec 16's block "Comment" starts
   those).
2. **Open rows** (`.thread-row`, each a button). Padding `--s-8` `--s-12`, radius `--r-10`, hover
   `--surface-hover`. Three lines:
   - `--text-12`, `--fg-muted`: the anchor label (2.9), " · ", up to three participant avatars (kit
     `Avatar` 20: people round, agents the agent tile of 2.17) and "+<n>" beyond three; the last activity time
     right aligned. The anchor label is one line with an ellipsis; its full text is in `title`;
   - the first comment as plain text (`toPlainText`, mentions kept as `@handle`), `--text-14`, at most two
     lines (`line-clamp`), then an ellipsis;
   - the state, `--text-12`: "<Agent> is answering" (`--aurora`) while a mention in it is open; "mentions
     you · <time>" (`--accent`) when the newest comment that mentions the viewer is newer than the viewer's own
     last comment there; "<Agent> answered · <time>" when the newest comment is an agent's; "Draft" when the
     viewer has unsent text there; otherwise "<n> replies" (`--fg-muted`; nothing when there are none).
   No satellite on rows: the live indicator belongs to the turn (2.6).
3. **Resolved rows.** When the scope has resolved threads, a text button "Resolved <n>" (`aria-expanded`)
   follows the open rows. It unfolds the resolved threads below it as one-line rows
   (`.thread-row.is-resolved`): a 12 px drawn check, "Resolved", " · ", the anchor label, " · ", "<login>",
   " · ", the time; all `--fg-muted`. Folded again by the same button.
4. **Empty.** No thread at all in scope: kit `EmptyState` with spec 19's drawing `clear` and the label "No
   threads here"; on a sample page its line is today's hint "Press c on a message, or Shift-click a second #
   to comment on a range." Only resolved threads: one muted line "No open threads", then "Resolved <n>".
5. **Loading:** kit `Skeleton` `rows={3}` (still, no shimmer). **Error:** the kit error box "Couldn't load the
   threads." with "Try again".
6. **Very many.** Project scope: the first 50, then a button "Show more" (the next 50). Page scopes load
   every thread (at most 500); when the server says `truncated`, one muted line under the list: "Showing the
   500 newest threads".
7. **After the list**, the page's `threadsAfter` node when it passes one (spec 18's "Highlights here" on the
   sample page).

### 2.3 Home

Spec 14 owns Home's panel (14 §2.8): its Agents block (`components/home/AgentsBlock.tsx`,
`section.home-agents`, `a.home-agent`) renders above this tab's list as `threadsLead`, and Home's "Ask box" is
the Ask tab itself (2.10). This spec gives that block its data and words:

- `GET /api/projects/{slug}/agents` returns each `Agent` with `activity`, `now`, `last_answer` and
  `last_seen_at` (4.3); `GET /api/projects/{slug}/shell` adds `activity` to each of its agents (15-C, one hunk
  in `api/home.py` after 14-A).
- `web/src/lib/agents.ts` exports `activityLabel(agent)` ("working", "ready", "away", "needs an API key"),
  `satelliteState(activity)` (spec 19 §2.2.6's mapping: `working` → `working`, `ready` → `idle`, `away`,
  `needs_key` and `off` → `away`), `turnSatellite(status)` (the same section's mapping for a turn:
  `delivered` and `working` → `working`; `answered` → `done`; the rest → `idle`), `nowLine(agent)` (the step line of 2.6, "Read messages · branch-2", never a
  raw tool name or arguments; "working" alone for a private ask or a thread the viewer may not see),
  `answeredLine(agent)` ("answered on <anchor label> · <time>") and `seenLine(agent)` ("seen <time>" or
  "never connected").
- The default agent of every Ask entry (2.10 item 1) is `defaultAskAgent(project, agents)` in the same file;
  spec 14's palette Ask row applies the same rule to `/shell`'s agents.

### 2.4 The thread view (`section.thread-view`)

`data-target="<target_type>:<target_id>"` and `aria-label="Thread on <anchor label>"`. The component is
`ThreadView` (`components/threads/ThreadView.tsx`, `{target: ThreadTarget; onBack?: () => void; readOnly?:
boolean}`): the Threads tab shows it, and spec 16 puts it in a write-up's rail (`BlockThread`), where it has no
"All threads" button (no `onBack`).

1. **Head.** A text button "All threads" (back to the list), then `h3` (`tabindex="-1"`, one line, ellipsis,
   full text in `title`) "on <anchor label>". The anchor label
   is a link that shows the target: a message or range jumps there on the sample page (spec 18's jump), with
   the view kept (`kind`, and the agent of the per-agent view); in another view it reads as 2.9 says and the
   link switches view. Right aligned: "Resolve" (kit `Button`, secondary, `sm`, check icon) or, on a resolved
   thread, "Reopen". Not shown to CI bot users, or on a thread with no live comment.
2. **Loading:** kit `Skeleton` `rows={3}` under the head. **Error:** the kit error box "Couldn't load this
   thread." with "Try again". **Gone** (a `?thread=` link to a deleted thread, or one the viewer cannot
   open, 404): kit `EmptyState` with spec 19's drawing `away`, the label "This thread is gone" and the
   button "All threads".
3. **The thread**, top to bottom, in posting order, except that an agent's turn stays where it started
   (2.6). Hairlines between items meet the panel's edges.
   - A person's comment (`.comment`): kit `Avatar` 28 (an agent's comment outside a turn, such as L2's imported
     annotations or a `post_comment`: the agent tile, the tag "agent" (`.badge-agent`) after the name, and a
     second `.comment-meta` line: `@handle` when the name differs, the turn head's `<where>` without `via`,
     "in reply to <name>" when it applies, then "via <app>"), login (600), time (`--text-12`, `--fg-muted`),
     "(edited)" when edited, and "via <app>" (`.comment-via`, `--fg-muted`) when it was posted through an
     MCP app. Then the body as Markdown (2.7). When it answers a comment that is not directly above it, a
     muted line "in reply to <name>" above the body (`.comment-meta`). The "More" button (`···`,
     `aria-label="More actions on <name>'s comment"`) shows on hover and on `:focus-within` and is always in
     the tab order. It opens a kit `Menu`: "Copy link" (spec 19's M19 check), "Edit" and "Delete…" for
     whoever may change it (today's server rule, `api/comments.py:173-175`: its author, the owner of the agent
     that wrote it, a project admin). "Edit" opens the composer in place with the body, "Save" and "Cancel".
     "Delete…" asks with kit `ConfirmDialog`: title "Delete this comment?", button "Delete".
   - cosmos's own comment (auto-triage, `author.kind = "system"`): one muted mark line, no body: "Run
     ready", " · ", the agent's mention chip, " · auto-triage", the time.
   - An agent's turn (`.agent-turn`), one per agent a comment mentioned (2.6).
   - Marks (`.thread-mark`), one muted line each, among the comments in time order: "Resolved by <login> ·
     <time>" with a drawn check; "Reopened by <login> · <time>"; "Reopened by a reply · <time>".
   - Long threads: over 50 comments, the newest 50 show and a button above them reads "Show <n> earlier".
4. A comment taller than 24 rendered lines (an agent's answer: 40) is cut at a line, its last three lines
   fading out (a mask, so on any surface), and a text button "Show more" with a chevron follows under the
   text at its left edge (`aria-expanded`). Open, the whole text shows and the same button under it reads
   "Show less", chevron up; it folds the text again and, when the text's top is above the panel's top,
   scrolls the text's top back into view (a jump under reduced motion).
5. New comments from others arrive live (4.7). If the viewer has scrolled up, a button "New replies" shows
   at the bottom of the thread and scrolls down. Nothing scrolls by itself while the viewer reads.
6. The composer (2.8) at the bottom. On a resolved thread it is still there: replying reopens.
7. A thread that does not exist yet (opened from "New thread", `c`, a range or a block): the head and the
   composer only, with the composer focused. "Cancel" drops it and returns to the list (focus on "New
   thread"); Escape in the empty composer closes the panel (spec 14), which drops it and returns focus to what
   opened it (the message, or its thread marker `.msg-comments` when drawn).

### 2.5 Who may resolve and reopen, and what it does

- Anyone who may comment on the target: a member of the project (viewer, uploader, admin) or a site admin.
  Not a CI bot user, not a share link, not an agent. On a veiled thread (4.12), nobody can.
- A thread is a target: all comments with the same `(target_type, target_id)`. It is open until someone
  resolves it.
- Any new comment in a resolved thread (a person's or an agent's) reopens it, with the mark "Reopened by a
  reply". An agent still working when its thread is resolved keeps working; its answer reopens the thread.
- Resolving notifies nobody. Resolve and reopen are recorded as marks (who, when) and shown in the thread.

### 2.6 An agent's turn (`.agent-turn`)

The turn shows one mention of an agent, from the moment it is woken to its answer. It sits directly after
the comment that mentioned the agent (several agents: several turns, in mention order) and stays there; the
answer is shown inside the turn with its own time. This is the "edits its placeholder in place" model of an
agent in Slack, and keeps question and answer together when others commented meanwhile.

1. **Head.** Spec 19's `<Satellite state={turnSatellite(status)} avatarSize={20}>` around a kit `Avatar` 20
   (the agent tile, 2.17); the
   display name (600,
   one line, ellipsis, the handle `@vera` in its `title`); the tag "agent" (`.badge-agent`, `--aurora`,
   `--text-12`); then `--fg-muted`, `--text-12`: `<where>` (`.comment-meta`, one line, ellipsis, full text in
   `title`) and " · <time>". `<where>` is computed:
   - bridge: "<via> on <owner>'s machine" ("on your machine" for its owner); `via` is the runner that
     answered ("Claude Code"), else the model label;
   - hosted: "<model> · hosted";
   - external: "<via or model label> · run by <owner>".
   - a deleted agent (4.18): the same, then " · deleted" ("Claude Code · deleted"); "deleted" alone when
     nothing else is known.
2. **State line** (`.mention-state`, `role="status"`), only while there is no answer:

   | Mention status | `Satellite` state (spec 19 §2.2.6) | Line |
   | --- | --- | --- |
   | `pending` | `idle` | "Waiting for @<handle>" |
   | `delivered` | `working` | "Delivered to @<handle>" |
   | `working` | `working` | the current step: its label and, for a read, " · <target label>" ("Read messages · branch-2"); "Working" before the first step; then, muted, how long ago the latest progress came in (`progress_at`, the full date in its `title`) |
   | `stopped` | `idle`, at once (no landing) | "Stopped by <login>" |
   | `failed` | `idle`, at once (no landing) | "Couldn't answer" and, muted, the runner's note as text |
   | `expired` | `idle` | "No answer within <n> hours"; "Not woken · <reason>" for a guard ("chain limit", "thread limit", "<n> open mentions", "switched off", "deleted" for an agent deleted meanwhile, "comment deleted", "run deleted") |
   | `acked` | `idle` | "Closed without an answer" and the note, muted, when there is one |
   | `answered` | `done` (the satellite lands, M13, when this view rendered it `working`; otherwise the avatar stands alone) | no state line: the answer shows |

   The satellite is the turn's one live indicator. `Satellite` registers spec 19's live slot itself
   (`useLiveSlot("satellite", true)` while `working`) and orbits only while it holds it.
3. **Trace** (`.trace`). A disclosure button (`.trace-toggle`, `aria-expanded`, height `--h-md`, kit
   `DisclosureIcon` and a counted label): "Read <counts> in <n> steps · <duration>". `<counts>` lists the
   targets read by type, largest first, at most three types, joined "a, b and c" ("3 branches and 31
   messages"; types: runs, samples, branches, messages, studies, claims, highlights, comments, searches;
   singular for 1); with no reads, "<n> steps · <duration>". `<duration>` runs from the first step to the
   answer ("41 s", "3 m 12 s", today's `lib/agents.ts waitLabel`). While working the button reads "<n> steps
   so far" without a duration (numbers never count up). Collapsed by default; shown for every status once
   there is a step.
   Expanded: an ordered list, one row (`.trace-step`) per step:
   - a 6 px mark: a running step an `--aurora` dot; a finished read a hollow `--accent` dot; a finished write
     a filled `--accent` dot; think a ring, tool a small square, note a short dash, all three `--fg-muted`.
     Each mark carries a visually hidden word, the same word as its `title`: "read", "write", "model call",
     "tool", "note";
   - the label as plain text, and for a read or write its target as a citation chip (2.7) that opens it;
   - right aligned, Plex, `--fg-muted`: the step's duration when 1 s or more, and its tokens when known
     ("2.1k tok");
   - a failed step's label is followed by "failed" (`--danger`).
   Under the list, one muted Plex line: "<start time> to <end time>", " · <total> tokens (<in> in, <out>
   out)" when known, " · delivered <n> times" when `attempts` > 1. The list scrolls inside the panel, never
   the page (at most 200 steps, 4.3).
4. **Answer**: the agent's comment rendered as Markdown (2.7). When its first block is a paragraph of at most
   200 characters, that paragraph is the lead and has `.serif` at `--text-20` / `--lh-20` (principle 2);
   everything else is Geist. People's comments never get a serif lead. An answer a person deleted leaves the
   line "Answer deleted". The agent's owner and project admins delete an answer in a thread through the footer's
   "More" menu (the comment's own, 2.4: "Copy link", "Delete…" with the same confirm); nobody else sees the
   menu, and an ask's turn (2.10) has none.
5. **Footer** (`--text-12`; text buttons):
   - open (`pending`, `delivered`, `working`): "Stop" for whoever may (4.10). It asks nothing; the line then
     reads "Stopped by <you>";
   - finished: "Ask again"; on an answer, "Save as a highlight" before it (2.11), and in a thread a first
     button "Reply": it puts `@<handle> ` at the start of the thread's reply box (unless the draft already
     mentions the agent) and focuses it with the caret at the end, since a reply wakes only the agents it
     mentions. Not on a share link, an ask (its composer already asks a follow-up) or a deleted agent. Right aligned, Plex,
     `--fg-muted`: "<n> tokens" when known.
   - an error from Stop or Ask again (409, 422, 429): one line under the footer, `role="alert"`, reading the
     server's `detail`.

### 2.7 Markdown in comments and answers

What renders Markdown, through the one renderer of 5.1:

| Text | Renders |
| --- | --- |
| comment bodies (people's, agents', on every target, on share links too) | Markdown |
| agent answers (they are comments) and Ask messages | Markdown |
| spec 16's write-up, uploaded `.md` and pages (one block at a time) | Markdown, with spec 16's overrides (5.1) |
| spec 17's brief body | Markdown |
| transcripts, message content, tool calls, auditor rationales, claims' text, findings | plain text (unchanged) |
| highlight notes, feedback, agent descriptions, mention notes, step labels, run and study names | plain text (unchanged) |
| notification and e-mail excerpts | plain text: the raw body cut on the server (unchanged); the web app shows `toPlainText` of it (5.3) |

The look (spec 19's `.prose`, threads size: Geist `--text-14` / `--lh-prose-14`, paragraph gap `--s-12`,
`max-width: 68ch`; spec 16 adds `.prose-lg`):

- a single newline inside a paragraph is a line break;
- headings: `#` renders as `h4` at `--text-16` 600, `##` as `h5` at `--text-14` 600, `###` and deeper as `h6`
  at `--text-14` 500 `--fg-2`; a comment never outranks the panel's headings;
- lists indent `--s-20`, nest up to 4 levels; ordered lists keep their start number;
- inline code: Plex `--text-code`, `--fg` on `--surface-2`, 1 px `--border`, radius `--r-3`, padding `0
  var(--s-2)`. Never starlight, so it never looks like a chip;
- code blocks: the kit's `pre.code` (Plex `--text-12`, `--surface-2`, 1 px `--border`, radius `--r-6`,
  padding `--s-8` `--s-12`), scrolling sideways inside the block; the info string's first word as a muted
  label at the top right; the kit's `CopyButton` (icon) on hover and focus;
- tables: the kit's `.table` inside `.table-wrap` (`tabindex="0"`, `role="region"`, `aria-label="Table"`),
  scrolling sideways on its own, never the panel or the page; header cells `--text-12` `--fg-muted`, cells
  `--text-13`;
- blockquotes: a 2 px `--border-strong` rule on the left, padding-left `--s-12`, `--fg-2`;
- links: `--accent`, underlined on hover and focus; external links open in a new tab, with their host in
  `title`; in-app links stay in the app (router navigation);
- citation chips (`.cite-chip`, the kit's `CitationChip`): a recognised in-app link (5.1 "Citations") whose
  text is the URL itself or the chip's own label renders as a chip: Plex `--text-12`, `--accent` text on
  `--accent-soft`, radius `--r-4`, padding `0 var(--s-4)`, hover and focus as links. Labels: a message `#16`,
  a range `#12–18`, a moment (`?rev=`) `r11`, a branch its key (`branch-1`), a sample "sample 12", a run its
  slug, a study its slug, a claim "claim 3". `title` names what it opens ("message #16 on branch-1 of
  sample 12"; on the sample page the message's author too). A chip to a message of the sample on screen jumps
  there (spec 18's jump) without leaving the page, keeping the view and agent; any other chip navigates. On a
  share link, a chip outside the link's scope renders as its label, not a link;
- mentions: the stored ranges render as today's chips, agents `--aurora`, people `--accent`; inside code they
  stay code;
- images (`![alt](url)`) never load: they render as a link reading the alt text (or the URL when there is
  none). Spec 16 passes its own image renderer for uploaded figures;
- raw HTML is text: `<b>x</b>` shows the characters `<b>x</b>`.

### 2.8 The composer (`form.composer`)

Used by the thread view, the Ask tab and spec 16's block threads. Where it sends is a prop, not hard-wired, so
a later feature can add a destination (the brief's live steering, "To the auditor") without changing it:

```ts
export interface ComposerDestination {
  kind: string;                       // "thread" and "ask" here; later features add their own
  label: string;                      // the textarea's label (visually hidden)
  placeholder: string;
  mentions: boolean;                  // @ completion of people and agents (true for "thread" only)
  frame?: string;                     // a class for the box; none here (a later destination brings its own)
  send(body: string): Promise<void>;  // rejects with the API error; the text stays
}
export function threadDestination(target: ThreadTarget, isNew: boolean): ComposerDestination;
export function askDestination(ask: { id: number } | { context: AskContext; agent: string }): ComposerDestination;
export function Composer(p: { destination: ComposerDestination; autoFocus?: boolean; onSent?: () => void;
  draftKey: string }): JSX.Element;
```

`@` only ever completes people and project agents; a destination never makes `@` address anything else.

- A `textarea` inside a box: radius `--r-14`, 1 px `--border-strong`, `--surface`, padding `--s-8`
  `--s-12`. One line high at rest, growing with its text up to 40% of the panel's height
  (`field-sizing: content` and `max-height`, with a `rows` fallback set from the line count), then
  scrolling. The send button sits at the right end: `button[type=submit]`, `aria-label="Send"`, square
  `--h-touch-sm`, radius `--r-6`, the primary fill, an up-arrow icon.
- `threadDestination`: label (visually hidden) "Reply in this thread"; for a new thread "New thread on <anchor
  label>". Placeholder: "Reply, or @ an agent". It posts `POST /api/comments`.
- `@` completes people and agents exactly as today (`Comments.tsx:283-439`: arrows, Enter or Tab picks,
  Escape closes the list; agents show status, model label and owner).
- ⌘Enter / Ctrl+Enter sends; Enter is a new line.
- The textarea carries `data-panel-autofocus` when it should take focus on opening (an empty thread, `c`, a
  pending ask), so spec 14's panel focuses it. Escape in a composer that holds text belongs to the composer
  (it closes the `@` list, else does nothing); in an empty composer it is spec 14's and closes the panel.
- While the composer has focus, one muted `--text-12` line under it: "Markdown · ⌘↵ to send" ("Ctrl ↵" on
  other systems). Spec 14's `?` overlay gains "Comments take Markdown." on its `@` line (15-G's hunk in
  `Shortcuts.tsx`, after 14-C).
- Unsent text is kept per `draftKey` (a thread's key, or the ask's) while the page lives (today's drafts,
  `CommentPanel.tsx:54-56`).
- Server errors show under the composer (`role="alert"`); the text stays.
- A thread view on a share link has no composer.

### 2.9 Anchor labels

Computed, never written. Run: "this run" on its own page, else the run's name. Sample: "this sample", else
"<scenario> / <condition> / epoch <n>". Branch: its key. Message: "#<seq> · <author>" (the author from spec
18's transcript lib when the message is loaded, else "#<seq>"). Range: "#<from>–<to>". In another view than
the one shown, a message or range label adds today's `elsewhereLabel` (`lib/comments.ts:117`, "in channel
posts" and the like). Study: its name. Claim: "claim <idx>". Block: spec 16's `thread_label` ("<doc title>
· <block kind>"). Ask: "Private question".

### 2.10 The Ask tab (`.ask-tab`)

A private conversation with one project agent about the page you are on. `AskTab` takes the page's `context`
(spec 14's `AskContext`: `{type, id, url, label}`, `type` one of the nine `ask_context` values of 4.5) and
`targets` (for Move).

1. **Head.** The agent chip (`.ask-agent-chip`, a button): "@<handle> answers · private to you", `--aurora`
   on `--aurora-soft`, height `--h-sm`, radius `--r-full`. It opens a kit `Menu` of the project's agents
   that are switched on (avatar, handle, status: "working", "ready", "away · seen <time>", "needs an API
   key"). Choosing another agent starts a new conversation. Under the chip, one muted `--text-12` line saying
   who runs the agent: "Runs on <owner>'s machine" (bridge), "Hosted here with <owner>'s key" (hosted), "Run by
   <owner>" (external), "your" for the owner. It is how the person knows who else can see the question
   (7.3). Default agent (`defaultAskAgent`, 2.3): the last one the viewer asked in this project
   (`localStorage` `cosmos.ask.agent.{project}`, read and written in try/catch), else the first with activity
   "ready" or "working", else the first switched on by `display_name`.
2. **Conversation**: the viewer's questions (as comments, 2.4) and the agent's turns (2.6, with trace, Stop,
   Ask again, Save as a highlight). The questions' "More" menu has "Copy text" only.
3. **Composer** (2.8, `askDestination`) with the visible label "Ask about <context.label>" ("this project"
   on Home and the lists; spec 14's labels elsewhere) and placeholder "Type a question". No `@` completion
   (mentions in an ask wake and notify nobody, 4.11). While the agent's turn is open the send button is disabled with the title "Wait for the
   answer, or stop it".
4. **Actions row**, once the conversation has an answer: "Move to a thread" (secondary, `sm`), "New
   conversation" (text button), and a "More" menu: "Earlier on this page (<n>)" (a submenu of earlier
   conversations here, each "<first words of the question> · <time>"), "Delete conversation…" (kit
   `ConfirmDialog`: title "Delete this conversation?", body "It cannot be brought back.", button "Delete").
5. **Move to a thread**: a kit `Dialog` "Move to a thread": a radio list of the page's `targets` in their order
   (on a sample: "This sample", "<branch>", and the message or range asked about when there is one),
   one fixed line "Everyone in the project will see the questions, the answers and what @<handle> read.",
   buttons "Move" (primary) and "Cancel". With no `targets` (Home and the lists) the button is disabled
   with the title "Open a run, sample or study to move this into its thread". After moving, the Threads tab
   opens on that thread with the moved turns in place, and the Ask tab is empty again. A 409 shows in the
   dialog (`role="alert"`, the server's `detail`).
6. **States.** No conversation: kit `EmptyState`, drawing `first`, label "Ask about <context.label>", focus
   in the composer. Loading a conversation: kit `Skeleton` `rows={2}`. Error: the kit error box "Couldn't load
   this conversation." with "Try again". No agents in the project: "No agents in this project" and, for
   uploaders, a link "Add an agent" (`/p/:project/agents/new`). Every agent switched off: "Every agent is
   switched off".
7. **A pending question from elsewhere.** When spec 14's `openPanel("ask", undefined, {ask: {text, send}})`
   was called (the palette's Ask row), the tab takes it with `takeAsk()` (on mount and on each change of the
   panel state's `ask`), puts `text` in the composer and sends it at once when `send` is true.
8. **The veil.** On a study the viewer is reviewing blind (`blind` is `"open"`), spec 17's study page passes
   spec 14's `hold`, so the panel shows the veil instead of this tab and the palette has no Ask row. The server
   refuses asks about that study for that viewer and holds the ones asked before (4.12). A held ask the tab
   still names (its link, or the one it showed last) answers 409 `reason: "veiled"`: the tab then shows no
   conversation (the empty state of 6, not the error box) and does not hear its stream. The review layout
   has no panel at all.

### 2.11 Save as a highlight

On an agent's answer. It opens today's highlight dialog (spec 08b, `pages/sample/Highlights.tsx`) with: the
messages of the thread's target when the thread is on a message or range; otherwise the first message or range
citation in the answer; the note and tags empty. The highlight is the viewer's own (confirmed at once), not a
proposal. Not shown when the answer cites no message and the thread is not on one.

### 2.12 The Agents page (`/p/:project/agents`, `.agents-page`)

A place in the navigation (spec 14 puts "Agents" in the sidebar with the count of agents switched on).
Layout from `Agents.dc.html`: a main column (max 760 px) and an aside (300 to 360 px) at 1100 px and wider;
one column below.

1. **Header** (kit `PageHeader`): title "Agents"; meta "<n> agents", plus " · <w> working" when w > 0. One
   fixed muted line under it: "Mention an agent with @ in any thread, or ask one in the side panel (⌘J)."
2. **Agents** (`section.agent-list`, `aria-label="Agents"`): cards (`.agent-card`), working first, then
   ready, then the rest by `display_name` (the order of spec 14's Home block). Each card: radius `--r-14`,
   `--surface`, 1 px `--border`, padding `--s-16` `--s-20`:
   - kit `Avatar` 40 (the agent tile) inside `<Satellite avatarSize={40} state={satelliteState(activity)}>`;
   - line 1: the display name (`--text-16`, 600, a link to the agent's page, one line, ellipsis), the handle
     (Plex, `--fg-muted`), and right aligned the activity (`.agent-status`): "working now" (`--aurora`),
     "ready" (`--accent`), "away · seen <time>" or "away · never connected" (`--fg-muted`), "needs an API
     key" (`--notice`);
   - line 2 (`.agent-now`, `--text-14`): while working, the step line of 2.6 and " · " the thread's anchor
     label as a link ("Private question" for an ask or a hidden thread, no link); when idle, "Answered on
     <anchor label> · <time>" linking to that thread; with no answer yet, "Nothing waiting";
   - line 3 (`.agent-where`, `--text-13`, `--fg-2`, one line, ellipsis, full text in `title`): "<runner
     phrase> · <model label> · <description>", the runner phrase being "On <owner>'s machine", "Hosted here
     with <owner>'s <Provider> key" or "External · run by <owner>" ("your" for the viewer). The description
     is the owner's text;
   - footer above a hairline (`--text-12`, `--fg-muted`): "Today: <n> answers, <m> open" and, when tokens
     are known, ", <tokens> tokens" (hosted: "<used> of <daily limit> tokens"); right aligned, a link "Its
     mentions" to the agent's page. (The newest thread is line 2; it is not repeated.)
   - switched-off agents follow as compact rows (`.agent-card.agent-card-disabled`, 1 px dashed `--border`,
     tile dimmed): name, handle, and right aligned "Switched off · by <login> · <time>". Each row links to
     the agent's page.
   Only the agent that holds the live slot orbits; other working agents show a still dot at twelve o'clock
   (spec 19 M12, handled inside `Satellite`).
3. **Auto-triage** (`.auto-triage`, radius `--r-14`, `--accent-soft`, padding `--s-12` `--s-16`): "New runs
   go to @<handle> first" (the handle as its mention chip), or "Auto-triage is off". For project admins a
   text button "Change" opens a kit `Dialog` "Auto-triage" with today's help sentence ("When a run is ready,
   cosmos posts “New run ready. @agent please check it.” on the run, so the agent writes its digest there.",
   `ProjectAgentsTab.tsx:654`), today's select ("off" and every agent switched on) and "Save".
4. **Recent mentions** (`details` closed by default, summary "Recent mentions"): today's project-wide list
   (`ProjectAgentsTab.tsx:414-441`, ten rows, `.mention-history li`): status badge, the comment's first 300
   characters as plain text linking to the thread, "<author> → @<agent> · <target type> · <time>", the note.
   A private ask of someone else reads "Private question → @<agent> · <time>": no text, no author, no target,
   no link (project admins and the agent's owner see the same row), and so does the viewer's own ask while it
   is held from them (4.12). A thread veiled for the viewer (a study they are reviewing blind, 4.12) reads
   "On a study you are reviewing blind → @<agent> · <time>", no text, no link.
5. **Aside, "Add an agent"** (h2: `--text-11`, 500, uppercase, `.08em` tracking, `--fg-muted`): three links
   stacked above hairlines:
   - "Use the app you already have", with "Claude, ChatGPT, Codex, Cursor and others connect over MCP and
     sign in as you." → `/settings/agents/connect` (today's page, unchanged);
   - "Run one on your machine", with "One command wakes Claude Code, Codex or Gemini with your own login."
     and a Plex example "cosmos agent run --agent <handle> -- claude" (wraps, `overflow-wrap: anywhere`) →
     `/p/:project/agents/new?runner=bridge`;
   - "Host one here", with "Cosmos answers for the whole team with an API key you provide." →
     `/p/:project/agents/new?runner=hosted`;
   - one muted link "Or connect your own program (inbox API, webhook)" →
     `/p/:project/agents/new?runner=external`.
   Only for uploaders and admins; others see one muted line "Uploaders and admins add agents."
6. **Aside, "Your connected apps"** (h2 as above, "Manage" link right → `/settings/connected-apps`): the
   viewer's OAuth grants (`GET /api/oauth/grants`): app name (500) and, muted, "reads only" or "reads and
   comments", " · used <time>" or " · never used". Empty: "None yet".
7. **Aside, policy** (`--text-12`, `--fg-muted`): "You bring the agent and its credentials. Cosmos never
   stores or proxies a Claude or ChatGPT plan login." and a link "More" to `/guide/agents`.
8. **Empty project** (no agents): kit `EmptyState`, drawing `first`, label "No agents yet" (spec 19), line
   "Add one, then @ it in any thread.", and for uploaders the button "Add an agent"
   (`/p/:project/agents/new`).
9. **Loading:** three still placeholder cards (kit `Skeleton` `variant="card"` `rows={3}`). **Error:** the
   kit error box "Couldn't load the agents." with "Try again".

### 2.13 One agent and adding one

**One agent** (`/p/:project/agents/:handle`, `.agent-page`). Crumbs "Agents" › "@<handle>". Header: kit
`Avatar` 40 in `<Satellite avatarSize={40} state={satelliteState(activity)}>`, h1 the display name (one line, ellipsis), the handle, the activity, the
`<where>` line of 2.12 line 3. Then one column below 1100 px (the aside after the main column), two above.

- Main column:
  - "Now" (only while a mention is open): the turn's state line and step (2.6), the thread link ("Private
    question" for someone else's ask, no link), and "Stop" for whoever may (4.10).
  - "Recent work": this agent's mentions, newest first (`GET /api/projects/{slug}/mentions?agent=`, 20 per
    page, "Show more"), as `.mention-history li`: status badge, the comment as plain text (or the private or
    hidden form of 2.12 item 4), the anchor, the time, the note, "attempt <n>" when `attempts` > 1, "chain
    <d>" when `depth` > 0, and for answered ones the trace label (2.6) and tokens. Empty: one muted line "No
    mentions yet".
  - "Use" (`.agent-section`): today's 14-day table (`ProjectAgentsTab.tsx:377-412`): Day, Answers, and
    "Tokens in / out" whenever a day has tokens (any runner that reports them, 4.9).
  - "Highlights it proposed" (`.agent-section`): today's totals line (`highlightTotalsLine`), unchanged.
- Aside, shown to every member, sections in this order:
  - "Run it" (`.run-it`, bridge and external; open, a kit `Panel`): today's `RunIt` (`:70-102`), presets,
    the exact command, the MCP config or inbox calls, copy buttons. Everyone sees it, as today.
  - then disclosures (`details.agent-aside-section`, kit `DisclosureIcon`), closed by default:
    - "Model and API key" (hosted): its owner gets today's `KeyForm` (`:125-206`); others the line "Only
      <owner> sets this agent's model and key." Opens by itself when a hosted agent has no key and the viewer
      owns it;
    - "Settings" (`can_edit`): today's `SettingsForm` (`:208-316`), unchanged fields and rules;
    - "Tokens (<n>)" (`can_edit`, bridge and external only, as today `:473`): today's `Tokens`
      (`:318-375`). Opens by itself when a token was just made;
    - "Switch off" / "Switch on" (`can_edit`): today's disable and enable (`:493-514`), relabelled: button
      "Switch off" (kit `ConfirmDialog`: title "Switch off @<handle>?", body "Its tokens stop working at
      once and its open mentions expire. Its comments stay.", button "Switch off") and "Switch on"; the note
      "Switched off <time> by <login>." and " Only a project admin can switch it on again." when that holds;
    - "Delete" (`can_edit`; RULINGS eighth round, 4.18): the muted line "What it wrote stays under its
      name." and the button "Delete @<handle>" (kit `Button` `danger-ghost`; kit `ConfirmDialog`: title
      "Delete @<handle>?", body "It leaves the project for good: its tokens, key and settings are removed,
      and it cannot be mentioned or switched on again. What it wrote stays under its name.", button
      "Delete"). Afterwards the toast "Deleted @<handle>" and the Agents list, replacing the agent's page in
      the history (Back does not return to a page that is gone). It is the last disclosure: the one step
      that cannot be undone sits after the one that can.
  - A token or webhook secret just made shows above the sections in today's `ShownOnce` (`.shown-once`).
- Loading: kit `Skeleton` `variant="card"` `rows={2}`. Error: the kit error box "Couldn't load @<handle>."
  with "Try again". Unknown handle: spec 18's not-found page.

**Adding one** (`/p/:project/agents/new`, `.agent-add-page`). Without `?runner` it shows the three paths of
2.12 item 5 as large choices plus "External"; with `?runner=` it shows today's `CreateAgent` form
(`:567-637`, `form[aria-labelledby=new-agent-heading]`) for that runner, the runner picker kept. After "Add
agent" the page shows "@<handle> is ready" and, for bridge and external, the token once in `ShownOnce` with
"Run it"; for hosted, the "Model and API key" form. "Done" goes to the agent's page. Non-uploaders who open
the URL see "Uploaders and admins add agents." and a link "Agents". At 390 px the choices stack and the form
is one column.

### 2.14 Threads on share links

No side panel on share links (spec 14). Spec 18 (package 18-K) places this spec's read-only list, `<ThreadList
readOnly scope={…} />` from `components/threads/ThreadList.tsx`, on a shared run (in the run aside, or after
the tab panel on narrow screens) and in a shared sample's rail (the Notes tab, `#transcript-comments`; on
phones inside `dialog.comment-sheet`), only when the link includes comments; the place is spec 18's. With
`readOnly`, `ThreadList` reads the share token from `ShareContext` (`hooks.ts:48`), loads `GET
/api/shared/{token}/comments` (4.1), and renders `section.thread-list.is-readonly` with `aria-label="Comments"`
and the `h2` "Comments", holding every thread of the link's scope as a read-only `ThreadView`
(`section.thread-view.is-readonly`: head with the anchor label and, for a resolved thread, a muted
"Resolved"; comments and turns rendered as 2.4 and 2.6). No "New thread", no composer, no Resolve, no More
menu, no Stop, Ask again or Save as a highlight, no avatars (names only, as today), no live stream, no
`setTabCount`. Citation chips outside the link's scope are plain labels.

### 2.15 Phone layout (390 px)

- The side panel is spec 14's sheet. List rows run full width with `--s-16` gutters; the thread view fills
  the sheet; the composer sticks to the sheet's bottom above the safe-area inset; the send button stays
  `--h-touch-sm`; the textarea's font is `--text-16` (no zoom on focus).
- Tables and code blocks scroll sideways inside their own box; the sheet never scrolls sideways.
- A turn's head wraps: name and tag on the first line, `<where>` and time on the second.
- Agents page: header, cards, auto-triage, recent mentions, then the aside's sections. Card footers wrap.
- Agent page: header, then the main column, then the aside. Add page: one column.
- Touch screens (`(hover: none)`): actions that appear on hover are always visible, at `--h-touch-sm`.

### 2.16 Keyboard and focus order

- Threads list: "New thread", then each row (a button; Enter opens), then "Resolved <n>", the resolved rows,
  "Show more", then the page's `threadsAfter`. On Home spec 14's Agents block comes first.
- Opening a thread moves focus to its `h3` when it has comments, to the textarea when it is empty (today's
  rule, `CommentPanel.tsx:187-188`); the element that should take focus carries `data-panel-autofocus`, which
  spec 14's panel honours when it opens on a thread. "All threads" returns focus to the row of the thread that
  was open.
- Thread view: "All threads", the anchor link, "Resolve"/"Reopen"; per comment its links, chips and "More";
  per turn the trace toggle, the steps' chips when expanded, the answer's links and chips, "Save as a
  highlight", "Ask again" or "Stop"; "New replies" when shown; the composer and "Send".
- Resolving moves focus to "Reopen"; reopening to "Resolve". Deleting a comment moves focus to the next
  comment, else the previous, else the `h3` (`Comments.tsx:113-123`).
- `c` on a focused message (spec 18's key) opens that message's thread with the composer focused
  (`TranscriptTab.tsx:839-847`). Escape in an empty composer closes the panel (spec 14), which returns focus
  to the message, as today's Escape does (`CommentPanel.tsx:222-234`).
- Ask tab, in visual order: the agent chip; each turn (trace toggle, answer links and chips, "Save as a
  highlight", "Ask again" or "Stop"); the actions row ("Move to a thread", "New conversation", "More"); the
  composer and "Send". With no conversation, focus goes to the composer.
- Every hover action is reachable by Tab and shows on `:focus-within`. Focus rings are spec 19's.

### 2.17 Both themes

Night as the boards; daylight with the same structure and no glow. Every colour is a token of `tokens.css`;
contrast is AA in both themes at 1280 and 390 (`contrast.cjs`).

| Element | Tokens (the same names in both themes) |
| --- | --- |
| agent tile (kit `Avatar` `kind="agent"`, `.avatar-agent`, a rounded square) | `--aurora-soft` fill, `--aurora` initial; away or switched off: `--surface-2` fill, `--fg-muted` initial |
| satellite ring and dot | spec 19's `Satellite` (`--satellite-path`, `--satellite-rest`, `--aurora`) |
| thread row hover, resolved row | `--surface-hover`; resolved text `--fg-muted` |
| inline code, code block | `--surface-2`, `--border`, text `--fg` |
| table | the kit `.table` tokens |
| citation chip | `--accent` on `--accent-soft` |
| Ask chip, "agent" tag | `--aurora` on `--aurora-soft` |
| composer | `--surface`, `--border-strong` |
| auto-triage row | `--accent-soft` |

No glow anywhere in this spec (the brief keeps glow for the brand star, the selected star and the focus
ring). Every new class is added to `contrast.cjs` in both themes (6.1).

## 3. Where every existing feature goes

Nothing is removed. Rows marked "unchanged" keep their behaviour and move only as stated.

### 3.1 Comments and threads (web)

| Today (file:line) | After |
| --- | --- |
| Run page comment panel, `Comments` (`components/Comments.tsx:443-458`, used at `pages/RunPage.tsx:877`) | Threads tab on the run page (2.1); the run page's newest thread card is spec 18's, built from `GET /api/threads?run=` |
| Sample page rail "Notes" tab with comments (`pages/sample/SideRail.tsx:208`, `TranscriptTab.tsx:856-879`) | Threads tab on the sample page |
| Notes tab's highlights list (`TranscriptTab.tsx:883-907`, `pages/sample/Highlights.tsx:177`) | spec 18's "Highlights here" (`#sample-highlights`) after the thread list, passed as `threadsAfter` (2.2 item 7) |
| Phone sheet "Notes and details" (`TranscriptTab.tsx:1162`) | spec 14's panel sheet |
| Panel title "Comments" with the total count (`CommentPanel.tsx:238`) | the tab label's count of open threads (spec 14) |
| Sample, branch, message and range threads (`CommentPanel.tsx:248-343`) | thread rows and the thread view (2.2, 2.4) |
| "Messages on <branch>" group (`CommentPanel.tsx:258`) | the group "On <branch>" of the sample page's list (2.1) |
| "Also on <branch> (n comments)" (`CommentPanel.tsx:348-361`) | the last line of the list on a sample page; each key links to that branch |
| A message thread whose message is in another view: label and link (`CommentPanel.tsx:293-321`, `lib/comments.ts elsewhereLabel`) | the anchor label (2.9) and its link, which switches view |
| Links keep the per-agent view (`agent` prop, `CommentPanel.tsx:156`, `:244`) | anchor links and citation chips keep `kind` and the agent (2.4, 2.7) |
| Empty hint "Press c on a message, or Shift-click a second # to comment on a range." (`CommentPanel.tsx:346`) | the line of the Threads tab's empty state on a sample page (2.2) |
| "Comment on <subject>" buttons per subject | "New thread" and its menu (2.2) |
| Message comment button with count (`CommentPanel.tsx:21-34`) | spec 18's thread marker (`.msg-comments`), which calls `openPanel("threads", threadKey(target))` (5.4) |
| `c` opens the focused message's or range's thread (`TranscriptTab.tsx:839-847`) | unchanged key (spec 18); opens the thread view with the composer focused |
| Focus on open: the title when the thread has comments, else the box (`CommentPanel.tsx:187-188`) | unchanged (2.16) |
| Cancel on a new, empty message thread drops it and returns focus to the card's button (`CommentPanel.tsx:207-219`) | "Cancel" drops it and returns to the list; Escape closes the panel and returns focus to the message (2.4 item 7) |
| Drafts kept per target, "Continue draft" (`CommentPanel.tsx:54-56, 91`) | drafts kept per thread; "Draft" in the row's state line |
| Escape in an empty box returns to the message (`CommentPanel.tsx:222-234`) | unchanged in effect: Escape in an empty composer closes the panel (spec 14), which returns focus to the message (2.16) |
| Jump to a message or range from its thread heading (`CommentPanel.tsx:275-283, 312-319`) | the anchor link in the thread view's head |
| Author line: avatar, name, agent badge, cosmos "automatic" badge (`Comments.tsx:28-55`) | 2.4 comment head, 2.6 turn head, the system mark line |
| "via <app>" badge (`Comments.tsx:162-167`) | on a person's comment posted through an app: `.comment-via` "via <app>" after the time; on an agent's answer: inside `<where>`; on an agent's comment outside a turn: at the end of its `.comment-meta` line (2.4) |
| Meta line: handle, model label, "run by", "in reply to" (`Comments.tsx:183-196`) | the turn head's `<where>` (2.6); on an agent's comment outside a turn, its `.comment-meta` line (2.4); "in reply to" only when the parent is not directly above |
| "(edited)" (`Comments.tsx:176`) | unchanged |
| Delete: own, the agent's owner, admins (`Comments.tsx:136-150, 177-181`) | "More" › "Delete…" with a confirm, same rule; an agent's answer: the turn footer's "More" (2.6) |
| Edit (API only today, `PATCH /api/comments/{id}`, `api.ts:2102`; own, the agent's owner, admins, `api/comments.py:173-175`) | "More" › "Edit" for the same people |
| Mention chips in bodies (`Comments.tsx:58-72`) | inside the Markdown renderer (2.7) |
| Mention states with spinner and progress line (`Comments.tsx:75-95`, `lib/mentions.ts stateLine`) | the turn's state line and `Satellite` (2.6); `stateLine` becomes `lib/threads.ts turnLine` |
| Polling every 4 s while an agent works (`Comments.tsx:11, 125-134`) | the live stream (4.7), with 4 s polling as the fallback |
| `@` autocomplete with agents' status, model label, owner (`Comments.tsx:217-439`) | the composer (2.8), unchanged behaviour |
| ⌘/Ctrl+Enter posts (`Comments.tsx:368`) | unchanged |
| Read-only on share links, no avatars there (`Comments.tsx:456`, `TranscriptTab.tsx:372`, `RunPage.tsx:877`) | the inline read-only list of 2.14, placed by spec 18 |
| Comments hidden in blind mode (`TranscriptTab.tsx:372`) | unchanged: no panel on blind pages (spec 14) |
| `?` overlay line on `@` (`components/Shortcuts.tsx:235`) | the same line plus "Comments take Markdown." (spec 14 owns the overlay; 15-G's hunk after 14-C) |
| Notification excerpts in the bell and Inbox (`lib/notifications.ts:61-66`) | the same rows, the excerpt passed through `toPlainText` in `lib/notifications.ts` (5.3); `Bell.tsx` and `InboxPage.tsx` unchanged |
| `lib/comments.ts` helpers (`draftRanges`, `draftSeqs`, `threadTarget`, `branchThreads`, `threadCount`, `elsewhereLabel`) and `comments.test.ts` | kept: the target builders, `draftRanges`, `draftSeqs`, `elsewhereLabel` (spec 18's markers use them); `branchThreads`, `threadCount`, `threadTarget` go, replaced by `lib/threads.ts`; their tests move to `threads.test.ts` (15-G) |

### 3.2 Agents (web)

| Today (`pages/ProjectAgentsTab.tsx` unless named) | After |
| --- | --- |
| Route `/p/:project/settings/agents` (`App.tsx` settings tab, `lib/shell.ts:116,128`) | `/p/:project/agents`; the old URL redirects (5.2); the settings nav keeps its "Agents" entry, whose old URL the redirect takes there (no change to spec 14's `lib/shell.ts`) |
| Credentials policy notice (`:693-697`) | the aside's policy line (2.12 item 7) with "More" to `/guide/agents`, where the full text is |
| Agent list: status dot, runner badge (`.badge-agent`, `:536`), model label, owner, description, today's stats (`:527-563`, `:55-65`) | agent cards (2.12 item 2): the runner is in `.agent-where`; the runner badge goes, and `.badge-agent` now marks the "agent" tag of turns |
| "Manage"/"Details" disclosure (`:544-547`) | the agent's own page (2.13) |
| Run it: CLI presets, exact command, MCP config, inbox curl (`:70-102`) | agent page › "Run it", shown to every member |
| Token shown once with the command (`:104-121`, `:698-716`) | the add page and the agent page (2.13) |
| Model and API key, the owner-only line (`:125-206`, `:470-473`) | agent page › "Model and API key" |
| Settings and limits, owner-only note (`:208-316`) | agent page › "Settings" |
| Tokens: list, revoke, new, bridge and external only (`:318-375`, `:473`) | agent page › "Tokens (<n>)", bridge and external only |
| Use, 14 days (`:377-412`) | agent page › "Use" |
| Highlights it proposed (`:480-486`) | agent page › "Highlights it proposed" |
| Recent mentions of one agent (`:487-492`) | agent page › "Recent work" |
| Disable now / Enable again, who disabled (`:493-525`) | agent page › "Switch off" / "Switch on" (labels only; same API and rules) |
| (none: an agent could only be disabled) | agent page › "Delete" (2.13, 4.18) |
| Add an agent form: runner picker, handle, name, model label, description (`:567-637`) | `/p/:project/agents/new` (2.13) |
| Read-only line for non-uploaders (`:760`) | "Uploaders and admins add agents." in the aside and on the add page |
| Auto-triage select and its sentence, admins (`:639-674`) | the Auto-triage row and its dialog, the sentence as the dialog's help (2.12 item 3) |
| Project's recent mentions (`:763-770`) | "Recent mentions" on the Agents page (2.12 item 4) |
| Empty state "No agents yet." and the example hint (`:742-744`) | 2.12 item 8 |
| `Avatar` exported from `Comments.tsx:18` and used here (`:13`) | the kit `Avatar` gains `kind: "agent"` (the agent tile), at its existing sizes 20, 28 and 40 that spec 19's `Satellite` wraps (`components/ui/Avatar.tsx`, 15-G) |
| Connect an app page `/settings/agents/connect`, Connected apps `/settings/connected-apps` | unchanged pages, linked from the Agents aside; Connected apps' empty label becomes spec 19's "No connected apps" (`ConnectedAppsPage.tsx:128`) |
| Guide page "Connect an agent" `/guide/agents` | unchanged (spec 18 restyles); linked from the policy line |

### 3.3 Server, CLI and MCP

| Today | After |
| --- | --- |
| `POST/PATCH/DELETE /api/comments`, `GET /api/comments` (`api/comments.py:179-337`) | unchanged paths; targets `study` and `claim`, `block` (resolved by spec 16), `ask` through the asks API only; a comment reopens a resolved thread |
| `GET /api/shared/{token}/comments` (`api/shared.py:261`) | unchanged, plus `threads` (the state of each listed thread) |
| Target types run, sample, branch, message, range (`models.py:43`) | plus `study`, `claim` (0025), `ask` (0027) and spec 16's `block` (0030) |
| Spec 05 web API: agents, tokens, key, webhook secret, mentions, mentionables (`api/agents.py:237-558`) | unchanged paths; `Agent` and mention rows gain fields (4.3); private asks and hidden threads redacted in mention rows |
| Inbox API: me, inbox, events, progress, reply, ack, fail (`api/agents.py:588-702`) | unchanged; plus `steps` (4.3); `events` adds a `stop` event without an id; `progress` also records a note step; `reply` takes `usage`; 409 bodies gain `status` |
| MCP agent tools inbox, progress, reply, ack, fail, whoami (`agents/tools.py`) | unchanged; plus `step`; `whoami` adds `features` |
| `post_comment`, `list_comments` MCP tools (`mcp/tools.py:1313, 1879`) | accept study and claim targets (block: spec 16); never `ask` |
| Bridge `cosmos agent run`: presets, ACP, exec, progress throttle, timeout, cap (`agents/bridge.py`) | unchanged options; it posts steps and usage, sends `X-Cosmos-Mention`, stops on a `stop` event (4.9, 4.10) |
| Hosted runner progress lines "Reading the thread", "Step n: …" (`agents/hosted.py:468, 506`) | think steps with tokens per model call; reads recorded by cosmos; stops on `stopped` |
| `agent_progress` latest line (`models.py:812`) | kept and still written (old runners, old web clients) |
| Auto-triage system comment (`agents/mentions.py:372-400`) | unchanged body (agents read it); shown as a mark line (2.4) |
| Reserved handles (`agents/service.py:45`) | gain `new` (the add page's path) |

## 4. API, database, CLI, configuration

All paths under `/api` need a session or a token unless noted. "Member" means anyone who can open the
project (spec 01). A project, run, study, thread or ask the caller cannot open is 404, never 403.

### 4.1 Threads

**Targets.** `comments.target_type` gains:

| Type | `target_id` | Belongs to | Thread page (`thread_url`) | Migration |
| --- | --- | --- | --- | --- |
| `study` | `<study slug>` | the study (`comments.study_id`) | `/studies/<slug>` | 0025 |
| `claim` | `<study slug>:<idx>` (idx ≥ 1, as `claims.idx`) | the study | `/studies/<slug>?tab=claims#claim-<idx>` | 0025 |
| `block` | spec 16's `{doc key}#{anchor}` (at most 1,100 characters) | spec 16: a study document (a `study:` key or a page on a study) sets `comments.study_id` with `run_id` null; a run document or a page on a run sets `comments.run_id` | spec 16's `block_label`: the document's route with `#b-{anchor}` | spec 16's `0030` (the enum value and everything else about blocks is spec 16's) |
| `ask` | `<ask id>` | the ask (`comments.ask_id`) | `asks.ask_url(settings, ask)`: the ask's `context_url` with `panel=ask&ask=<id>` | 0027 |

`resolve_target` (`api/comments.py:92`) becomes `resolve_target(db, target_type, target_id, caller, *,
veil=True) -> Target`, `Target = (normalised_id, run | None, study | None)`, dispatching through a table
`TARGET_RESOLVERS = {type: function}`. 15-B adds `study` (through `studies.slug`, in a project the caller can
open) and `claim` (also checks the idx exists). Each resolver is called as `resolver(db, caller, target_id) ->
Target` and knows nothing of the veil. Spec 16's 16-E adds `block` to the table:
`cosmos.reports.resolve_block(db, caller, target_id) -> Target` (16 §4.7). With `veil` true and a signed-in
caller, a *veiled* target (4.12) is 404: `resolve_target` checks it once after the resolver, for every type
with a `Target.study` (a study or block target when `studies.has_seen` is false; a claim target whose idx is
in `studies.veiled_idx`). `ask` has no resolver: `POST /api/comments` with
`target_type: "ask"` is 422 "post in an ask with POST /api/asks/{id}/messages", and so is `GET
/api/comments?target_type=ask`. `comments.run_id` and `comments.study_id` come from the `Target`.
`add_comment` passes `veil=agent is None` (an agent answers where it was asked).

`thread_url(settings, target_type, target_id)` and `thread_label` (`:125-151`) learn `study` ("study <name>")
and `claim` ("claim <idx> of <study>"); for `block` they call spec 16's `cosmos.reports.block_label(db,
target_id) -> (thread_url, thread_label)`. An ask's URL and label are `asks.ask_url` and "a private question"
(they need the ask row). Every thread page URL gains, before its fragment,
`panel=threads&thread=<target_type>:<target_id>` (form-encoded), so links from notifications open the thread
(spec 14's panel keeps `thread` and `comment`). `inbox._anchor` (`agents/inbox.py:49`) parses sample ids only for `sample`, `branch`, `message`
and `range` targets and returns nulls otherwise.

**Thread state.**

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| GET `/api/threads` | member | one scope: `project=<slug>`, `run=<slug>`, `sample=<id>`, `study=<slug>`, `doc=<doc key>` (spec 16's document key: that document's block threads), or `target_type=&target_id=`; `status=open\|resolved\|all` (default `open`); project scope only: `limit` 1–100 (default 50), `offset` | `{items: [ThreadSummary], total, counts: {open, resolved}, truncated}`; 400 with no scope or two; 404 a scope the caller cannot open, and a veiled target (4.12); every scope leaves out veiled threads, so a `study` scope during blind review answers only the threads of claims the member has answered |
| POST `/api/threads/resolve` | member who may comment (not a CI bot user, not an agent token, not a share link) | `{target_type, target_id}` | 200 `ThreadState`; idempotent; 422 "nothing to resolve" when the thread has no live comment; 404 a hidden thread |
| POST `/api/threads/reopen` | same | `{target_type, target_id}` | 200 `ThreadState`; idempotent |

**Order** (the client keeps it):
- page scopes (`run`, `sample`, `study`, `doc`, a target): threads with an open mention first, then those
  that mention the caller (as 2.2's "mentions you"), then by place (run; sample; branch; messages and ranges
  by first `seq`; study; claims by `idx`; blocks by document, then by their place in the document, orphans
  last), then `last_at` descending, then `(target_type, target_id)`. No paging: every thread in scope, at
  most 500 (the 500 with the newest `last_at`, then ordered), with `truncated: true` past that. The `run` and
  `study` scopes include the block threads of their documents (spec 16 §4.7). A block's place comes from spec
  16's `cosmos.reports.place_blocks(db, doc_key, target_ids) -> dict[str, tuple[str | None, int]]` (the
  anchor it re-attaches to now, or None for an orphan, and its place in document order), called once per
  document from `cosmos.threads`. The import sits inside the branch that handles block threads: none exist
  until 16-E's resolver is in, so 15-B lands first without it. The `doc` scope's document is checked
  with the same `cosmos.reports` access check spec 16's `GET /api/comments?doc=` uses (404 for a document the
  caller cannot reach).
- project scope: `last_at` descending, then `(target_type, target_id)`; paged by `limit` and `offset`.

`ThreadSummary`: `{target_type, target_id, url, label, project, run_slug|null, sample_id|null,
study_slug|null, anchor, status: "open"|"resolved", resolved_at|null, resolved_by: {login}|null, comments
(count of live comments), first: {id, author (CommentAuthor), body (≤ 280 characters of the raw body),
created_at}, last_at, participants: [CommentAuthor] (≤ 5, newest first), live: [{mention_id, handle,
display_name, status}], mentions_me (bool), block: string | null}`. `anchor` is `{sample, branch, seq,
seq_to, author, revision}` for sample targets (`author` and `revision` from the branch's message `seq`, null
when compacted), `{study, claim}` for study and claim, spec 16's `comments.anchor` (`{doc, key, kind, heading,
excerpt}`) for blocks, null otherwise. `block` is, for a block target, the anchor the thread re-attaches to
now (from `place_blocks`; null for an orphan), and null for every other target. Project scope lists threads
with a live comment on live runs and studies of the project, never `ask` threads, never veiled threads (4.12).

`ThreadState`: `{target_type, target_id, status, resolved_at, resolved_by, marks: [{action:
"resolved"|"reopened", by: {login}|null, comment_id|null, at}]}`.

`GET /api/comments` adds `?study=<slug>` (the study's own and claim threads, veiled ones left out) and each `Comment` adds `study_slug`, `thread_status`, and for an agent's answer `turn`
(4.3). A comment on a resolved
thread reopens it in the same transaction (mark `reopened` with `comment_id`).

**Share links.** `GET /api/shared/{token}/comments` (`api/shared.py:261`) keeps its scope rules and adds
`threads: [{target_type, target_id, status, resolved_at}]`, one per target in `items`. No resolver name, no
live stream, no asks. Share links are never veiled (a share link is a deliberate showing; spec 16's reach rule
decides what a link reaches).

### 4.2 Schema (built by package 00-schema)

Every table, column, index, enum change and migration of this spec. Package `00-schema` writes them into
`src/cosmos/models.py` and the three migration files, with `tests/test_jobs.py::test_migration_matches_models`
passing, before any backend package of this spec starts; no package of this spec edits `models.py` or adds a
migration. Names follow `models.py`'s `NAMING` convention (`ix_<table>_<cols>`, `uq_<table>_<cols>`,
`fk_<table>_<col>_<referred>`, `pk_<table>`). Enums are native Postgres enums made by `_enum(name, values)`.
"now" is `server_default=func.now()` (`_created()` where the column is `created_at`). Every timestamp is
`DateTime(timezone=True)`. Each migration's docstring says what changes and why, then the `Revision ID`,
`Revises` and `Create Date` lines, as `0014_range_comments.py` does.

**Enum tuples in `models.py`** (values after the three migrations; spec 16's `0030` then appends `block`, so
the final `COMMENT_TARGETS` is `run`, `sample`, `branch`, `message`, `range`, `study`, `claim`, `ask`,
`block`, as 16 §4 writes it):

| Tuple | Postgres enum | Values |
| --- | --- | --- |
| `COMMENT_TARGETS` (changed) | `comment_target` | `run`, `sample`, `branch`, `message`, `range`, `study`, `claim`, `ask` |
| `MENTION_STATUSES` (changed) | `mention_status` | `pending`, `delivered`, `working`, `answered`, `acked`, `failed`, `expired`, `stopped` |
| `THREAD_STATUSES` (new) | `thread_status` | `open`, `resolved` |
| `THREAD_MARKS` (new) | `thread_mark` | `resolved`, `reopened` |
| `AGENT_STEP_KINDS` (new) | `agent_step_kind` | `read`, `write`, `think`, `tool`, `note` |
| `AGENT_STEP_SOURCES` (new) | `agent_step_source` | `runner`, `cosmos` |
| `AGENT_STEP_STATUSES` (new) | `agent_step_status` | `running`, `done`, `failed`, `stopped` |
| `ASK_CONTEXTS` (new) | `ask_context` | `project`, `run`, `sample`, `branch`, `message`, `range`, `study`, `claim`, `block` |

`COMMENT_TARGETS` also types `tags.target_type` (`models.py:1157`); the tags API stays narrow
(`api/tags.py:26` `TargetType` is unchanged).

#### `0025_threads.py`: `revision = "0025"`, `down_revision = "0024"` (spec 14's `0024_project_visits`)

Upgrade:
- `ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'study'`, then `'claim'` (Postgres allows this inside
  the migration's transaction because the transaction does not use the new values). `block` is not added
  here: spec 16's `0030` adds it.
- `comments.study_id`: `Integer`, nullable, `ForeignKey("studies.id", ondelete="CASCADE")`, `index=True`
  (`ix_comments_study_id`).
- New enums `thread_status`, `thread_mark` (created by `sa.Enum(...).create` or with the tables).
- Table `thread_states` (model `ThreadState`); a row exists once a thread was first resolved:

  | Column | Type | Null | Default | Key |
  | --- | --- | --- | --- | --- |
  | `id` | `Integer` | no | serial | primary key |
  | `project_id` | `Integer` | no | | FK `projects.id` ON DELETE CASCADE, `index=True` |
  | `target_type` | `comment_target` | no | | |
  | `target_id` | `Text` | no | | |
  | `status` | `thread_status` | no | `'open'` | |
  | `resolved_at` | timestamptz | yes | | |
  | `resolved_by_id` | `Integer` | yes | | FK `users.id` ON DELETE SET NULL |
  | `updated_at` | timestamptz | no | now | |

  Unique `uq_thread_states_project_id_target_type_target_id` on `(project_id, target_type, target_id)`.
- Table `thread_marks` (model `ThreadMark`):

  | Column | Type | Null | Default | Key |
  | --- | --- | --- | --- | --- |
  | `id` | `Integer` | no | serial | primary key |
  | `project_id` | `Integer` | no | | FK `projects.id` ON DELETE CASCADE |
  | `target_type` | `comment_target` | no | | |
  | `target_id` | `Text` | no | | |
  | `action` | `thread_mark` | no | | |
  | `user_id` | `Integer` | yes | | FK `users.id` ON DELETE SET NULL |
  | `comment_id` | `Integer` | yes | | FK `comments.id` ON DELETE SET NULL |
  | `created_at` | timestamptz | no | now | |

  Index `ix_thread_marks_project_id_target_type_target_id` on `(project_id, target_type, target_id)`.
- Table `live_streams` (model `LiveStream`). The scope columns have no foreign keys: rows are short-lived
  (4.7), and a later kind may scope by ids of tables not yet known.

  | Column | Type | Null | Default | Key |
  | --- | --- | --- | --- | --- |
  | `id` | `BigInteger` | no | serial (`autoincrement`) | primary key |
  | `kind` | `Text` | no | | |
  | `key` | `Text` | no | | |
  | `project_id` | `Integer` | no | | FK `projects.id` ON DELETE CASCADE, `index=True` |
  | `run_id` | `Integer` | yes | | |
  | `sample_id` | `Integer` | yes | | |
  | `study_id` | `Integer` | yes | | |
  | `ask_id` | `Integer` | yes | | |
  | `private_user_id` | `Integer` | yes | | |
  | `seq` | `BigInteger` | no | `0` | |
  | `floor` | `BigInteger` | no | `0` | |
  | `updated_at` | timestamptz | no | now | |

  Unique `uq_live_streams_kind_key` on `(kind, key)`; index `ix_live_streams_updated_at` on `(updated_at)`.
- Table `live_events` (model `LiveEvent`):

  | Column | Type | Null | Default | Key |
  | --- | --- | --- | --- | --- |
  | `stream_id` | `BigInteger` | no | | FK `live_streams.id` ON DELETE CASCADE; primary key part 1 |
  | `seq` | `BigInteger` | no | | primary key part 2 |
  | `writer` | `Text` | no | `'server'` | |
  | `data` | `JSONB` | no | | |
  | `created_at` | timestamptz | no | now | |

  Primary key `pk_live_events` on `(stream_id, seq)`; index `ix_live_events_created_at` on `(created_at)`.

Downgrade, in this order: drop `live_events`, `live_streams`, `thread_marks`, `thread_states`; drop the enums
`thread_mark`, `thread_status`; `DELETE FROM comments WHERE target_type IN ('study', 'claim')` and the
same for `tags`; drop `ix_comments_study_id` and `comments.study_id`; `ALTER TYPE comment_target RENAME TO
comment_target_old`; create `comment_target` with the five values `run`, `sample`, `branch`, `message`,
`range`; `ALTER TABLE comments ALTER COLUMN target_type TYPE comment_target USING
target_type::text::comment_target`, and the same for `tags.target_type` (its check `ck_tags_no_range` compares
`target_type::text` and stays); `DROP TYPE comment_target_old`. (`0014`'s downgrade predates tags and alters
only `comments`.)

#### `0026_agent_steps.py`: `revision = "0026"`, `down_revision = "0025"`

Upgrade:
- `ALTER TYPE mention_status ADD VALUE IF NOT EXISTS 'stopped'`. `OPEN_STATUSES` (`agents/mentions.py`) stays
  `pending, delivered, working`.
- `mentions` gains:

  | Column | Type | Null | Default | Key |
  | --- | --- | --- | --- | --- |
  | `started_at` | timestamptz | yes | | |
  | `finished_at` | timestamptz | yes | | |
  | `input_tokens` | `BigInteger` | yes | | |
  | `output_tokens` | `BigInteger` | yes | | |
  | `stopped_by_id` | `Integer` | yes | | FK `users.id` ON DELETE SET NULL |
  | `again_of_id` | `Integer` | yes | | FK `mentions.id` ON DELETE SET NULL, `index=True` (`ix_mentions_again_of_id`) |
  | `reads` | `JSONB` | no | `'{}'::jsonb` | |

  `reads` holds the distinct-target counts of 4.3, kept current when cosmos records a step.
- New enums `agent_step_kind`, `agent_step_source`, `agent_step_status`.
- Table `agent_steps` (model `AgentStep`):

  | Column | Type | Null | Default | Key |
  | --- | --- | --- | --- | --- |
  | `id` | `BigInteger` | no | serial (`autoincrement`) | primary key |
  | `mention_id` | `Integer` | no | | FK `mentions.id` ON DELETE CASCADE |
  | `idx` | `Integer` | no | | |
  | `key` | `Text` | no | | |
  | `kind` | `agent_step_kind` | no | | |
  | `source` | `agent_step_source` | no | | |
  | `label` | `Text` | no | | |
  | `target` | `JSONB` | yes | | |
  | `status` | `agent_step_status` | no | | |
  | `input_tokens` | `Integer` | yes | | |
  | `output_tokens` | `Integer` | yes | | |
  | `started_at` | timestamptz | no | now | |
  | `finished_at` | timestamptz | yes | | |

  Unique `uq_agent_steps_mention_id_key` on `(mention_id, key)` and unique `uq_agent_steps_mention_id_idx` on
  `(mention_id, idx)` (the steps endpoint takes the mention row `FOR UPDATE` before it numbers new steps).

Downgrade, in this order: `UPDATE mentions SET status = 'failed' WHERE status = 'stopped'` (the note is
kept); drop `agent_steps` and its three enums; drop `ix_mentions_again_of_id` and the seven `mentions`
columns; `ALTER TABLE mentions ALTER COLUMN status DROP DEFAULT`; `ALTER TYPE mention_status RENAME TO
mention_status_old`; create `mention_status` with the seven old values; `ALTER TABLE mentions ALTER COLUMN
status TYPE mention_status USING status::text::mention_status`; `ALTER TABLE mentions ALTER COLUMN status SET
DEFAULT 'pending'`; `DROP TYPE mention_status_old`.

#### `0027_asks.py`: `revision = "0027"`, `down_revision = "0026"`

Upgrade:
- `ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'ask'`.
- New enum `ask_context`.
- Table `asks` (model `Ask`):

  | Column | Type | Null | Default | Key |
  | --- | --- | --- | --- | --- |
  | `id` | `Integer` | no | serial | primary key |
  | `project_id` | `Integer` | no | | FK `projects.id` ON DELETE CASCADE, `index=True` |
  | `user_id` | `Integer` | no | | FK `users.id` ON DELETE CASCADE |
  | `agent_id` | `Integer` | no | | FK `agents.id` ON DELETE CASCADE, `index=True` |
  | `context_type` | `ask_context` | no | | |
  | `context_id` | `Text` | no | | |
  | `context_url` | `Text` | no | | |
  | `created_at` | timestamptz | no | now | |
  | `updated_at` | timestamptz | no | now | |
  | `moved_at` | timestamptz | yes | | |
  | `moved_target_type` | `comment_target` | yes | | |
  | `moved_target_id` | `Text` | yes | | |

  Index `ix_asks_user_id_project_id_context_type_context_id` on `(user_id, project_id, context_type,
  context_id)`.
- `comments.ask_id`: `Integer`, nullable, `ForeignKey("asks.id", ondelete="SET NULL")`, `index=True`
  (`ix_comments_ask_id`).

Downgrade, in this order: `DELETE FROM comments WHERE target_type = 'ask'` (their mentions, steps and
notifications go by cascade); `DELETE FROM thread_states WHERE target_type = 'ask'` and the same for
`thread_marks` (there should be none); drop `ix_comments_ask_id` and `comments.ask_id`; drop `asks` (it uses
`comment_target`) and `DROP TYPE ask_context`; then recreate `comment_target` without `ask` as `0025`'s
downgrade does, with the seven values of `0025` (`run`, `sample`, `branch`, `message`, `range`, `study`,
`claim`), altering every column of that type: `comments.target_type`, `tags.target_type`,
`thread_states.target_type`, `thread_marks.target_type`. Spec 16's `0028` to `0030` and spec 17's `0031`
revise this one, so their downgrades run first (`0030`'s removes `block`).

### 4.3 Agent steps, stop and ask again

**Step.** `{key, idx, kind: "read"|"write"|"think"|"tool"|"note", source: "runner"|"cosmos", label, target:
{type, id, label, url} | null, status: "running"|"done"|"failed"|"stopped", started_at, finished_at|null,
input_tokens|null, output_tokens|null}`. `read` and `write` are recorded by cosmos only (4.8); runners post
`think`, `tool` and `note`.

**For agents** (agent token, as spec 05's inbox API; 404 another agent's mention; 409 a finished one). Every
409 on a mention keeps today's `detail` ("the mention is <status> already", `inbox.py:178`) and adds a
top-level `status` field with the mention's status; a runner stops when `status` is `stopped`.

| Method + path | MCP tool | Body | Response |
| --- | --- | --- | --- |
| POST `/api/agent/mentions/{id}/steps` | `step` (one step per call) | `{steps: [{key (1–64, `[A-Za-z0-9._:-]`), kind: "think"\|"tool"\|"note", label (1–200 after whitespace is collapsed), status: "running"\|"done"\|"failed", input_tokens?: 0–10,000,000, output_tokens?: 0–10,000,000}]` (1–20 steps) | 200 `{mention: MentionState}`. A step whose `key` exists is updated (status, label, tokens; `finished_at` set when it leaves `running`); a new one is appended. Retrying a request is safe: keys make it idempotent. The mention becomes `working`. 422 when a label looks like a secret (the whole request is refused, naming the step key and the pattern) or the mention would pass 200 steps; 429 over 5 requests a second per mention |
| POST `/api/agent/mentions/{id}/progress` | `progress` | unchanged `{text≤200}` | unchanged; also appends a `note` step (not when it repeats the previous note) |
| POST `/api/agent/mentions/{id}/reply` | `reply` | adds `usage?: {input_tokens, output_tokens}` | unchanged; `usage`, when given, becomes the mention's totals (else the sum of its steps' tokens); REST and MCP replies add it to `agent_usage` (the hosted runner records per call instead, 4.9); `finished_at` set; open steps become `done` |
| POST `…/ack`, `…/fail` | `ack`, `fail` | unchanged | unchanged; `finished_at` set; open steps become `done` (ack) or `failed` (fail) |
| GET `/api/agent/events` | | | adds `event: stop`, `data: {mention_id, by}`, sent with no `id:` line, so it never moves the runner's `Last-Event-ID` cursor. Each round the stream reads the agent's mentions with status `stopped` and `finished_at` after the stream opened (on connect: within the last 10 minutes), and sends each once per stream |
| GET `/api/agent/me` | `whoami` | | adds `features: ["steps", "stop", "asks"]` |

**On `/mcp`**, a request with an agent token may send the header `X-Cosmos-Mention: <mention id>`. When that
mention is the agent's and open, every tool call of the request is recorded as a step of it (4.8). Without
the header, calls are recorded against the agent's only `delivered` or `working` mention when it has exactly
one; otherwise not recorded. The header never widens what the token may read.

**For people.**

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/mentions/{id}/steps` | whoever can open the mention's thread (an ask: its asker) | `{mention: MentionState, items: [Step]}` in `idx` order |
| POST `/api/mentions/{id}/stop` | the author of the comment that mentioned the agent, the agent's owner, a project admin (an ask: its asker or the agent's owner) | 200 `MentionState` with status `stopped` and `stopped_by`; 409 when already finished |
| POST `/api/mentions/{id}/again` | whoever may comment on the thread (an ask: its asker) | 201 `MentionState` of a new mention of the same agent on the same comment (`again_of` = the old id); 409 while the old one, or a newer ask-again of it, is open; 422 when the agent is switched off; the loop guards and `max_pending` apply (a guard expires it with its note, as a new mention) |

**`MentionState`** (in `Comment.mention_states` and the responses above) adds: `step` (the newest `running`
step, else the newest step, else null), `steps` (count), `reads` (`{runs, samples, branches, messages,
studies, claims, highlights, comments, searches}`, distinct targets; zero counts left out), `started_at` (the
first step, else `delivered_at`), `finished_at`, `input_tokens`, `output_tokens`, `attempts`, `stopped_by:
{login}|null`, `again_of`, `private` (an ask), and, computed for the caller, `can_stop` and `can_again`.
`mentions.mention_states(db, ids, caller)` gains the `caller` parameter for those two. Status may be
`stopped`.

**`Comment.turn`**, on an agent's comment that answers a mention: `{mention_id, started_at, finished_at,
steps, reads, input_tokens, output_tokens, attempts}`; null otherwise.

**`Agent`** (spec 05's shape) adds `activity: "working"|"ready"|"away"|"needs_key"|"off"` (working: a
`delivered` or `working` mention with a step, progress line or delivery in the last 5 minutes; ready: status
online; needs_key: hosted without a key; off: switched off; else away), `now: {mention_id, private, thread:
{target_type, target_id, url, label} | null, step: Step | null, since} | null` (`thread` and `step` are null
for a private ask, except for its asker, and for a thread hidden from the caller), `last_answer: {comment_id,
at, thread: {target_type, target_id, url, label}} | null` (the newest answer whose thread the caller may see;
never an ask), `via` (the `via` of its newest reply, or null). `usage_today` keeps its shape (tokens now for
any runner that reports them); `last_seen_at` stays as today (`agents/service.py:418`). Spec 14's `GET
/api/projects/{slug}/shell` adds `activity` to each of its agents (computed the same way).

**Mention rows** (`GET /api/projects/{slug}/mentions`) add `private`, `hidden`, `reads`, `steps`,
`input_tokens`, `output_tokens`, `stopped_by`. For a private ask that is not the caller's: `comment.body` and
`comment.author` null, `thread: {target_type: "ask", target_id: null, url: null}`. For a veiled thread (4.12): `comment.body`
null, `thread.url` null, `hidden: true`.

### 4.4 Step limits and retention

- Steps live in `agent_steps` (4.2), numbered by `idx` from 1 in the order cosmos receives them.
- Comments are soft-deleted (`deleted_at`), so a deleted comment's mentions and their steps stay in the
  database and are not shown (the turn shows "Answer deleted" or nothing); they go when the project goes. An
  ask's steps go with the ask (4.11).
- At most 200 steps per mention, 200 characters per label, target JSON ≤ 1 KB: about 300 KB per mention at
  most.

### 4.5 Asks

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| GET `/api/asks` | member | `project` (required), `context_type`, `context_id` | `{items: [AskSummary]}`: the caller's own asks, newest first; with a context, only that context's (≤ 50) |
| POST `/api/asks` | member, not a CI bot user, not a share link | `{project, agent (handle), context_type, context_id, context_url, body (1–20,000)}` | 201 `{ask: Ask, comments: [Comment]}`; 422 an unknown or switched-off agent, a body or URL that looks like a secret, a `context_url` that is not an in-app path; 409 `{detail: "shown after you see the study", reason: "veiled"}` (4.12); 404 a context the caller cannot open |
| GET `/api/asks/{id}` | its asker | | `{ask: Ask, comments: [Comment]}` (with `mention_states` and `turn`); 409 `reason: "veiled"` while it is held (4.12) |
| POST `/api/asks/{id}/messages` | its asker | `{body}` | 201 `Comment`; 409 "wait for the answer, or stop it" while its mention is open; 409 once moved; 409 `reason: "veiled"` as above |
| POST `/api/asks/{id}/move` | its asker | `{target_type, target_id}` (a target the caller may comment on, in the ask's project; not `ask`) | 200 `{thread: {target_type, target_id, url}}`; 409 while a mention is open or once moved, or `reason: "veiled"` while it is held (4.12); into a block (spec 16 §4.7), the anchor is taken as a new block comment takes it: 422 `the page was deleted`, `no such block` or `this document already has 500 threads` |
| DELETE `/api/asks/{id}` | its asker | | 204; stops an open mention, deletes the notifications about the ask's comments (as `comment_changed` does), then the ask's comments, mentions and steps (a hard delete); 409 once moved |

`Ask`: `{id, project, agent: {handle, display_name, avatar_url, runner, owner, deleted}, context: {type, id, url,
label}, created_at, updated_at, moved: {target_type, target_id, url, at} | null}`. `AskSummary`: `Ask` plus
`first: {body (≤ 140), created_at}` and `open` (a mention is open). Everyone but the asker gets 404 on every
ask path: other members, project admins, site admins.

`context_type` (the nine `ask_context` values, spec 14's `AskContext.type`): `project` (Home and the list
pages; `context_id` is the project slug), `run`, `sample`, `branch`, `message`, `range`, `study`, `claim`,
`block` (ids as comment targets). `context_url`: ≤ 500 characters, a path starting with `/` (not `//`), shown
back to the asker only.

### 4.6 What makes an ask private

- A comment is private exactly when `target_type = 'ask'`. Every query that lists comments, threads,
  mentions or notifications for someone other than the asker filters on that, never on `ask_id`.
- `comments.ask_id` stays after a move, as provenance; the moved comment takes the thread's target and is no
  longer private.
- The asks are kept until the asker deletes one (`DELETE /api/asks/{id}`); there is no automatic expiry.
- Project admins and site admins see nothing of another person's ask beyond the row every member sees in
  mention lists ("Private question → @<agent> · <time>", 2.12 item 4); the agent's owner sees the same row in
  cosmos (the agent itself reads the question, 7.3).

### 4.7 The live stream

One shared append-only stream serves threads and agent traces now, and live runs later
(`live-stream-notes.md`). It has three parts: write a batch to a named stream, read a stream after a
sequence number, and one SSE endpoint that only says "stream X moved to sequence N".

**Streams.** A stream is named by `kind` and `key`; its events have a sequence number `seq` (1, 2, 3, …)
unique in the stream. Kinds are an open set: `cosmos.live` keeps a registry `KINDS: dict[str, Kind]`, and a
feature adds a kind with `live.register_kind(name, *, readable, max_event_bytes=4096, keep=timedelta(hours=1))`
at import, with no migration (`kind` is text). `readable(db, caller, stream) -> bool` is the kind's access
check; `keep` is how long its events stay ("Retention" below). `emit` and the read endpoint refuse a kind that
is not registered. Kinds registered here (by `cosmos.threads`, `cosmos.agents.steps` and `cosmos.asks`):

| Kind | Key | Scope columns | Who may read | Events (`data`) |
| --- | --- | --- | --- | --- |
| `thread` | `<target_type>:<target_id>` | project, run, sample, study | whoever can open the thread (4.12 applies) | `{type: "comment", id, action: "posted"\|"edited"\|"deleted"\|"moved"}`, `{type: "state", status}`, `{type: "mention", id, status}` |
| `mention` | `<mention id>` | the comment's (and `ask_id`, `private_user_id` for an ask) | whoever can open its thread; an ask's: its asker | `{type: "step", step: Step}`, `{type: "status", status, note, stopped_by: {login}\|null, finished_at, input_tokens, output_tokens}` |
| `project` | `<project id>` (named `project:<slug>` to clients, see below) | project | member | `{type: "agent", handle}`, `{type: "thread", target_type, target_id}`; for a thread on a study, `{type: "thread"}` with no ids |
| `ask` | `<ask id>` | project, ask_id, private_user_id | its asker | as `thread` |

`data` is opaque JSON to the stream: the stream stores and returns it; the reader of each kind gives it
meaning. The kinds built here are small (≤ 4 KB an event) and carry ids and states, never a comment's body: a
client that needs the comment reads it through the thread's REST endpoints, which apply the access rules.
Live runs register kinds `run` and `sample` with their own size and retention ("Live runs" below).

**Writing.** `cosmos.live.emit(db, kind, key, events, *, scope, writer="server", seqs=None) -> int` (the new
head) runs in the caller's transaction, as its last statement before commit. `scope` is `live.Scope(project_id,
run_id=None, sample_id=None, study_id=None, ask_id=None, private_user_id=None)`.
1. Every batch is scanned first, whoever writes it (`cosmos.scan.scan_text` over each event's JSON); a hit
   refuses the whole batch (`live.Refused`, which the HTTP layer answers with 422 naming the pattern, never the
   match) and nothing is written. An event over the kind's `max_event_bytes` is refused the same way.
2. `INSERT INTO live_streams … ON CONFLICT (kind, key) DO UPDATE SET seq = live_streams.seq + :n, updated_at
   = clock_timestamp() RETURNING id, seq`: the row lock it takes is held until commit, so two writers of one
   stream commit in `seq` order.
3. Insert the events with seqs `head − n + 1 … head`, each with its `writer`.
With writer-sent `seqs` (live runs), the events are inserted `ON CONFLICT (stream_id, seq) DO NOTHING` (a
retried batch is safe) and the head becomes the largest contiguous `seq`. The events built here hold only
ids, statuses and step labels that were scanned when posted, so the scan does not refuse them in practice.

Writes happen on: a comment posted, edited, deleted or moved (`thread` or `ask`, and `project` for a non-ask
thread); a thread resolved or reopened (`thread`, `project`); a mention created, delivered, given a step
(`mention` only), answered, acked, failed, expired (the sweep writes one per row it expires), stopped or asked
again (`mention`, `thread` or `ask`, `project` with `{type: "agent"}`); an agent switched off or on
(`project`).

**Reading after a cursor.**

| Method + path | Who | Query | Response |
| --- | --- | --- | --- |
| GET `/api/live/{kind}/{key}` | the kind's `readable` (a session or a user token; no share links) | `after` (default 0), `limit` 1–500 (default 200) | `{stream: {kind, key, seq}, events: [{seq, at, data}], reset: bool}`; `reset` is true when `after` is below the stream's `floor` (events were swept): the client reloads what it shows. 404 for a stream the caller may not read, that does not exist, or whose kind is not registered. `key` is URL-encoded |

**The SSE endpoint.**

| Method + path | Who | Query | Response |
| --- | --- | --- | --- |
| GET `/api/live` | a session (not tokens, not share links) | one to three scopes from `project=<slug>`, `run=<slug>`, `sample=<id>`, `study=<slug>`, `ask=<id>` | `text/event-stream`; 404 a scope the caller cannot open; 503 `{detail: "live updates are off"}` when `COSMOS_LIVE` is false |

It answers `retry: 3000`, then `event: hello` (`data: {at}`) at once, then:

| Event | Data | When |
| --- | --- | --- |
| `moved` | `{stream: "<kind>:<key>", seq}` | a stream in the connection's scopes reached a new head |
| `heartbeat` | `{at}` | every 25 s |
| `closed` | `{detail}` | the session ended or access was lost |

Events carry no `id:`; there is no `Last-Event-ID` resume. After `hello` (first connect or reconnect) the
client reloads what it shows, then reads streams after its own cursors. The stream ends after 10 minutes and
the browser reconnects (access is checked again).

A project stream may be named by slug: the web app knows a project by its slug only, so `/api/live` names a
`project` stream `project:<slug>` in `moved` (the slug of the connection's `project` scope), and `GET
/api/live/project/<slug>` reads it for a member of that project, after the same access check, answering with
the key as asked. The stored key stays the project's id, which the read endpoint still takes.

Which streams reach which scope: `project` streams of that project reach a `project` scope; any stream with
`run_id`, `sample_id` or `study_id` reaches that `run`, `sample` or `study` scope; `ask` and its mentions'
streams reach only an `ask` scope of their asker. A stream with `private_user_id` reaches only that user's
connections. A stream with `study_id` (a study's own thread, its claims' and its documents' block threads)
reaches nobody for whom `has_seen` is false for that study (4.12; computed when the connection opens and
again at each heartbeat, so a start of blind review takes effect within one, for all the scope's studies at once by `studies.seen_studies`, which answers as
`has_seen` in a constant number of queries). A kind registered later routes by the same scope columns.

**The pump: one per server process.** The stack is FastAPI with sync SQLAlchemy: a stream must not hold a
database connection or a thread while idle. 15-E adds `lifespan=` to `FastAPI()` in `create_app` to start
and stop one asyncio task per process. Every 500 ms it runs (in `anyio.to_thread`) `SELECT id, kind, key,
<scope columns>, seq FROM live_streams WHERE updated_at > :since`, with `since` = the previous poll's start
minus 60 s, and compares each head with an in-memory map `{stream id: last head sent}` (LRU, 100,000
entries). A higher head (or a stream not in the map) is sent as `moved` to the queues of the connections whose
scopes match. Delivery is gap-free: a stream's seqs commit in order (the row lock), the pump compares heads,
not insert ids, and the 60 s overlap re-reads a row whose transaction committed late (`emit` runs last, so
`updated_at` is within a request's duration of the commit). Database load is one indexed query per process
twice a second, whatever the number of viewers. Several uvicorn workers each run a pump. Tests open the app
with `with TestClient(app)` so the lifespan runs.

A connection's queue holds at most 500 events; past that it is closed with `closed` (`{detail: "too far
behind"}`) and the browser reconnects and reloads.

**Retention.** The worker's hourly sweep (`live.sweep(db, now)`) deletes each kind's events older than its
`keep` (one hour for the kinds built here) and raises each stream's `floor` to the highest deleted `seq`; it
deletes stream rows with no events whose `updated_at` is over a day old. A later kind with its own lifetime
(live runs delete a sample's events after the final parse) deletes them itself and raises `floor` the same way.

**Why SSE.** Faster polling would re-fetch whole comment lists from every open tab every second or two, and
steps would still arrive late. SSE already runs here: `/api/agent/events` (`api/agents.py:638-678`) streams
through Caddy and Traefik with no proxy change (`docs/self-hosting.md:459-461`), with `X-Accel-Buffering:
no` and a heartbeat. `EventSource` reconnects by itself, sends the session cookie (same origin) and fits the
CSP (`connect-src 'self'`). WebSockets add nothing (updates go one way) and need proxy upgrade handling.

**Live runs** (not built here; `live-stream-notes.md`). They reuse the two tables, `emit` (writer seqs,
deduplication, the scan on every batch), the kind registry, the read endpoint, the pump, `/api/live` and the
web client `web/src/lib/liveStream.ts`. Their thread (migrations from `0032`) adds: the kinds `run` and
`sample`, registered with their own `readable`, size and `keep` (key: run slug, eval path, sample id, epoch);
a write endpoint for uploader tokens (gzip NDJSON batches, `writer` naming the token); stream size caps;
stalled marking; deletion after the final parse. Their reader for a sample returns parsed rows through its own
endpoint, and `moved` stays the only SSE event. Later features (the brief's live steering, kinds `run_live`,
`sample_live`, `run_request`, `run_ask`, `launch`) register their kinds the same way.

### 4.8 Steps cosmos records

`registry.call_tool` (`mcp/registry.py:152`) gets `ctx.mention_id` (a new `ToolContext` field). When it is
set, `cosmos.agents.steps.record(ctx, tool, arguments, result | error, started, finished)` records the call
in its own short transaction (and appends to the `mention` stream): `source = cosmos`, `kind = read` for read
tools and `write` for `post_comment`, `add_highlight`, `tag`, `untag`, `add_page`, `update_page`; `label` = the
tool's `title` ("Read messages", "Get a run"); `target` from a table in `steps.py`:

| Tool | Target |
| --- | --- |
| `get_run`, `get_health`, `get_results`, `list_samples`, `list_interventions` | run |
| `get_sample`, `get_branch_tree`, `get_timeline` | sample |
| `get_messages` | messages: `{type: "messages", id: "<sample>:<branch>:<from>-<to>", count}` from the result |
| `get_message` | message |
| `get_branch_diff`, `compare_samples` | branches / samples |
| `compare_runs`, `compare_cells` | runs |
| `search` | `{type: "search", label: <query, ≤ 80 characters, scanned; "search" when it is flagged>}` |
| `list_comments` | comments |
| `list_studies`, `get_study`, `list_claims`, `get_claim` | study / claim |
| `list_highlights`, `add_highlight` | highlights |
| `list_reports` | its run or study |
| `get_report` | run, labelled with the file's name |
| `get_writeup` | study, labelled `Write-up` |
| `add_page`, `update_page` | page: `{type: "page", id, label: "page", url}` |
| anything else | null target, the tool's title |

Failed calls are recorded as `failed` with the title only (no error text). `mentions.reads` is recomputed
from the mention's steps (distinct target ids by type; `messages` counts distinct seqs). The hosted runner
sets `ctx.mention_id`; `mcp/server.py` sets it from `X-Cosmos-Mention` or the single-open-mention rule (4.3).
Tool arguments and results are never stored; only the target derived from them.

### 4.9 Steps each runner posts

- **Hosted** (`agents/hosted.py`): per model call, a `think` step `key = "call-<n>"`, label "Model call",
  `running` before the call and `done` with the call's tokens after. It keeps its per-call `record_usage`
  (`hosted.py:484`), which the daily budget (`over_budget`, `:347`) reads, and calls `inbox.reply` with
  `usage` set to the sum and `record=False`, so `agent_usage` is written once. Reads are recorded by 4.8. The
  progress lines "Reading the thread" and "Step n: …" are dropped.
- **Bridge** (`agents/bridge.py`), when the server's `whoami` lists `steps` in `features`:
  - the per-mention MCP config carries the header `X-Cosmos-Mention: <id>`: Claude (`headers` beside
    `Authorization` in `mcp_servers`), Codex (`http_headers = { "X-Cosmos-Mention" = "<id>" }` in
    `[mcp_servers.cosmos]`), Gemini (`headers`), ACP (`session/new` `mcpServers[].headers`). Reads are then
    recorded by cosmos, and the bridge stops relaying "Calling <tool>" lines for cosmos tools;
  - a `note` step "Waking <via>" at start;
  - Claude (`stream-json`): one `think` step per assistant message id, label "Model call", tokens from
    `message.usage` (input including cache reads and writes; output); the `result` event's `usage` is the
    reply's `usage`;
  - Codex (`--json`): one `think` step per `turn.completed` with its `usage`; `item.started` of a non-cosmos
    tool or a command becomes a `tool` step labelled with the tool's name (never its arguments);
  - Gemini (`stream-json`): a `tool` step per non-cosmos `tool_use` (name only); the `result` event's `stats`
    token counts are the reply's `usage`;
  - ACP: `tool_call` updates for tools that are not cosmos's become `tool` steps (title only, status from
    `tool_call_update`); no tokens; a tool call of kind `execute` shows its program only, by the rule Codex
    command steps use (leading `NAME=value` words skipped, `bash -lc` unwrapped, never the arguments; a
    command line cut short inside a quote or an escape is read only up to the first of them);
  - `--exec`: each stderr line is a `note` step as today's progress; a stderr line that is exactly a JSON
    object `{"step": {key, kind, label, status, input_tokens?, output_tokens?}}` is posted as that step;
    the bridge's own note steps have keys `bridge-note-<n>`, and a script's step whose key starts with
    `bridge-` (or `cosmos-`) is not a step but a note line;
  - every label is scanned locally (`scan_text`) before it is sent; a flagged label is replaced by the
    step's kind ("tool"); steps go out batched at most once a second (the 5 s throttle stays for progress
    lines to old servers);
  - replies are cut to 12,000 characters (8,000 against a server without `steps`, whose limit is 8,000);
  - against a server without `features`, today's progress lines only;
  - whatever the bridge prints to its owner's terminal (an agent's first error line among it) has its C0 and
    C1 control characters and escape sequences stripped, and each thing it prints is one line: a line break
    in what it quotes (a branch's key, which is the uploaded log's) becomes a space.
- **External** agents post `steps` over REST or the `step` MCP tool, and get reads recorded when they send
  `X-Cosmos-Mention` or have one open mention.

Keys, model calls and payloads stay with the agent's owner: cosmos stores labels, kinds, targets it derived
itself, times and token counts.

### 4.10 Stop and ask again

- Stopping sets `stopped`, `stopped_by_id`, `finished_at`, the note "stopped by <login>", turns running steps
  `stopped`, and writes the `mention`, `thread` and `project` events; the agent's event stream sends `stop`.
- The bridge reads `stop` events; for a mention it is running it stops the process (`_stop`,
  `bridge.py:211`; ACP sends `session/cancel`), posts nothing more for it, and prints "mention <id>: stopped
  by <login> in <n> s". A step, progress or reply post answered 409 with `status: "stopped"` does the same
  (polling runners).
- The hosted job's `_recheck` (`hosted.py:371`) returns early on `stopped`; a call in flight finishes and is
  discarded (its tokens still counted).
- Ask again creates a new mention row (`again_of_id`), queues the hosted job or webhook as a new mention
  does, and the new turn renders below the old one in the same place (both kept).

### 4.11 Asks

- Creating an ask makes the `asks` row, a comment (author the asker, `target_type = 'ask'`, `target_id` = the
  ask id, `ask_id`, `run_id` and `study_id` null), and a mention of the ask's agent at depth 0, made by the
  asks API. Follow-ups add a comment and a new mention.
- `add_comment` accepts `target_type = 'ask'` only from the asks API and from `inbox.reply`. For any comment
  on an `ask` target it skips `mentions.resolve`, `create_mentions` (except the asks API's own mention of the
  ask's agent), `notify_people` and `notifications.comment_posted`, and stores `mentions: []`. So neither the
  asker's `@handles` nor an agent's answer wakes or notifies anyone.
- The agent's inbox item for an ask has `thread: {target_type: "ask", target_id, url: asks.ask_url(...),
  project}`, the context's `run`, `sample`, `branch`, `seq`, `seq_to` (null for project, study, claim and block
  contexts), `history` = the ask's earlier turns, and a new field `ask: {id, context: {type, id, url,
  label}}` (null for threads). `prompt.mention_prompt` adds the line "This is a private question from <login>,
  asked on "<context label>" (<url>). Answer only them.", the label collapsed to one line, cut to 200
  characters and written inside double quotes, any double quote in it replaced by a single quote. A
  thread's line ("<login> mentioned you in the thread on ...") keeps a branch's key, which is the uploaded
  log's, the same way: on one line and cut to 200 characters.
  `post_comment` and `list_comments` refuse `ask` targets for everyone.
- An answer notifies only the asker (kind `reply` with `mention_id`, url `asks.ask_url`). Nothing else.
- Privacy filters: `comments_api.list_comments`, `GET /api/threads`, `notifications`, mention rows,
  `Agent.now`, `Agent.last_answer`, share links, the live stream and the MCP tools never return an ask's
  comments to anyone but its asker (and the agent, through its inbox and its reply).
- Move: in one transaction, every comment of the ask takes the target's `target_type`, `target_id`,
  `run_id`, `study_id`; the ask gets `moved_*`; the `thread` stream gets one `comment` event per moved comment;
  the target's thread is reopened if resolved. Mentions in the moved bodies stay text (no one is woken or
  notified); their steps and states come along. The context URL stays private.

### 4.12 The veil on threads and asks

Principle 4: a person's own judgement comes before the auditor's, teammates' and agents'. The rule is spec
17's (17 §4.1, and RULINGS "Sixth round"): a study's conclusions show to a member unless they are reviewing it
blind, from the moment they start blind review (a `study_blinds` row) until they have answered every claim or
pressed a reveal (a `study_reveals` row). *Seen* reads "the conclusions show to you": true for a member who never
started. This spec calls spec 17's two functions and decides nothing itself:

- `cosmos.studies.has_seen(db, user_id, study) -> bool` (true when `user_id` is None: a share link, a caller
  with no user);
- `cosmos.studies.veiled_idx(db, user_id, study) -> set[int]` (the idx of each claim still veiled for that
  user; empty once `has_seen` is true).

The flag on API shapes is `seen`. A thread is *study-bound* when its comments carry a `study_id`: the study's
own thread, its claims' threads, and the block threads of the study's documents (spec 16 §4.7). A
study-bound thread is *veiled* for a member when:

- it is the study's own thread or a block thread on one of its documents, and `has_seen` is false;
- it is a claim thread whose idx is in `veiled_idx`.

For a veiled thread:

| Thing | Rule |
| --- | --- |
| the thread | left out of `GET /api/threads` (every scope) and `GET /api/comments?study=`; 404 for its target in `GET /api/comments` and `/api/threads`, for its `thread` stream and for its mentions' steps; posting, resolving and reopening there are 404 |
| `Agent.now` on it | `thread` and `step` null |
| `Agent.last_answer` | the newest answer on a thread the member may see |
| mention rows | `comment.body` null, `thread.url` null, `hidden: true` |
| notifications (`mention`, `reply`) about it | created without `body` or `excerpt` when the recipient is veiled at that moment; the row reads as its title and place only. One created with its text is sent without it (`GET /api/notifications`, and the email of a mention) while its reader is veiled: blind review can start after it was written |

For a member for whom `has_seen` is false, whatever they have answered:

| Thing | Rule |
| --- | --- |
| the live stream | every stream with that `study_id` reaches none of the member's connections (4.7); the read endpoint applies the per-thread rule above |
| asks with context `study`, `claim`, or `block` of a study document | 409 `{detail: "shown after you see the study", reason: "veiled"}` |
| an ask with such a context started before blind review of the study, and an ask moved into a thread that is veiled for its asker | held (`cosmos.asks.veiled`): `GET /api/asks/{id}` and `POST …/move` are 409 with the same body, `GET /api/asks` leaves it out, its `ask` stream and its mentions' steps and streams are 404 and its stream reaches none of their connections (an `ask` scope stays open), `Agent.now` shows no thread or step of it, its mention rows read as someone else's private question, and the notifications of its answers are sent without their excerpt; `DELETE` stays open |
| asks with context `project` | allowed: cosmos does not read the question |

On the web the study page passes spec 14's `hold` (spec 17's `Veil`) while `seen` is false, so the Threads
and Ask tabs show the veil, nothing of this spec mounts, and none of these requests is made (2.1, 2.10).
Spec 16's report views of the study's documents show the veil the same way. Once the member has seen the
study, every study-bound thread appears at once. Agents are not veiled: an agent answers where it was asked,
and MCP tools stay outside the veil (spec 17's decision 11, RULINGS "Second round"); agents stay out of blind
review entirely (spec 14's review layout has no panel). An agent's `list_studies`, `get_study`, `list_claims`
and `get_claim` read as a caller with no user (the access check stays with the agent's caller), so they carry
none of its owner's state: `mine` null, `claims_answered` 0, `seen` true, `revealed_at` null, and a blind read
veils every claim; a page an agent reads with its token (`GET /api/pages/{id}`) carries the same, so its
run references give the stored level and its study reference `seen` true. A person's own connection keeps
reading their own. Share links are never veiled. 15-B depends on 17-A,
which adds `has_seen` and `veiled_idx`.

### 4.13 Notifications

`notifications.comment_payload`, `comment_posted` and `agent_notifier.record` (`notifications.py:259-343`)
take `run` as optional. With no run, a study or claim thread uses the study for `path` and `where`
(`run_slug`, `run_name` and `pr` null); a block thread uses spec 16's `block_label`; an ask uses
`asks.ask_url` and notifies only its asker. `agent_notifier.record` no longer returns early when `run` is None
(`:290`), so mentions and agent answers in study, claim, block and ask threads reach people.
`comment_changed` (`:346`) is called when an ask is deleted. The veil of 4.12 strips bodies and excerpts.

### 4.14 Agent prompts

`prompt.RULES` (`agents/prompt.py:23`) adds: "Write in Markdown when it helps: short paragraphs, lists,
tables, code. No HTML. Put the one-sentence answer first, as its own paragraph. Cite each message you rely on
by its `url`: cosmos shows it as a chip." The 300-word limit stays. `MAX_REPLY` rises from 8,000 to 12,000
characters (`inbox.py:42`, `bridge.py:51`), because tables and links cost characters.

### 4.15 CLI

`cosmos agent run` keeps every option; no new flags (4.9, 4.10). Its per-mention output adds "mention <id>:
stopped by <login> in <n> s". Against a server whose `whoami` has no `features` it behaves as today.

### 4.16 Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `COSMOS_LIVE` | `true` | serve `/api/live`; off, the web app polls every 4 s (for a proxy that buffers streams) |

Add it to `src/cosmos/config.py`, `deploy/.env.example`, the `environment:` list of
`deploy/docker-compose.yml`, `docs/self-hosting.md` and the defaults paragraph of `docs/deploy-helos.md`.

### 4.17 Deploy notes

- Migrations `0025_threads`, `0026_agent_steps`, `0027_asks`. No reindex.
- New variable `COSMOS_LIVE` (default `true`).
- A reverse proxy must not buffer `/api/live` and must allow responses of up to 10 minutes there, as for
  `/api/agent/events`. Caddy and Traefik need no change.
- 15-L writes these into `CHANGELOG.md` (**Deploy notes**) and `docs/self-hosting.md`, beside the
  `/api/agent/events` paragraph (`self-hosting.md:459-461`).
- Migration `0032_agents_deleted` (4.18). No reindex, no variable.

### 4.18 Deleting an agent (RULINGS eighth round)

`POST /api/projects/{slug}/agents/{handle}/delete` (its owner or a project admin) → 204. `DELETE` on the
agent still switches it off and can be undone; this cannot.

- **A soft delete.** The row stays with `agents.deleted_at` set (migration `0032_agents_deleted`), because
  comments, highlights, tags and pages point at their author with `ON DELETE SET NULL` and mentions, steps
  and asks cascade: removing the row would turn its answers into nobody's and drop their traces.
- **What goes.** `agent_tokens`, `agent_keys` and `agent_usage` rows; `settings` (instructions, limits, the
  webhook URL) and `webhook_secret_enc`; open mentions expire through `inbox.release(db, agent, "deleted")`
  with the note "@<handle> was deleted", as a switch-off expires them. `disabled_at`
  is set if it was not. `settings.agents.on_run_ready` of the project becomes null when it names the handle.
- **Where it no longer shows.** `find_agent` (every route under the handle: 404), the agents list and the
  count against the 50, `mentionables`, `mentions.resolve` (so `@<handle>` in a new comment wakes nobody), the
  project's recent mentions. Its event stream and inbox end with its tokens.
- **The handle is free.** The unique constraint on `(project_id, handle)` becomes the partial unique index
  `uq_agents_live_handle` (`WHERE deleted_at IS NULL`). A new agent with the handle is another row: old
  turns keep pointing at the deleted one.
- **What stays, and how it reads.** `author_json`, `mention_state` and an ask's `agent` carry `deleted:
  true`. The turn's `<where>` (2.6) reads "<where> · deleted" ("Claude Code · deleted"; "deleted" alone when
  nothing else is known), "Ask again" is not offered (`can_again` false; the route answers 422 "@<handle> was
  deleted"), and an ask of it stays to read with its composer disabled ("@<handle> was deleted"; a follow-up
  is 422). A turn that was open reads "Not woken · deleted".
- **Live.** `steps.emit_agent` writes the project's `agent` event, as a switch-off does, so open pages read the agents again.
- **Downgrade** of `0032` deletes the deleted agents' rows first (two live rows cannot share a handle under
  the old constraint), and what they wrote falls to the foreign keys' rules.

## 5. Web

### 5.1 The Markdown parser and renderer

**Files.** `web/src/lib/markdown/parse.ts` (blocks), `inline.ts` (inlines), `links.ts` (URL policy and
citations), `plain.ts` (`toPlainText`), `render.tsx` (`renderBlocks`), `index.ts`; the kit components
`web/src/components/ui/Markdown.tsx` and `web/src/components/ui/CitationChip.tsx` (both exported from the
kit's `index.ts`, shown on `/dev/kit`); styles `web/src/styles/ui/markdown.css` (layer `ui`). No new npm
dependency: `PACKAGES` in `styles.test.ts` stays.

**Design.** A pure function `parseMarkdown(text, options) → Root` builds a tree of plain objects;
`renderBlocks` walks it and returns React elements made with JSX from a fixed set of tags. Text reaches React
only as string children (React escapes them). No `dangerouslySetInnerHTML`, no `innerHTML`, no HTML parsing,
no `style` attributes, no class names taken from input.

```ts
type Options = {
  mentions?: MentionRef[];   // stored code-point ranges in the raw text
  origin?: string;           // for in-app links; default window.location.origin
};
type Root = { type: "root"; children: Block[]; truncated: boolean };
type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: 1|2|3|4|5|6; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "code"; info: string; text: string }
  | { type: "quote"; children: Block[] }
  | { type: "table"; align: ("left"|"center"|"right"|null)[]; head: Inline[][]; rows: Inline[][][] }
  | { type: "hr" };
type Inline =
  | { type: "text"; value: string; offset: number }   // code-point offset in the source
  | { type: "em" | "strong" | "del"; children: Inline[] }
  | { type: "code"; value: string }
  | { type: "link"; href: string; scope: "external" | "app"; citation: Citation | null; children: Inline[] }
  | { type: "image"; alt: string; href: string }
  | { type: "mention"; ref: MentionRef; value: string }
  | { type: "break" };

type RenderOptions = {
  headingBase?: number;                          // threads 3 (# -> h4); spec 16 passes 1
  lead?: boolean;                                // agents' answers: first short paragraph gets .serif
  onCitation?: (c: Citation) => boolean;         // true when the page handled it (the sample page jumps)
  renderLink?: (node, children) => ReactNode | undefined;    // undefined: the default
  renderText?: (value: string, offset: number) => ReactNode | undefined;   // offset: code points in the source
  renderImage?: (node) => ReactNode | undefined;
};
export function parseMarkdown(text: string, options?: Options): Root;
export function renderBlocks(blocks: Block[], options: RenderOptions): ReactNode;
export function toPlainText(rootOrText: Root | string): string;
// kit
export function Markdown(p: { text: string; mentions?: MentionRef[]; lead?: boolean; headingBase?: number;
  onCitation?: (c: Citation) => boolean; renderText?: RenderOptions["renderText"];
  renderLink?: RenderOptions["renderLink"]; renderImage?: RenderOptions["renderImage"];
  className?: string }): JSX.Element;                                           // <div class="prose …">
export function CitationChip(p: { citation: Citation; label?: string; onCitation?: (c: Citation) => boolean;
  title?: string }): JSX.Element;                                               // .cite-chip
```

`Markdown` renders `<div class="prose">` (spec 19's class; `className` adds `prose-lg` for spec 16) holding
`renderBlocks(parseMarkdown(text).children, …)`. Spec 16 builds on `parseMarkdown`, `renderBlocks` and their
three overrides (one block's source at a time with `headingBase: 1`; its references and linked numbers through
`renderText`, which gets each text node's value and code-point offset; its figures through `renderImage`; its
unfurled references and keyed links through `renderLink`), and on
`CitationChip` for its `call N`, `claim N` and post chips; spec 17 uses `Markdown` for the brief; spec 18 uses
`toPlainText(parseMarkdown(first.body))` for its thread card excerpt. No other module parses Markdown. Each
override that returns `undefined` falls back to the default rendering, so the safety rules hold whatever a
caller passes: overrides receive parsed nodes, ids and strings, never raw HTML.

Each text node keeps the code-point offset of its source, so stored mention ranges apply exactly as
`lib/mentions.ts segments` does today; a mention range that crosses a construct, or sits in code,
stays text.

**Grammar** (a CommonMark subset; anything not listed is text):

```
document   = { block } ;
block      = blank | hr | heading | fence | quote | table | list | paragraph ;
hr         = indent≤3 , ( "***" | "---" | "___" ) , { same char | " " } , EOL ;
heading    = indent≤3 , "#"{1..6} , " " , inline-text , [ " " , "#"+ ] , EOL ;
fence      = indent≤3 , ( "```" | "~~~" ){3+} , info , EOL , { line } , closing fence of the same char, ≥ length | EOF ;
quote      = indent≤3 , ">" , [ " " ] , line , { quote-line | lazy paragraph continuation } ;
table      = row , delimiter-row , { row } ;        (* delimiter-row: | :?-+:? | ... , as many cells as the header *)
list       = item , { item of the same kind } ;     (* "-", "*", "+" or 1-9 digits then "." or ")" ; content indented to the marker width *)
paragraph  = line , { line not starting another block } ;
inline     = { text | escape | codespan | strong | em | del | link | autolink | bare-url | image | mention | break } ;
escape     = "\" , ASCII punctuation ;
codespan   = backtick run of length n , any , backtick run of length n ;
em / strong = "*" / "_" delimiter runs, left- and right-flanking rules of CommonMark, "_" not inside words ;
del        = "~~" , inline , "~~" ;
link       = "[" , inline-without-links , "]" , "(" , destination , [ " " , '"' title '"' ] , ")" ;
autolink   = "<" , ( "http://" | "https://" ) , non-space-non-<> , ">" ;
bare-url   = ( "http://" | "https://" ) , non-space-non-< , trailing ".,:;!?*_~'\"" and unmatched ")" trimmed ;
image      = "!" , link ;
break      = a newline inside a paragraph (every newline is a line break) ;
```

Not supported, rendered as text: raw HTML and HTML blocks, entities (`&amp;` stays as typed), setext headings
(a `---` under text is a rule), indented code blocks (indented text is a paragraph), reference links and
definitions, footnotes, task-list boxes, math. Code fence info: the first word, at most 20 characters of
`[A-Za-z0-9+#._-]`, shown as a label only. Spec 16's server splitter (`reports/blocks.py`) follows the same
block grammar.

**Links** (`links.ts`, `safeHref(raw, origin) → {href, scope} | null`). Allowed: absolute `http:` and `https:`
URLs without user info, parsed by `new URL`; in-app paths starting with a single `/` (not `//`, not `/\`) and
`#fragment`s; an absolute URL whose origin equals `origin` becomes an in-app path, unless that path starts
with `//` (it would read as another host's address), which is refused. Refused, rendered as the
link's text alone: every other scheme (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`, `mailto:`,
whatever the case, whitespace or control characters inside), protocol-relative `//`, a backslash anywhere
before the path, relative paths without a leading slash, URLs over 2,000 characters. External links get
`target="_blank"`, `rel="noopener noreferrer nofollow ugc"` and a `title` of their host.

**Citations** (`citation(path) → Citation | null`) recognise in-app paths and give a label (2.7):
`/samples/<id>?branch=<k>#msg-<n>` message, `#msg-<a>-<b>` range, `?rev=<r>` moment, `?branch=<k>` branch,
`/samples/<id>` sample, `/runs/<slug>` run, `/studies/<slug>` study, `/studies/<slug>?tab=claims#claim-<n>`
claim (and the forms specs 17 and 18 add, which must keep these working). The `kind` query and the agent view
parameter are kept in the href.

**Limits.** Input over 20,000 code points: the first 20,000 are parsed and the rest is one text paragraph
(`truncated: true`). Containers nest at most 8 deep (lists 4, quotes 3); deeper markers are text. Tables: at
most 30 columns and 500 rows; more become text rows. At most 10,000 nodes; past that the rest is text. A
table row and each cell without text count as nodes, so rows of empty cells meet the limit too. NUL
becomes U+FFFD. Parsing is linear: no backtracking regular expressions; emphasis uses the delimiter-stack
algorithm with the "openers bottom" optimisation; link brackets are matched with a bracket stack that gives up
after 1,000 unmatched openers.

**Rendering.** `lead` gives the first paragraph `.serif` (2.6). `onCitation(c)` lets the page handle a chip
click; when it returns false or is absent, chips navigate. In-app links use the router (and `useAppHref` on
share links, which scopes them or renders their text when out of scope). Code blocks get the kit's
`CopyButton`. `toPlainText` joins text, codespans and link texts, mentions as `@handle`, blocks separated by
newlines; given a string it parses first.

**Hostile inputs it must survive** (each a test): `<script>alert(1)</script>`; `<img src=x onerror=alert(1)>`;
`[x](javascript:alert(1))` in mixed case, with a tab, a newline or `%09` inside the scheme, and with leading
spaces; `[x](data:text/html;base64,…)`; `[x](vbscript:…)`; `[x](file:///etc/passwd)`; `[x](//evil.example)`;
`[x](/\evil.example)`; `[x](https://user:pw@host)`; `<javascript:alert(1)>`; `&#106;avascript:` as a
destination; `![x](https://tracker.example/p.png)` (no request is made); `[[a](b)](c)`; 20,000 `*`; `*a**a*`
repeated 5,000 times; 10,000 `[`; 10,000 backticks; `>` 1,000 deep; `-` lists 1,000 deep; a 30,000-column
table header; a 1 MB single line; `\u0000` and U+202E inside link text; a code fence info string `__proto__`
and `constructor`; mention ranges past the end, overlapping each other, or inside code; an emoji split by a
mention range; a `renderText` that returns a string. Each renders without an element
outside the allowed set, and parsing is linear: for each pathological family the time for input of size 2n is
under 3 times the time for size n, plus 20 ms, and no case takes over 1 s.

### 5.2 Routes and redirects

Spec 14 owns the routes table (`App.tsx`, 14-B; a shared file whose rows each spec adds in its own hunk).
15-I edits it after 14-B, in one commit that replaces 14's interim `Navigate` (`/p/:project/agents` →
`settings/agents`) with the rows below, so at no commit do both redirects exist.

| Route | Page | Notes |
| --- | --- | --- |
| `/p/:project/agents` | `pages/agents/AgentsPage.tsx` | |
| `/p/:project/agents/new` | `pages/agents/AddAgentPage.tsx` | `?runner=bridge\|hosted\|external`; declared before `:handle` |
| `/p/:project/agents/:handle` | `pages/agents/AgentPage.tsx` | a leading `@` is stripped, so an existing agent named `new` opens at `agents/@new` |
| `/p/:project/settings/agents` | `Navigate replace` to `/p/:project/agents` | declared before `settings/:tab` |
| any page `?panel=threads&thread=<type>:<id>[&comment=<id>]` | opens the Threads tab on that thread, scrolled to the comment | `panel` is spec 14's, which keeps `thread` and `comment` (form-encoded, as `URLSearchParams` writes them); `ThreadsTab` reads them |
| any page `?panel=ask&ask=<id>` | opens the Ask tab on that conversation | the asker only; others see an empty Ask tab |

15-I also removes the `AgentsTab` branch (`ProjectSettingsPage.tsx:888`) and its import (`:18`) in the same
commit that deletes `ProjectAgentsTab.tsx`, hunk-local after 14-B's and 16-J's edits of that file.

### 5.3 Components and files

New:
- `web/src/components/threads/`: `ThreadsTab.tsx` (list or thread view), `ThreadList.tsx` (rows; with `readOnly`, the
  share-link list of 2.14), `ThreadRow.tsx`, `ThreadView.tsx` (also used alone by spec 16's `BlockThread`),
  `CommentItem.tsx`, `AgentTurn.tsx`, `Trace.tsx`, `Composer.tsx` (with `ComposerDestination`, 2.8; the
  mention combobox moved from `Comments.tsx`), `ResolveButton.tsx`, `store.ts` (the open thread per page,
  drafts, and `openThread`, 5.4).
- The kit `Avatar` (`components/ui/Avatar.tsx`) gains `{kind: "agent"; handle; name; src?; size?; away?}`;
  `AvatarSize` stays `20 | 28 | 40`, the sizes spec 19's `Satellite` takes.
- `web/src/components/ask/`: `AskTab.tsx`, `AgentPicker.tsx`, `MoveDialog.tsx`.
- `web/src/pages/agents/`: `AgentsPage.tsx`, `AgentPage.tsx`, `AddAgentPage.tsx`, `AgentCard.tsx`, and
  `parts.tsx` with the parts of `ProjectAgentsTab.tsx` moved as they are (`RunIt`, `ShownOnce`, `KeyForm`,
  `SettingsForm`, `Tokens`, `Usage`, `MentionList`, `CreateAgent`, `AutoTriage`).
- `web/src/lib/markdown/*` and the two kit components (5.1); `web/src/lib/threads.ts` (`threadKey(target)`
  → `"<target_type>:<target_id>"` and `parseThreadKey`, scope keys, anchor labels, `turnLine`,
  `canChangeComment`, the stream-event reducer); `web/src/lib/trace.ts` (the trace label, marks);
  `web/src/lib/liveStream.ts` (`useLiveStream`, `useStream`). Spec 19's `web/src/lib/live.ts` (`useLiveSlot`)
  is a different file and stays 19's.
- Styles: `styles/ui/markdown.css` (layer `ui`), `styles/pages/agents.css`, `styles/pages/ask.css` (layer
  `pages`), each created empty with its `index.css` import by spec 14's 14-B scaffold and filled here; threads extend `styles/pages/comments.css` (already in `AUTHOR_FILES`); the agent tile rule in
  `styles/ui/avatar.css`.

Changed: `web/src/api.ts` (types `ThreadSummary`, `ThreadState`, `Step`, `Ask`, `AskSummary`, `LiveRead`;
`MentionState`, `Comment`, `ProjectAgent` (`activity`, `now`, `last_answer`, `via`), `MentionRow` fields; a
client function per endpoint of section 4), `web/src/lib/agents.ts` (runner phrases, activity labels,
`<where>`, and the helpers of 2.3), `web/src/lib/mentions.ts` (`stateLine` goes; `segments` stays for the
parser), `web/src/lib/comments.ts` (3.1 last row), `web/src/lib/notifications.ts` (excerpts through
`toPlainText`), `web/src/components/ui/index.ts` (exports `Markdown`, `CitationChip`),
`web/src/pages/DevKitPage.tsx` (a Markdown section), `web/src/pages/ConnectedAppsPage.tsx` (empty label),
spec 14's `web/src/components/SidePanel.tsx` (its two marked lines, 5.4) and `components/Shortcuts.tsx` (the
overlay line), `web/src/App.tsx` and `ProjectSettingsPage.tsx` (5.2), the mock (5.7).

Deleted: `web/src/pages/ProjectAgentsTab.tsx` (15-I, with the settings branch). `web/src/components/Comments.tsx`
and `web/src/pages/sample/CommentPanel.tsx` are deleted by spec 18's 18-K once 15-G and 15-I have landed and
nothing imports them; 15-G moves what it keeps from them (the mention combobox, `Avatar`) and leaves the files.

### 5.4 Panel contract and data flow

**What the panel gives this spec.** Spec 14 owns `web/src/lib/sidePanel.ts` (14 §5.5), and this spec uses
it as written there: the types `PanelTab`, `PanelKind`, `PanelScope` (`{project} | {run} | {sample} |
{study}`), `AskContext` (`{type, id, url, label}`) and `ThreadTarget` (`{target_type, target_id, label}`);
`TranscriptFacts`; `usePanel({kind, scope, context, targets?, details?, threadsLead?, threadsAfter?,
transcript?, hold?, defaultOpen?})`; `openPanel(tab, target?, opts?)`; `takeAsk()`; `setTabCount("threads",
n)`.

- **Threads tab.** 15-G replaces the Threads marked line of spec 14's `SidePanel.tsx` with `<ThreadsTab
  scope={scope} targets={targets} lead={threadsLead} after={threadsAfter} transcript={transcript} />`, all
  from the page's registration, and `ThreadsTab` calls `setTabCount`. `lead` renders above the list (spec
  14's Home Agents block), `after` below it (spec 18's "Highlights here"). `ThreadsTab` derives from them its
  `GET /api/threads` scope, the "New thread" targets (2.2) and the SSE scopes. A page that sets `hold` (spec
  17's study page while the member reviews it blind) never reaches it: the panel shows the hold node. On a sample page `transcript`
  (spec 14's `TranscriptFacts`, today's `CommentPanel` props) places message and range threads, gives their
  anchor labels (falling back to `ThreadSummary.anchor.author` while `loaded` is false) and handles a citation
  chip: `transcript.onJump(seq, to?)` jumps to the cited message, so `<Markdown onCitation>` returns true there.
  Elsewhere a chip follows its link.
- **Opening a thread from elsewhere.** The panel's way in is spec 14's `openPanel("threads",
  threadKey(target))` (`threadKey` from `lib/threads.ts`); the panel puts `thread=<key>` in the URL and
  `ThreadsTab` opens that thread (an unknown or veiled one shows the "gone" state of 2.4). For callers that
  also want the composer focused, `components/threads/store.ts` exports
  `openThread(p: {target_type: string; target_id: string; compose?: boolean}): void`, which calls
  `openPanel("threads", threadKey(p))` and, with `compose`, marks the thread's textarea
  `data-panel-autofocus` (an empty thread focuses it anyway, 2.16). Callers: spec 18 calls `openPanel`
  directly (thread markers, `c`, the range bar's Comment, the newest thread card), and so does spec 16 (a
  block's Comment outside its own rail); spec 17 calls `openThread` for "Comment on this claim" once
  seen; notification links use `?panel=threads&thread=`.
- **Ask tab.** 15-H replaces the Ask marked line with `<AskTab context={context} targets={targets} />`.
  `context.url` is sent as the ask's `context_url`. A pending question from `openPanel("ask", undefined,
  {ask})` is taken with spec 14's `takeAsk()` on mount and on each change of `usePanelState().ask` (2.10 item
  7). The composer carries `data-panel-autofocus`.
- **Loading.** `ThreadsTab` loads `GET /api/threads` for its scope and, on opening a thread, `GET
  /api/comments` for that target (`?sample=` once on a sample page, filtered in memory, as today).
  `AgentTurn` loads steps on first expand (`GET /api/mentions/{id}/steps`).
- **Live.** `useLiveStream(scopes)` (5.3) opens one `EventSource` per page while the tab is visible and
  either the side panel is open, a mention in scope is open, or the page is Home or the Agents page; it
  closes when the tab is hidden. It exposes `useStream("<kind>:<key>", onMoved)`. On `moved`: an open thread
  view refetches its comments; the list refetches (debounced 500 ms); an `AgentTurn` reads `GET
  /api/live/mention/{id}?after=<cursor>` and applies its step and status events; the Agents page and spec
  14's Home Agents block refetch the agents (debounced 1 s; Home subscribes with `useStream("project:<id>")`). On `hello` everything shown reloads. On `reset` the stream's owner
  reloads. If `hello` does not arrive within 10 s, the stream errors three times in a minute, or the server
  answers 503, it falls back to polling every 4 s (today's `POLL_MS`). Share links and mock mode always poll
  (mock) or never update (share links).
- **Permissions in the UI.** `can_stop` and `can_again` come from REST; a live status event that finishes a
  mention turns Stop off at once, and the thread refetch brings `can_again`.
- **Optimistic UI:** only resolve and reopen (rolled back with an error toast on failure). Posting waits for
  the server (secret scan, mentions).

### 5.5 From the kit

`Button`, `ButtonLink`, `Menu`/`OverflowMenu`, `Dialog`, `ConfirmDialog`, `Sheet` (spec 14's), `Skeleton`,
`EmptyState` with spec 19's drawings, `Avatar`, `Badge`, `Panel`, `PageHeader`/`Crumbs`, `Icon` and
`DisclosureIcon`, `Field`/`Textarea`/`Select`, `Callout`, `useToast`, `useConfirm`, `focusAfterRemoval`,
`scrollIntoScroller`; spec 19's `Satellite` (which takes the live slot itself) and `EmptyState`'s
`drawing`; `components/CopyButton.tsx`. New kit components: `Markdown` and `CitationChip`; the kit `Avatar`
gains the agent tile (5.3).

### 5.6 What the style rules need

- `web/src/lib/styles.test.ts`: no change to `PACKAGES`; no new `INLINE_ALLOWED` entry (the composer grows
  with `field-sizing: content` and a `rows` fallback, not an inline style); only the 480/720/1100
  breakpoints; colours only from `tokens.css`.
- Every size in this spec is a token: type `--text-11/12/13/14/16/20` (the boards' 12.5 and 14.5 px become
  `--text-12` and `--text-14`), line heights `--lh-*` and spec 19's `--lh-prose-14`; radius `--r-3`, `--r-4`,
  `--r-6`, `--r-10`, `--r-14`, `--r-full`; padding, margin and gap `--s-*`; heights `--h-sm`, `--h-md`,
  `--h-touch-sm`; motion spec 19's `--dur-*` and `--period-orbit` only.

### 5.7 The mock (`web/src/mock/`)

A new module `web/src/mock/threads.ts` holds the fixtures and handlers of this spec; `server.ts` gets one
append-only block that routes to it. Fixtures: threads on a sample (open, resolved with marks, one with an
agent working, one answered with a trace of 6 steps and a Markdown table answer, one failed, one stopped), a
study thread and a claim thread, two asks of `fx.ME` (one moved), agents in each activity, steps. Every
endpoint of section 4 answers (`/api/live` answers 503 in mock mode, so the client polls); a scripted working
mention advances one step per poll and answers after six, so the trace can be watched in `npm run dev:mock`
(spec 19's motion check uses it). The mock names agents by handle, so `threads.ts` keeps a deleted agent in a
`gone` list for its old turns (4.18); adding an agent with a deleted one's handle would show the old turns
under the new agent, which the server does not do.

## 6. Contracts and checks

### 6.1 Class names and browser checks

Grepped from `scripts/browser_check.cjs` and `scripts/browser_checks/*.cjs`:

| Today (where) | After | Check change |
| --- | --- | --- |
| `.comment`, `.comment-agent`, `.comment-meta` | kept (`.comment-agent` on the answer inside `.agent-turn`; `.comment-meta` is the turn head's `<where>` and a comment's "in reply to") | `:528` expects "Claude Code on <owner>'s machine" (or the model label) in the reply's `.comment-meta`, and no "in reply to" when the question is directly above |
| `.comment-via` (`:532` on an agent's reply; `:1081` on a person's MCP comment) | kept on a person's comment posted through an app; on an agent's answer the runner is in `.comment-meta` | `:532` reads the runner from `.comment-meta`; `:1081` unchanged |
| `.mention-chip.mention-agent`, `.mention-list [role=option]` (`:492`, `:506`) | kept | none |
| `.mention-state` "waiting for @<handle>" (`:508`), with `.spinner` (`:516-517`), "@<handle> answered" (`:533`) | `.mention-state` "Waiting for @<handle>", then the step line; no spinner; no state line once answered | `:508` new copy; `:517` becomes "`.agent-turn .satellite[data-state=working]` is present while the agent works"; `:533` waits for `.agent-turn .comment-agent` and `.trace-toggle`, and checks the satellite is gone |
| `section[aria-labelledby='comments-<slug>']` (`:487`) | the run page's Threads tab | the flow opens the panel (⌘J), "New thread", then `.thread-view[data-target='run:<slug>'] form.composer` |
| `#transcript-comments .thread`, `section[aria-label='Comments on <subject>']`, "Comment on <subject>", `textarea`, `button[type=submit]` (`:1864-1876`, `:1871`, `:1905`) | `.threads-tab`; `.thread-view[data-target='<type>:<id>']` with `aria-label="Thread on <anchor label>"`; "New thread" and its menu items "On this sample", "On <branch>"; `form.composer textarea` and `button[type=submit][aria-label=Send]` | selectors renamed; the flow is the same (sample, branch, message threads posted, the marker count rises) |
| `section[aria-label='Comments on message #<seq>']` (`:1885`, `:2307`, `:2466`), `section[aria-label='Comments on <range>']` (`:2402`) | `.thread-view[data-target='message:<sample>:<branch>:<seq>'] form.composer textarea`; ranges `range:<sample>:<branch>:<from>-<to>` | selectors renamed |
| `#transcript-comments .thread .comment`, `dialog.comment-sheet` on share pages (`:290-299`) | shared sample: `#transcript-comments .thread-list.is-readonly .thread-view .comment` in spec 18's rail at 1100 px and over, and the same list in `dialog.comment-sheet.sample-sheet` under 1100 px (the sheet step stays); shared run: `section.thread-list.is-readonly[aria-label=Comments] .thread-view .comment` (2.14; both match `section.thread-list.is-readonly[aria-label=Comments]` holding `.thread-view.is-readonly` items) | the share check waits for it and checks no `img` and no `form.composer` inside; 18-J owns these hunks (`:286-300`, `:330-337`) and uses these selectors; 15-L has no hunk there |
| `dialog.comment-sheet` on phones (`:2297-2306`) | spec 14's panel sheet with `.threads-tab` | selectors follow spec 14 |
| `.comment-panel` (`:2143`, a screenshot mask), `.comments` (`:1910`) | `.threads-tab`, `.thread-view` | renamed |
| `.msg-comments` (`:1882`, `:1888`, `:2306`) | spec 18's thread marker | spec 18 |
| `/p/<p>/settings/agents` (`browser_check.cjs:548`, `:643`, `:798`, `:1377`; `contrast.cjs:194`; `shell.cjs:415`) | `/p/<p>/agents` | every list and visit uses the new URL (the redirect alone would change the screenshots' URLs); one check visits the old URL and expects the redirect |
| `.agent-list .agent-card`, `.agent-card` with `@<handle>` (`:549-550`, `contrast.cjs:194`) | kept on the Agents page | none |
| `card.locator(".run-it .snippet-body")`, the Codex preset radio, `.mention-history li` inside the card (`:552-560`) | on the agent's page: `.agent-page .run-it .snippet-body`, `.agent-page .mention-history li` | the flow clicks the agent's name, then checks the page |
| "Manage" then `.agent-section` "Highlights it proposed" (`:1380-1381`) | `.agent-page .agent-section` | the Manage click goes; the check opens the agent's page |
| creation form `form[aria-labelledby=new-agent-heading]`, `.shown-once`, `.token-value code` (`:565-576`) | kept on `/p/<p>/agents/new?runner=bridge` | the flow starts there |
| "Manage", "Disable now", confirm "Disable", `.agent-status` "disabled" (`:581-584`) | the agent page's "Switch off" disclosure, button "Switch off", confirm "Switch off"; `.agent-status` "Switched off" on the Agents page | copy and steps change |
| `contrast.cjs:110` `.agent-card-disabled .agent-card-head button[aria-expanded=false]`, `.agent-detail` | the switched-off agent's page (`.agent-page`) with its "Switch on" disclosure open | the opened state moves to the agent page |
| `.badge-agent` (the runner badge today, `ProjectAgentsTab.tsx:536`) | the "agent" tag of turns and of the `@` list | none (the class keeps its look) |
| new | `.threads-tab`, `.thread-list`, `.thread-list.is-readonly`, `.thread-row`, `.thread-row.is-resolved`, `.thread-view`, `.thread-view.is-readonly`, `.thread-mark`, `.agent-turn`, `.trace`, `.trace-toggle`, `.trace-step`, `.cite-chip`, `.composer`, `.ask-tab`, `.ask-agent-chip`, `.avatar-agent`, `.agent-now`, `.agent-where`, `.agent-page`, `.agent-add-page`, `.auto-triage`, `.agent-aside-section` | added to `contrast.cjs` (both themes, 1280 and 390) and to the shell check's phone pass |

`.prose`, `.serif`, `.satellite`, `.arrive-row`, `.arrive-fade`, `.leave` and `.check-draw` are spec 19's
classes, used here. Spec 14's Home Agents block (`.home-agents`, `.home-agent`) is in spec 14's checks.

Every change of this table to the check scripts is 15-L's (RULINGS "Second round": no page package edits
`scripts/browser_check.cjs` or `scripts/browser_checks/*.cjs`), except the share-link rows, which are 18-J's.
That includes the agent flow's lines (`browser_check.cjs:478-533`: the spinner check at `:517` and the copy at
`:508`, `:528`, `:532`, `:533`) and the one line in spec 19's `scripts/browser_checks/motion.cjs` that skips
`.mention-state .spinner`, which 15-L deletes. Until 15-L lands, the page packages knowingly break these
checks, and say so when they merge:
- 15-G: nothing by itself, since the run and sample pages still mount today's `Comments` and
  `CommentPanel` until spec 18's 18-C and 18-E register the panel. From then the agent flow (`:478-533`: no
  spinner, new copy, the reply in a turn) and the comment flows (`:487`, `:1864-1910`, `:2143`,
  `:2297-2307`, `:2402`, `:2466`) fail until 15-L, and `motion.cjs` keeps skipping the spinner;
- 15-I: the agents flows at `:548-584`, `:643`, `:798`, `:1377-1381`, `contrast.cjs:110`, `:194` and
  `shell.cjs:415` (the redirect keeps the URLs working, but the cards no longer hold "Run it", "Manage" or
  the forms);
- 15-A and 15-H: none.

### 6.2 styles.test.ts

No new package, inline style, breakpoint or colour (5.6). Spec 19's motion lint applies to this spec's CSS.

### 6.3 smoke_stack.py

Checks every endpoint of section 4 against its shapes: `/api/threads` (each scope, `status`, project paging,
`truncated`), resolve and reopen, `/api/mentions/{id}/steps|stop|again`, the agent `steps` endpoint and the 409
`status` field, `/api/asks` (including 404 for a second user), `/api/live/{kind}/{key}` (`after`, `reset`),
`/api/live` (reads `hello`, then closes), `/api/shared/{token}/comments` `threads`, and the new fields of
`Comment`, `MentionState`, `Agent` and mention rows. For 4.18 it adds an agent, has it answer once, deletes
it and checks: 204; 404 for its page and a second delete, 401 for its token; gone from the list and `mentionables`;
its answer's `author.deleted`; the handle taken again with 201; 403 for a member who is neither.

### 6.4 docs/SPEC.md and other docs

`docs/SPEC.md`: "v2: Agents in threads" (database, mentions, inbox API, runners, web API, frontend),
"Reading tools › Frontend" (the comment panel becomes the Threads tab), "Projects › Frontend routes" (agents
routes, the redirect), "Share links" (comments render Markdown; `threads`), a new section "v2: Threads,
traces, Ask and the live stream" with section 4 of this spec, and the configuration table.
`docs/specs/README.md`: migration rows `0025` to `0027` (after spec 14's `0024`, before spec 16's rows).
`docs/self-hosting.md` and `CHANGELOG.md`: 4.17. `docs/verification.md`: header support per CLI for
`X-Cosmos-Mention`. `docs/ui.md`'s "EmptyState" section gains one line listing this spec's empty places with
their drawings, as spec 19 §2.5 names them: "No threads here" (`clear`), "This thread is gone" (`away`), the
Ask tab's "Ask about <context.label>" (`first`), "No agents in this project" (`first`), "Every agent is
switched off" (`away`) and "No agents yet" (`first`). 19-E documents the `drawing` prop there after it.

**Rule change (15-A).** AGENTS.md, Rules, first bullet becomes: "Render transcript text and any uploaded text
as text. Comments, agent answers and write-ups render the safe Markdown subset of spec 15 through
`web/src/lib/markdown` and the kit's `Markdown` component: our own parser to React elements, links http(s)
and in-app only, no raw HTML, no `dangerouslySetInnerHTML`, no Markdown-to-HTML library. An uploaded
`report.html` is served only through the files endpoint, under its sandbox CSP." (Spec 16's 16-K then edits
the report sentence on top of it.) `docs/design.md`, "Access, privacy and security": "Transcript text always
rendered as escaped text; comments and agent answers as the safe Markdown subset (spec 15)", plus an
amendments row "Formatting | Text only | A safe Markdown subset for comments, agent answers and write-ups;
transcripts stay text". `docs/specs/README.md`, rules: "text-only rendering" becomes "text rendering, or the
safe Markdown subset where spec 15 allows it". `docs/ui.md`: the kit list gains `Markdown` and
`CitationChip`.

## 7. Security and privacy

1. **Untrusted text.** Every comment, answer and ask is untrusted. The parser builds a tree; the renderer
   emits a fixed set of elements with string children; links pass `safeHref`; images never load; class
   names and attributes never come from input; overrides (5.1) receive parsed nodes only. The
   `styles.test.ts` ban on `dangerouslySetInnerHTML` stays, and the parser's tests assert that no rendered
   tree has an element outside the allowed set or an `href` outside the policy.
2. **Secret scan.** Bodies (comments, asks, follow-ups, edits) are scanned as today (`comment_text`,
   `api/comments.py:79`). New: step labels (server: 422; bridge: scanned before sending), the `search`
   target label, the `context_url` of an ask, and every live batch, whoever writes it (4.7). Step targets are built by cosmos from ids, never from agent text. No new uploadable file type.
3. **Asks are private to the asker.** Every ask path is 404 to everyone else, admins included. Lists,
   threads, notifications, share links, MCP tools, the Agents page and the live stream never carry another
   person's ask; an agent's answer in an ask wakes and notifies nobody but the asker (4.11). The agent
   answering it necessarily reads it: a bridge agent runs on its owner's machine, whose CLI may keep its own
   logs; a hosted agent sends it to the owner's model provider. The Ask tab names who runs the agent (2.10).
   Moving publishes exactly the ask's turns, after a confirmation that says so.
4. **Steps.** Cosmos stores labels (≤ 200), kinds, times, token counts and targets it derived itself. No
   prompts, no model inputs or outputs, no tool arguments or results, no keys. `X-Cosmos-Mention` only
   attributes calls to a mention of the same agent; it cannot widen access.
5. **Tokens.** Agent tokens (`cosa_`) authenticate the steps endpoint and MCP as today; `/api/live` takes
   only a session; no event carries a token or a comment's text. The bridge keeps its token in the
   environment.
6. **Who may act.** Resolve and reopen: commenters (2.5). Stop: the mention's writer, the agent's owner,
   project admins. Ask again: commenters. Edit and delete: today's rule. Agents cannot resolve, stop or ask
   again.
7. **Live stream.** Access is checked when a connection opens and at each reconnect (at most every 10
   minutes); `moved` carries only a stream name and a number; every read goes through the per-kind access
   check, the ask rule and the veil; a revoked session ends the stream with `closed`.
8. **The veil.** While a member reviews a study blind (spec 17's `has_seen` and `veiled_idx`), the server sends
   them none of its veiled threads, their agent activity or their notification text, and refuses their asks
   about the study (4.12). The web shows spec 17's `Veil` through spec 14's `hold` and makes none of those requests.
   Blind review has no panel (spec 14's review layout), so agents stay out of it entirely.

## 8. Motion and details

Only movements from spec 19's list, with its tokens and classes:

- **Satellite (M12).** Spec 19's `<Satellite>` around an agent's avatar in turns (20), spec 14's Home Agents
  block (28), agent cards and the agent page (40). A `working` satellite takes the page's one live slot
  inside `Satellite` (`useLiveSlot`); any other satellite on the page sits still at twelve o'clock. No glow.
- **Answer lands (M13).** Only in a turn: when the turn's satellite rendered `working` and its mention is
  answered, the turn passes `done` and `Satellite` plays the landing itself (dot fades `--dur-120`, the flare
  fades over `--dur-600`, `--ease`); then the avatar stands alone. A turn that ends `stopped`, `failed`,
  `expired` or `acked` goes to `idle` at once.
- **Trace step arrives (M14).** A step that arrives live gets `.arrive-row` (`--dur-140`); never on first load.
- **Resolve and reopen (M15).** Resolve: the body fades out (`.leave`, `--dur-120`), the thread becomes its
  one line at once (no height animation) and its check draws (`.check-draw`, `--dur-200`). Reopen: the body
  replaces the line at once and fades in (`.arrive-fade`, `--dur-140`).
- **Menus and dialogs (M10).** More, the agent picker, Move, the confirms.
- **Copied (M19).** Copy link, code blocks, commands.
- **Control response (M20).** Rows, chips and the trace toggle's chevron.
- Nothing types itself out; token and step counts never count up; nothing pulses.
- Under `prefers-reduced-motion` the satellite sits still at twelve o'clock, every fade and the check are
  instant, and every state still changes.
- Details that do not move: tabular figures in counts and tokens; authored text shown exactly as typed; the
  trace's numbers align right; hairlines between turns meet the panel's edges; icons optically centred.

## 9. Tests

**Python (pytest, with Postgres):**

- `tests/test_threads.py`: comments on study and claim targets; `thread_url` and `thread_label` of each type,
  with `panel=threads&thread=` before the fragment; `inbox._anchor` on non-sample targets; resolve and reopen
  by a viewer, refused for a CI bot user, an agent token and a share link; idempotence; a reply reopens with a
  mark; `GET /api/threads` per scope, status filter, counts, the stated order (live, mentions-me, place,
  last_at), project paging, `truncated` at 500, `mentions_me`, `live`; a deleted run's threads leave project
  scope; the `doc` scope, `ThreadSummary.block` and the block order (these cases skip while
  `cosmos.reports.place_blocks` does not exist, so they run once 16-E lands); the veil: for a member who has
  not seen the study, its own and block threads and the threads of claims they have not answered are absent
  from every scope and 404 by target, posting, resolving and reopening there are 404, while the thread of a
  claim they answered is listed; after they answer every claim blind (`via` `answered`), or after a reveal
  (`via` `chose`), all of them appear; a share link sees them; an
  agent still answers in a study-bound thread; mention rows (`hidden: true`, body null) and `Agent.now` are
  redacted; notifications: a person mentioned in a study, claim and block thread gets a `mention` (with body,
  or without it while veiled); an agent's answer there notifies the person it answers; `GET
  /api/shared/{token}/comments` `threads`.
- `tests/test_agent_steps.py`: POST steps (append, update by key, a retried request changes nothing, status
  changes set `finished_at`, tokens summed), limits (20 per request, 200 per mention, label length, 5/s), a
  label with a secret is 422 and nothing stored, 409 with `status` on finished and stopped mentions; progress
  still writes `agent_progress` and a note step; reply `usage` overrides the sum and lands in `agent_usage`
  for a bridge agent; a hosted answer of two model calls leaves `agent_usage` equal to the two calls' sum; MCP
  calls with `X-Cosmos-Mention` record reads with the right targets (one test per row of 4.8's table),
  another agent's mention id in the header is ignored, the single-open-mention rule, two open mentions record
  nothing; failed tool calls; `reads` counts distinct messages across overlapping pages; stop (who may, 409
  twice, steps stopped, a `stop` event on `/api/agent/events` with no `id:` line and on reconnect within 10
  minutes, sent once per stream, the open-mention cursor unchanged); ask again (who may, 409 while open,
  guards, hosted job queued); `Agent.activity`, `now`, `last_answer`; the hosted runner's think steps and
  tokens against the fake provider, and its stop between calls; `mention_states` with a caller gives
  `can_stop` and `can_again`.
- `tests/test_asks.py`: create, follow-up, 409 while open; 404 for another member, a project admin and a site
  admin on every path; absent from `GET /api/comments`, `/api/threads`, MCP `list_comments`, mention rows
  (author and body null for others), `Agent.now` (redacted), the live stream of another user; `POST
  /api/comments` and `GET /api/comments?target_type=ask` are 422; the inbox item's `ask` and context fields;
  `@handle` in a question wakes nobody; an agent's answer in an ask that contains `@person` and
  `@other-agent` wakes and notifies nobody, and the asker gets exactly one reply notification; move (targets,
  run and study ids, reopened thread, steps kept, mentions not woken), 409 when moved; delete removes
  comments, mentions, steps and their notifications; 409 `reason: "veiled"` for study, claim and study-block
  contexts while veiled, allowed for `project`.
- `tests/test_live_emit.py` (15-B): `emit` assigns contiguous seqs; writer seqs deduplicate a retried batch;
  every batch is scanned, a server batch too, and a batch with a secret raises `live.Refused` and stores
  nothing; an unknown kind and an event over the kind's `max_event_bytes` are refused; a kind registered
  later with `register_kind` (a test kind) is accepted, and its `keep` drives the sweep; an `emit` inside a
  rolled-back transaction leaves nothing; the hourly sweep deletes old events and raises `floor`.
- `tests/test_live.py` (15-E): two transactions commit out of insert order
  (stream X's transaction open while stream Y's commits and the pump runs; then X commits) and both `moved`
  events arrive; two writers to one stream commit in seq order; scope routing (project, run, sample, study,
  ask); private streams reach only their user; a study-bound stream reaches no connection of a member who
  reviews the study blind, and does after a reveal (and for a member who never started); `hello` first; the read endpoint's `after`, `limit`,
  `reset` below `floor`, and access per kind; queue overflow closes with `closed`; the 10-minute end;
  `COSMOS_LIVE=false` is 503; an `emit` inside a rolled-back transaction sends nothing.
- `tests/test_bridge.py` additions: the MCP config of each preset carries `X-Cosmos-Mention`; Claude, Codex
  and Gemini stream fixtures become the expected steps and usage; `--exec` JSON step lines; a flagged label is
  replaced; a `stop` event kills the fake process and posts nothing more; a 409 with `status: "stopped"` does
  the same; a reply of 10,000 characters is sent whole to a server with `steps` and cut to 8,000 for one
  without; an old server (no `features`) gets progress lines only. The fake ACP agent (`tests/support/`)
  reports a `tool_call` and gets a tool step.
- The migration test and the 0025 to 0027 round trip (with tags of every type present) belong to package
  00-schema (4.2).

**Vitest (`npm run test`):**

- `lib/markdown/parse.test.ts`: each grammar rule, its CommonMark edge cases where we follow them, each
  "rendered as text" construct, text offsets and mention ranges.
- `lib/markdown/hostile.test.ts`: every input of 5.1's list, the linear-time ratio, and the allowed-element
  check over the rendered tree (`react-dom/server`'s `renderToStaticMarkup`, checked by tag and attribute
  name), also with overrides that return `undefined`.
- `lib/markdown/links.test.ts`: `safeHref` accept and refuse tables; `citation` for every form and label.
- `lib/markdown/render.test.ts`: `renderText` gets every text node with its code-point offset (an emoji
  before it counts as one), never the text of a code span; `renderLink` and `renderImage` get parsed nodes;
  each override that returns `undefined` falls back to the default.
- `lib/threads.test.ts`: `threadKey` and `parseThreadKey` round trip (ids holding `:` and `#`), anchor labels
  (with `elsewhereLabel`), `turnLine` for every status and note (the cases moved from `mentions.test.ts`),
  `canChangeComment`, the stream-event reducer (insert, update, delete, reset), and the cases moved from
  `comments.test.ts`.
- `lib/trace.test.ts`: the trace label (counts, plurals, the three-type cap, no reads, the working form,
  durations), mark kinds and words.
- `lib/agents.test.ts`: runner phrases ("your"), activity labels, `<where>`; `satelliteState` and
  `turnSatellite` for every activity and mention status (spec 19's mapping); `defaultAskAgent`; `nowLine`
  for a private ask and a veiled thread; `answeredLine`, `seenLine`.
- `lib/notifications.test.ts`: an excerpt with Markdown shows as plain text.
- `lib/liveStream.test.ts`: fallback to polling on no `hello`, three errors, 503; debounce.
- `kit.test.ts`: the kit `Avatar` with `kind: "agent"` renders the agent tile (aurora, initials from the
  handle, dimmed when `away`) at 20, 28 and 40.
- `styles.test.ts` stays green unchanged.

**Browser checks** (6.1 lists the changes): the agent thread flow in the run page's side panel at 1280 and
390 in both themes; a Markdown table and a code block render and scroll inside their box; a chip jumps to its
message; the trace expands and shows recorded reads; Stop; Ask again; resolve folds and reopen unfolds, with
focus moving as 2.16 says; the Ask tab is private (a second member's browser does not see it) and Move
publishes it; the Agents page, an agent's page, the add page; threads inline on a shared sample; contrast of
every new element; reduced motion (spec 19's motion check covers the satellite and the trace rows).

## 10. Work packages

Package 00-schema writes `src/cosmos/models.py` and the migrations 0025 to 0027 from 4.2 before any backend
package starts; no package of this spec edits either. The backend packages that share `api/comments.py`,
`threads.py`, `notifications.py` and `agents/inbox.py` run in sequence: 15-B, then 15-C, then 15-F. 15-E and
15-D may run beside 15-C. 15-K lands the web shapes first; the web packages then run against the mock beside
the backend. "Owns" lists the files a package creates or is the main editor of; "Hunks" lists its lines in
files others also edit (RULINGS "Schema and shared files": a hunk never claims the file). No page package
edits `scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md`
or `CHANGELOG.md`: 15-L holds every hunk of this spec in them and runs in the order RULINGS gives (19-D, 14-F,
18-J, 15-L, 16-K, 17-F, 19-E), one package after another. Each web package runs the existing checks it can
and names the ones it knowingly breaks until 15-L lands (6.1).

| Id | Layer | Title | Owns | Hunks in shared files | Depends on | Verified by | Size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 15-K | web | Contract first | `web/src/mock/threads.ts` (new) | `web/src/api.ts`: one block, the types and client functions of section 4; `web/src/mock/server.ts`: one block that routes to `mock/threads.ts` | 14-B | `npm run lint`, `npm run test`, `npm run build:mock`; the mock answers every new route | S |
| 15-A | web | Markdown renderer and the rule change | `web/src/lib/markdown/*` and its tests (`parse`, `hostile`, `links`, `render`), `web/src/components/ui/Markdown.tsx`, `web/src/components/ui/CitationChip.tsx`, `web/src/styles/ui/markdown.css` (created empty by 14-B's scaffold, with its `index.css` import; 15-A fills it) | `web/src/components/ui/index.ts`: two export lines; `web/src/pages/DevKitPage.tsx`: a Markdown section; `AGENTS.md` and `docs/design.md`: the Markdown rule (6.4); `docs/specs/README.md`: the rules line; `docs/ui.md`: the kit list | 15-K, 14-B, 14-K, 19-A, 19-B | the vitest files of 9; `/dev/kit` shows every construct in both themes; `kit.cjs` and `contrast.cjs` run locally against the mock (it breaks none) | M |
| 15-B | backend | Threads backend and the stream's write side | `src/cosmos/api/threads.py` (new), `src/cosmos/threads.py` (new: scopes, order, the veil filter), `src/cosmos/live.py` (new: `register_kind`, `emit`, `Refused`, `sweep`), `src/cosmos/api/comments.py` (resolver table, study and claim, reopen on reply, the ask refusal), `src/cosmos/notifications.py` (4.13), `tests/test_threads.py`, `tests/test_live_emit.py` | `src/cosmos/agents/inbox.py`: `_anchor`; `src/cosmos/mcp/tools.py`: targets of `post_comment` and `list_comments` (14-A's `:2320` line is separate); `src/cosmos/api/shared.py`: `threads`; `src/cosmos/worker.py`: the hourly `live.sweep` call; `src/cosmos/api/app.py`: one `ROUTERS` line (`threads`) | 00-schema, 14-A, 17-A | `tests/test_threads.py`, `tests/test_live_emit.py`, `uv run ruff check src tests scripts` | L |
| 15-C | backend | Steps, stop, ask again (server) | `src/cosmos/agents/steps.py` (new), `src/cosmos/agents/inbox.py`, `src/cosmos/agents/service.py` (`activity`, `now`, `last_answer`), `src/cosmos/agents/hosted.py`, `src/cosmos/agents/tools.py` (`step`, `whoami`), `src/cosmos/agents/mentions.py` (`mention_states(caller)`, stream writes, expiry writes), `src/cosmos/agents/prompt.py`, `src/cosmos/api/agents.py` (steps endpoint, `stop` events, 409 `status`, mention rows), `src/cosmos/api/mentions.py` (new), `src/cosmos/api/shapes.py`, `src/cosmos/mcp/server.py`, `src/cosmos/mcp/registry.py` (the `X-Cosmos-Mention` read recording; no other package of specs 14 to 19 edits it), `tests/test_agent_steps.py` | `src/cosmos/api/app.py`: one `ROUTERS` line (`mentions`); `src/cosmos/api/home.py` (14-A's): `activity` on the shell's agents, one line | 15-B, 14-A, 00-schema | `tests/test_agent_steps.py`, the existing agent tests green, ruff | L |
| 15-D | cli | Bridge | `src/cosmos/agents/bridge.py`, `src/cosmos/agents/acp.py`, `tests/test_bridge.py`, the stream fixtures for Claude, Codex and Gemini under `tests/fixtures/` | `tests/support/`: the fake ACP agent's tool call | 15-C | `tests/test_bridge.py`; `tests/test_distribution.py`; `scripts/agent_bridge_check.py` against a local stack | M |
| 15-E | backend | Live stream: read side and client | `src/cosmos/live_stream.py` (new: the pump, connections, routing), `src/cosmos/api/live.py` (new: `/api/live`, `/api/live/{kind}/{key}`), `src/cosmos/config.py` (`COSMOS_LIVE`), `deploy/.env.example`, `deploy/docker-compose.yml`, `web/src/lib/liveStream.ts` and `liveStream.test.ts`, `tests/test_live.py` | `src/cosmos/api/app.py`: one `ROUTERS` line (`live`) and `lifespan=` in `create_app`; `docs/self-hosting.md`: the variable; `docs/deploy-helos.md`: the defaults paragraph | 15-B, 00-schema | `tests/test_live.py`; the compose check of AGENTS.md; a manual check through Caddy (a `moved` arrives within a second) | M |
| 15-F | backend | Asks backend | `src/cosmos/api/asks.py` (new), `src/cosmos/asks.py` (new: privacy predicate, `ask_url`, move, delete), `tests/test_asks.py` | `src/cosmos/api/comments.py`: the ask branches of `add_comment` (4.11); `src/cosmos/threads.py`: ask exclusion; `src/cosmos/agents/inbox.py`: ask items; `src/cosmos/agents/prompt.py`: the ask line; `src/cosmos/notifications.py`: ask URLs; `src/cosmos/mcp/tools.py`: asks left out of `list_comments`; `src/cosmos/api/app.py`: one `ROUTERS` line (`asks`) | 15-C, 00-schema | `tests/test_asks.py`, ruff | M |
| 15-G | web | Threads tab (web) | `web/src/components/threads/*`, `web/src/lib/threads.ts` and test, `web/src/lib/trace.ts` and test, `web/src/lib/agents.ts` and test, `web/src/lib/mentions.ts` and `mentions.test.ts` (`stateLine` cases move out), `web/src/lib/comments.ts` and `comments.test.ts`, `web/src/lib/notifications.ts` and test, `web/src/styles/pages/comments.css` (the thread rules; it drops the `.msg-comments` rules, which 18-E writes in `transcript.css`), `web/src/components/ui/Avatar.tsx` (the agent tile), `web/src/styles/ui/avatar.css` | `web/src/components/SidePanel.tsx` (14-D's): the Threads marked line (5.4); `web/src/components/Shortcuts.tsx` (14-C's): the overlay line "Comments take Markdown."; `web/src/components/ui/kit.test.ts` (after 19-B and 14-K): the agent `Avatar` cases | 15-K, 15-A, 14-C, 14-D, 14-K, 19-B; 15-E for live updates (polls until then) | vitest; mock walk-through at 1280 and 390, both themes, keyboard only; `kit.cjs` and `contrast.cjs` locally against the mock; 6.1 says which checks wait for 15-L | L |
| 15-H | web | Ask tab (web) | `web/src/components/ask/*`, `web/src/styles/pages/ask.css` (created empty by 14-B's scaffold, with its `index.css` import; 15-H fills it) | `web/src/components/SidePanel.tsx` (14-D's): the Ask marked line | 15-G, 15-K, 14-B, 14-D | mock walk-through (pending question from the palette, Move, Delete); `defaultAskAgent` vitest; the palette check (`palette.cjs`) locally | M |
| 15-I | web | Agents pages (web) and routes | `web/src/pages/agents/*`, `web/src/styles/pages/agents.css` (created empty by 14-B's scaffold, with its `index.css` import; 15-I fills it); deletes `web/src/pages/ProjectAgentsTab.tsx` | `web/src/App.tsx` (after 14-B): the agents routes and redirects of 5.2; `web/src/pages/ProjectSettingsPage.tsx` (after 14-B and 16-J): the Agents branch (`:888`) and import (`:18`) go, the section stays as a link; `web/src/pages/ConnectedAppsPage.tsx`: the empty label | 15-K, 15-G, 14-B, 19-B | mock walk-through; `npm run lint && npm run test && npm run build:mock`; 6.1 lists the agents checks it breaks until 15-L | L |
| 15-L | checks-docs | Contract docs and checks | none (every file it edits is shared) | `docs/SPEC.md`: its sections (6.4); `docs/specs/README.md`: the migration rows `0025` to `0027`; `scripts/smoke_stack.py`: its block (6.3); `scripts/browser_check.cjs`: every hunk of 6.1 except the share-link rows (18-J's), the agent flow `:478-533` included; `scripts/browser_checks/contrast.cjs`: `:110`, `:194` and the new classes; `scripts/browser_checks/shell.cjs`: `:415` and the phone pass; `scripts/browser_checks/motion.cjs` (19-D's): deletes the `.mention-state .spinner` skip line; `docs/verification.md`: "Known gaps" and the `X-Cosmos-Mention` header support; `docs/ui.md`: the empty-state rows; `CHANGELOG.md`: an entry with Deploy notes (4.17); `docs/self-hosting.md`: the proxy line | 15-K, 15-A, 15-B, 15-C, 15-D, 15-E, 15-F, 15-G, 15-H, 15-I, 19-D, 14-F, 18-J (it runs after 18-J and before 16-K) | `scripts/smoke_stack.py` against the stack; the full browser check and every `browser_checks/*.cjs`, one heavy check at a time (4 CPUs), green in mock and stack modes | M |

Order inside shared files (hunk-local; whoever merges second rebases):

| File | Order |
| --- | --- |
| `src/cosmos/api/comments.py` | 15-B (resolver table) → 15-F (ask branches) → 16-E (`block` entry, `?doc=`) |
| `src/cosmos/api/home.py` | 14-A creates it; 15-C, 16-D and 17-A each replace one line |
| `src/cosmos/api/app.py` | one `ROUTERS` line each from 15-B, 15-C, 15-E (with `lifespan=`), 15-F |
| `web/src/components/SidePanel.tsx` | 14-D first; 15-G and 15-H each replace one marked line |
| `web/src/components/ui/index.ts`, `web/src/pages/DevKitPage.tsx` | 19-B first, then 14-K; 15-A adds its lines after (18-I's DevKit sections before 15-A) |
| `web/src/components/ui/kit.test.ts` | 19-B first, then 14-K; 15-G adds the agent `Avatar` cases |
| `web/src/styles/index.css` | 14-B's scaffold adds `ui/markdown.css`, `pages/agents.css` and `pages/ask.css`; no package of this spec edits it |
| `AGENTS.md`, `docs/design.md` | 15-A lands the Markdown rule; 16-K edits the report sentence on top |
| `docs/specs/README.md` | 15-A the rules line; 15-L the rows `0025` to `0027`; 16-K the rows `0028` to `0030` after |
| `web/src/styles/pages/comments.css` | 15-G only (it drops the `.msg-comments` rules; 18-E has no hunk here) |
| `web/src/mock/threads.ts` | 15-K owns it; 18-K adds the share-link threads |
| `scripts/browser_check.cjs`, `browser_checks/contrast.cjs`, `shell.cjs`, `motion.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md`, `CHANGELOG.md` | RULINGS order: 19-D, 14-F, 18-J, then 15-L, then 16-K, 17-F, 19-E; no other package of this spec touches them |

## 11. Decisions made

- Our own Markdown parser, no npm package: the pinned list stays and the subset is small enough to own and
  test against hostile input. It exports its tree and a renderer with overrides, so spec 16 builds on it
  instead of forking it.
- Every newline in a paragraph is a line break: people and agents already write that way in comments.
- Entities are not decoded: one fewer way to smuggle a scheme or a tag, at the cost of `&amp;` showing as
  typed.
- An agent's turn stays where it was asked, like an agent in Slack editing its placeholder.
- Deleting an agent keeps what it wrote under its name (4.18): a thread must still say who answered, and
  with what trace, after the agent is gone. `POST …/delete` beside `DELETE` (switch off), which keeps its
  meaning for scripts written against it.
- Any new comment reopens a resolved thread, an agent's answer included: nothing new hides in a folded thread.
- The list shows open threads and folds resolved ones behind one text button: one control instead of a
  three-way filter, and most people only want what is open.
- Agents cannot resolve, stop or ask again: they write only comments, highlights and tags.
- Cosmos records reads itself from the MCP calls it serves: "what it read" is a count computed from the
  logs, not the agent's claim, and runners stay simple.
- One generic stream (kind, key, seq; read after a cursor; SSE says only "moved"): it fits live runs without a
  second mechanism, carries no text, so payloads never depend on who reads them, and per-stream seqs under a
  row lock make delivery gap-free. Kinds are an open set (`register_kind`), payloads are opaque JSON, writers
  may send their own seqs so a retried batch is safe, and every batch is scanned, so a later feature (live
  runs, from 0032) adds a kind without changing the stream.
- The composer takes its destination as a prop (`ComposerDestination`): today always the thread, later "To
  the auditor" for live steering, with no change to the composer.
- Server-Sent Events with one pump per process: one small query twice a second whatever the number of
  viewers, the transport already proven behind the proxies, and polling as the fallback.
- Ask conversations are comments on a private `ask` target: mentions, inbox, runners, steps and the stream
  work unchanged, and moving into a thread is a change of target.
- Admins cannot read private asks, nor see more of one than the "Private question → @<agent> · <time>" row
  every member sees: "private to the person" means just that; the Ask tab names who runs the agent so no one
  is misled. Asks are kept until the person deletes them (RULINGS).
- The veil is per study, as spec 17 rules: while a member reviews a study blind, its threads are held and its
  asks refused or held, because claim threads are where a verdict would be quoted. Project-wide asks stay open,
  because cosmos does not read the question.
- `block` is spec 16's target (its id, anchor, migration and resolver); this spec only resolves, reopens and
  lists such threads.
- Share links show threads inline, not in a panel: spec 14 keeps the panel off share links, and the shared
  comments must stay visible.
- The Threads tab lists conversations only; a page puts anything else beside the list through spec 14's
  `threadsLead` and `threadsAfter`.
- The Agents board's prose ("Read the nightly run 5 hours ago and found one dirty cell", the header
  paragraph, "replaced by @triage") is replaced by computed lines and fixed labels (2.12), per principle 1;
  the satellite has no glow.
- Every agent tile is aurora (teal is the agent colour), dimmed when away or off: the board's per-agent hues
  would compete with the six model hues.
- The "Agents" settings section stays in the project settings nav as a link, so the eight sections remain.
- Agent replies may be 12,000 characters (was 8,000): Markdown tables and links need the room.
