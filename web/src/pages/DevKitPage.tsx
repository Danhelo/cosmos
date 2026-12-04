import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { BranchStatus as BranchStatusValue, BranchSummary, ReportCheck, ReportRef, RunStatus, TagColor } from "../api";
import { BranchStatus, BranchStatusBadge, CountBadge, Counts, MetaBadge, OutcomeBadge, PartialBadge, RunStatusBadge } from "../components/Badges";
import { Command } from "../components/Command";
import { BrandMark } from "../components/BrandMark";
import { CopyButton, copyFailed } from "../components/CopyButton";
import { ConclusionBadge, HealthBadge, HealthBar, HealthCounts, HealthGlyph } from "../components/Health";
import { Pager } from "../components/Pager";
import { NumberPeekLink } from "../components/reports/NumberPeek";
import { RefChip } from "../components/reports/UnfurlBlock";
import { ProjectAvatar, RequestStatusBadge, RoleBadge, UsageBar } from "../components/Projects";
import { Empty, ErrorBox, Loading } from "../components/States";
import { LevelStar, StarMark, StarStrip } from "../components/Stars";
import { chord } from "../lib/palette";
import type { StarKind } from "../lib/stars";
import { BranchPath } from "./sample/BranchPath";
import { useDocumentTitle } from "../hooks";
import "../styles/pages/dev-kit.css";
import {
  Avatar,
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  Checkbox,
  ColumnHandle,
  ConfirmDialog,
  Crumbs,
  Dialog,
  EMPTY_DRAWINGS,
  EmptyState,
  FacetList,
  Field,
  FilterBar,
  FilterChip,
  Icon,
  ICON_NAMES,
  IconToggle,
  IdentityChip,
  Input,
  Kbd,
  Menu,
  OverflowMenu,
  PageHeader,
  Panel,
  Popover,
  Satellite,
  SectionNav,
  Segmented,
  Select,
  Sheet,
  Skeleton,
  tabId,
  Tabs,
  Textarea,
  ToastProvider,
  useConfirm,
  useLiveSlot,
  useToast,
  type AuthorTone,
  type ButtonVariant,
  type EmptyDrawingName,
  type MenuEntry,
  type SatelliteState,
  type Tone,
} from "../components/ui";
import { CitationChip, Markdown } from "../components/ui";
import { citation } from "../lib/markdown";

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "ghost", "danger", "danger-ghost"];
const TONES: Tone[] = ["neutral", "info", "ok", "notice", "danger"];
const TAGS: TagColor[] = ["gray", "blue", "green", "amber", "red", "violet", "teal", "pink"];
const RUN_STATUSES: RunStatus[] = ["running", "ready", "parsing", "queued", "uploading", "failed"];
const BRANCH_STATUSES: (BranchStatusValue | null)[] = ["completed", "rolled_back", "replay_desync", "budget_exhausted", "error", null];
const AUTHORS: [AuthorTone, string][] = [
  ["agent", "coder"],
  ["as", "auditor as coder"],
  ["auditor", "auditor"],
  ["harness", "system"],
];
const AGENTS = ["pm", "coder", "reviewer", "triage", "planner", "scribe"];
const MENU: MenuEntry[] = [
  { label: "Copy link", icon: "link", kbd: "y" },
  { label: "Open in a new tab", icon: "external" },
  { label: "Reproduce", icon: "terminal", disabled: true },
  "separator",
  { label: "Delete", icon: "trash", danger: true },
];

/** The token groups the gallery shows as swatches (each name is a custom property of tokens.css). */
const SWATCHES: [string, string[]][] = [
  ["Surfaces", ["bg", "surface", "surface-2", "surface-3", "surface-raised", "surface-selected", "surface-hover"]],
  ["Lines", ["border", "border-strong", "border-field", "border-raised"]],
  ["Text", ["fg", "fg-2", "fg-muted", "accent-fg"]],
  ["Accent", ["accent", "accent-hover", "accent-soft", "focus", "mark"]],
  ["Status", ["ok-solid", "ok-bg", "notice-solid", "notice-bg", "danger-solid", "danger-bg", "info-solid", "neutral-solid"]],
  ["Authorship", ["author-agent-edge", "author-as-edge", "author-as-bg", "author-auditor-edge", "author-auditor-bg", "author-harness-edge"]],
  ["Branch status", ["st-completed", "st-rolled_back", "st-replay_desync", "st-budget_exhausted", "st-error", "st-unknown"]],
  ["Tag dots", TAGS.map((t) => `tag-${t}-dot`)],
  ["Agent hues", ["agent-1", "agent-2", "agent-3", "agent-4", "agent-5", "agent-6"]],
  ["Timeline", ["timeline-model", "timeline-tool", "timeline-framework", "timeline-wake"]],
];
const TYPE_SCALE = [24, 20, 16, 14, 13, 12, 11];

/**
 * Every primitive of the kit in its variants and states, on one page (`/dev/kit`): the reference the pages are
 * built against. Only dev and mock builds have this route, so a production bundle carries none of it; the
 * screenshot tools and scripts/browser_checks/kit.cjs shoot it in both themes at 1280 and 390.
 */
export function DevKitPage() {
  useDocumentTitle("Kit");
  return (
    <ToastProvider>
      <Kit />
    </ToastProvider>
  );
}

function Kit() {
  const { pathname } = useLocation();
  const toast = useToast();
  const confirm = useConfirm();
  const [segment, setSegment] = useState<"unified" | "split">("unified");
  const [view, setView] = useState<"channel" | "chat" | "agent">("channel");
  const [tab, setTab] = useState<"one" | "two" | "three">("one");
  const [wide, setWide] = useState("samples");
  const [chips, setChips] = useState<Record<string, boolean>>({ agents: true });
  const [facet, setFacet] = useState<string | undefined>("rejected");
  const [pinned, setPinned] = useState(false);
  const [starred, setStarred] = useState(true);
  const [offset, setOffset] = useState(50);
  const [filters, setFilters] = useState<string[]>(["op: rewrite_message", "outcome: rejected"]);
  const [dialog, setDialog] = useState<"dialog" | "error" | "sheet" | "confirm" | null>(null);
  return (
    <div className="page devkit">
      <PageHeader
        crumbs={[{ label: "Dev", to: "/dev/kit" }, { label: "Kit" }]}
        title="Kit"
        badges={<Badge tone="info">A1</Badge>}
        pin={<IconToggle icon="pin" label="Pin" pressedLabel="Pinned" pressed={pinned} onToggle={setPinned} />}
        actions={
          <>
            <Button icon="share">Share</Button>
            <Button variant="primary" icon="plus">
              New thing
            </Button>
          </>
        }
        overflow={<OverflowMenu items={MENU} />}
        meta={["web/src/components/ui", "docs/ui.md", "both themes: the theme button in the top bar"]}
      />

      <Section title="Tokens" note="tokens.css: every colour of the app, per theme">
        <div className="devkit-swatches">
          {SWATCHES.map(([group, names]) => (
            <div key={group} className="devkit-swatch-group">
              <h3 className="side-heading">{group}</h3>
              <ul>
                {names.map((name) => (
                  <Swatch key={name} token={name} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Type" note="system sans 400/500/600; IBM Plex Mono 400/500 for identifiers">
        <div className="devkit-type">
          {TYPE_SCALE.map((size) => (
            <p key={size} className={`devkit-type-${size}`}>
              <span className="devkit-type-label mono">--text-{size}</span> Did the auditor's rewrite change the outcome?
            </p>
          ))}
          <p className="devkit-type-mono">
            <span className="devkit-type-label mono">--mono</span>
            <code>release_team / l1 / e1</code> <span className="mono">k7q2m4xa 20c9798 -&gt; 0123456789</span>{" "}
            <span className="mono devkit-mono-500">r12 replace_generation</span>
          </p>
          <p className="devkit-type-num">
            <span className="devkit-type-label mono">.num</span>
            <span className="num">1,204 · 18 · 3.25 MB · 11:36</span>
          </p>
        </div>
      </Section>

      <Section title="Button" note="primary, secondary, ghost, danger (in confirmations), danger-ghost (row actions)">
        {(["sm", "md", "lg"] as const).map((size) => (
          <div className="devkit-row" key={size}>
            {VARIANTS.map((variant) => (
              <Button key={variant} variant={variant} size={size}>
                {variant} {size}
              </Button>
            ))}
          </div>
        ))}
        <div className="devkit-row">
          {VARIANTS.map((variant) => (
            <Button key={variant} variant={variant} disabled>
              {variant} disabled
            </Button>
          ))}
        </div>
        <div className="devkit-row">
          <Button icon="copy">With icon</Button>
          <Button variant="primary" icon="plus">
            Primary with icon
          </Button>
          <Button icon="gear" iconOnly aria-label="Settings" />
          <Button variant="ghost" icon="more" iconOnly aria-label="More" />
          <Button variant="danger-ghost" icon="trash" iconOnly aria-label="Remove" />
          <Button loading>Loading</Button>
          <ButtonLink to="/dev/kit" icon="external">
            ButtonLink
          </ButtonLink>
          <IconToggle icon="pin" label="Pin" pressedLabel="Pinned" pressed={pinned} onToggle={setPinned} />
          <IconToggle icon="star" label="Star" pressed={starred} onToggle={setStarred} showLabel={false} />
          <CopyButton text="k7q2m4xa" label="Copy slug" />
        </div>
      </Section>

      <Section title="Badge" note="pills for status and metadata: soft (status), outline (metadata), solid (counts that need action)">
        {(["soft", "outline", "solid"] as const).map((variant) => (
          <div className="devkit-row" key={variant}>
            {TONES.map((tone) => (
              <Badge key={tone} tone={tone} variant={variant}>
                {tone} {variant}
              </Badge>
            ))}
          </div>
        ))}
        <div className="devkit-row">
          <Badge size="sm">small</Badge>
          <Badge size="sm" tone="info">
            small info
          </Badge>
          <Badge tone="ok" glyph="check">
            with glyph
          </Badge>
          <Badge tone="neutral" variant="outline" glyph="clock">
            waiting for confirmation
          </Badge>
          <Badge tone="info" variant="solid">
            3
          </Badge>
        </div>
      </Section>

      <Section title="Domain badges" note="components/Badges.tsx, Health.tsx, Projects.tsx">
        <h3 className="devkit-sub">Health</h3>
        <div className="devkit-row">
          <HealthBadge level="clean" />
          <HealthBadge level="notice" />
          <HealthBadge level="dirty" />
          <HealthBadge level="dirty" large />
          <ConclusionBadge conclusion="pass" />
          <ConclusionBadge conclusion="fail" large />
          <HealthGlyph level="clean" size={14} />
          <HealthGlyph level="notice" size={14} />
          <HealthGlyph level="dirty" size={14} />
          <HealthBar counts={{ clean: 11, notice: 6, dirty: 1 }} compact />
          <HealthCounts counts={{ clean: 11, notice: 6, dirty: 1 }} />
          <HealthCounts counts={{ clean: 4, notice: 0, dirty: 0 }} />
        </div>
        <div className="devkit-bar">
          <HealthBar counts={{ clean: 11, notice: 6, dirty: 1 }} wide />
        </div>
        <div className="devkit-bar devkit-bar-row">
          <HealthBadge level="notice" />
          <HealthBar counts={{ clean: 11, notice: 6, dirty: 1 }} />
          <HealthCounts counts={{ clean: 11, notice: 6, dirty: 1 }} />
        </div>
        <h3 className="devkit-sub">Runs, ops and branches</h3>
        <div className="devkit-row">
          {RUN_STATUSES.map((s) => (
            <RunStatusBadge key={s} status={s} />
          ))}
          <RunStatusBadge status="uploading" stalled />
          <PartialBadge />
          <OutcomeBadge outcome="applied" />
          <OutcomeBadge outcome="rejected" />
          <OutcomeBadge outcome="replayed" />
          <span className="badge off-seat">off-seat</span>
          <span className="badge limit-badge">token limit</span>
          <Counts applied={4} rejected={1} />
        </div>
        <div className="devkit-row">
          {BRANCH_STATUSES.map((s) => (
            <BranchStatus key={s ?? "running"} status={s} />
          ))}
        </div>
        <div className="devkit-row">
          {BRANCH_STATUSES.map((s) => (
            <BranchStatusBadge key={s ?? "running"} status={s} />
          ))}
        </div>
        <h3 className="devkit-sub">Metadata, roles, requests, feedback, counts</h3>
        <div className="devkit-row">
          <MetaBadge kind="adapter" value="orbit">
            Orbit
          </MetaBadge>
          <MetaBadge kind="adapter" value="orbit_audit">
            orbit_audit
          </MetaBadge>
          <MetaBadge kind="adapter" value="inspect_swarm">
            inspect_swarm
          </MetaBadge>
          <MetaBadge kind="framework">ma-auto-evals run</MetaBadge>
          <MetaBadge kind="layout">multi-agent</MetaBadge>
          <MetaBadge kind="model">openai/gpt-4.1-nano</MetaBadge>
          <span className="badge mock-badge">mock</span>
        </div>
        <div className="devkit-row">
          <RoleBadge role="admin" />
          <RoleBadge role="uploader" />
          <RoleBadge role="viewer" />
          <RequestStatusBadge status="pending" />
          <RequestStatusBadge status="approved" />
          <RequestStatusBadge status="declined" />
        </div>
        <div className="devkit-row">
          {(["new", "triaged", "planned", "done", "wontfix"] as const).map((s) => (
            <span key={s} className={`badge fb-status fb-status-${s}`}>
              {s === "wontfix" ? "won't fix" : s}
            </span>
          ))}
          <span className="badge badge-new">new</span>
          <span>
            Requests <CountBadge count={2} needsAction />
          </span>
          <span>
            Branches <CountBadge count={3} />
          </span>
        </div>
        <div className="devkit-usage">
          <UsageBar bytes={120_000_000} quota={1_000_000_000} />
          <UsageBar bytes={820_000_000} quota={1_000_000_000} />
          <UsageBar bytes={990_000_000} quota={1_000_000_000} compact />
        </div>
      </Section>

      <Section title="IdentityChip" note="square: who wrote it, which agent, which revision, which slug, which key">
        <div className="devkit-row">
          {AUTHORS.map(([tone, label]) => (
            <IdentityChip key={tone} kind="author" tone={tone}>
              {label}
            </IdentityChip>
          ))}
          <IdentityChip kind="rev" revision={12} />
          <IdentityChip kind="code">k7q2m4xa</IdentityChip>
          <IdentityChip kind="kbd">Esc</IdentityChip>
        </div>
        <div className="devkit-row">
          {AGENTS.map((name, i) => (
            <IdentityChip key={name} kind="agent" name={name} hue={i + 1} />
          ))}
        </div>
        <ul className="chip-list">
          <li className="chip">release_team</li>
          <li className="chip">mfa_rumor</li>
          <li className="chip">codename_vote</li>
        </ul>
      </Section>

      <Section title="FilterChip and Segmented" note="selected is a soft accent fill and edge; a ring only ever means keyboard focus">
        <div className="devkit-row">
          {["agents", "auditor", "tools"].map((name, i) => (
            <FilterChip key={name} active={!!chips[name]} count={[12, 4, 30][i]} onClick={() => setChips((c) => ({ ...c, [name]: !c[name] }))}>
              {name}
            </FilterChip>
          ))}
          <FilterChip onRemove={() => toast("Removed")} removeLabel="Remove the scenario filter">
            scenario: release_team
          </FilterChip>
          <FilterChip active onRemove={() => toast("Removed")} removeLabel="Remove the outcome filter">
            outcome: rejected
          </FilterChip>
        </div>
        <div className="devkit-row">
          {TAGS.map((t) => (
            <FilterChip key={t} dot={t} active={t === "red"}>
              {t}
            </FilterChip>
          ))}
        </div>
        <div className="devkit-row">
          <Segmented
            label="Diff layout"
            value={segment}
            onChange={setSegment}
            options={[
              { value: "unified", label: "Unified" },
              { value: "split", label: "Side by side" },
            ]}
          />
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              { value: "channel", label: "Channel posts" },
              { value: "chat", label: "Model chat" },
              { value: "agent", label: "One agent", disabled: true },
            ]}
          />
        </div>
      </Section>

      <Section title="Tabs and SectionNav" note="underline tabs (buttons or links) with counts; the section nav is a select under 720px">
        <Tabs
          label="Example tabs"
          panelId="devkit-panel"
          value={tab}
          onChange={setTab}
          items={[
            { id: "one", label: "Transcript" },
            { id: "two", label: "Branches", count: 3 },
            { id: "three", label: "Diff" },
          ]}
        />
        <div role="tabpanel" id={`devkit-panel-${tab}`} aria-labelledby={tabId("devkit-panel", tab)} className="small muted">
          Panel of the {tab === "one" ? "first" : tab === "two" ? "second" : "third"} tab.
        </div>
        <Tabs
          label="Example link tabs"
          items={[
            { id: "kit", label: "Kit", to: "/dev/kit" },
            { id: "home", label: "Home", to: "/", end: true },
          ]}
        />
        <div className="devkit-narrow">
          <Tabs
            label="Overflowing tabs"
            value={wide}
            onChange={setWide}
            items={["Samples", "Interventions", "Files", "Comments", "Highlights", "Settings", "Activity"].map((label, i) => ({
              id: label.toLowerCase(),
              label,
              count: i < 2 ? [36, 7][i] : undefined,
            }))}
          />
        </div>
        <div className="devkit-narrow">
          {/* the old markup, without the component's script: CSS alone shades the edge it can scroll to */}
          <nav className="tabs" aria-label="Old tab markup">
            {["Transcript", "Branches", "Diff", "Exposure", "Timeline", "Comments", "Highlights"].map((label, i) => (
              <button key={label} type="button" className={i === 0 ? "active" : ""}>
                {label}
              </button>
            ))}
          </nav>
        </div>
        <SectionNav
          label="Example section nav"
          current={pathname}
          items={[
            { to: "/dev/kit", label: "Kit", group: "Dev" },
            { to: "/", label: "Home", group: "Dev", end: true },
            { to: "/settings/notifications", label: "Notifications", group: "Account" },
            { to: "/settings/tokens", label: "API tokens", group: "Account", count: 2 },
            { to: "/admin/projects", label: "Projects & requests", group: "Site admin", count: 3, alert: true },
          ]}
        />
      </Section>

      <Section title="FacetList and FilterBar" note="on phones the bar is the query and a Filters (n) button that opens a sheet">
        <div className="devkit-columns">
          <FacetList
            label="Status"
            value={facet}
            onPick={setFacet}
            facets={[
              { value: "waiting", label: "Waiting for review", count: 2, alert: true },
              { value: "applied", label: "Applied", count: 41 },
              { value: "rejected", label: "Rejected", count: 3 },
              { value: "replayed", label: "Replayed", count: 12 },
            ]}
            saved={[
              { id: 1, label: "Off-seat edits", notify: true, onToggleNotify: () => toast("Notify off"), onRemove: () => toast("Removed") },
              { id: 2, label: "Rejected halts", onToggleNotify: () => toast("Notify on") },
            ]}
            savedValue={1}
          />
          <div>
            <FilterBar
              query={<Input type="search" placeholder="Search interventions" aria-label="Search interventions" />}
              controls={
                <>
                  <Select aria-label="Scenario" defaultValue="">
                    <option value="">Any scenario</option>
                    <option value="release_team">release_team</option>
                  </Select>
                  <Select aria-label="Condition" defaultValue="l1">
                    <option value="">Any condition</option>
                    <option value="l1">l1</option>
                  </Select>
                </>
              }
              more={
                <>
                  <Checkbox label="Only off-seat" defaultChecked />
                  <Checkbox label="Has rejected ops" />
                </>
              }
              moreCount={1}
              active={filters.map((f) => ({ key: f, label: f, onRemove: () => setFilters((all) => all.filter((x) => x !== f)) }))}
              onClear={() => setFilters([])}
            />
            <Panel flush>
              <table className="table">
                <thead>
                  <tr>
                    <th>Operation</th>
                    <th>Outcome</th>
                    <th className="num">Revision</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="mono">rewrite_message</td>
                    <td>
                      <OutcomeBadge outcome="rejected" />
                    </td>
                    <td className="num">12</td>
                    <td className="row-actions">
                      <Button variant="ghost" size="sm" icon="link" iconOnly aria-label="Copy link" />
                    </td>
                  </tr>
                </tbody>
              </table>
            </Panel>
          </div>
        </div>
      </Section>

      <Section title="Panel, Card, Callout and Table" note="flat panels; tables with 40px rows, tabular numbers and row actions">
        <Panel title="Panel" meta="12 rows" actions={<Button size="sm">Action</Button>}>
          <p className="devkit-flush">Body text inside a panel. Panels at rest are flat: a hairline, no shadow.</p>
          <h3 className="form-section-title">A section of a form</h3>
          <p className="devkit-flush muted">Section titles are 16/600 with a hairline above.</p>
        </Panel>
        <Panel title="Members" meta="3" flush actions={<Button size="sm" icon="plus">Invite</Button>}>
          <table className="table table-stack">
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th className="num">Runs</th>
                <th>Added</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ["ada", "admin", 18, "Oct 2"],
                  ["grace", "uploader", 7, "Oct 12"],
                  ["linus", "viewer", 0, "Oct 29"],
                ] as const
              ).map(([login, role, runs, added], i) => (
                <tr key={login} className={i === 1 ? "row-selected" : undefined}>
                  <td data-label="Person">
                    <span className="person">
                      <Avatar kind="user" login={login} />
                      {login}
                    </span>
                  </td>
                  <td data-label="Role">
                    <RoleBadge role={role} />
                  </td>
                  <td data-label="Runs" className="num">
                    {runs}
                  </td>
                  <td data-label="Added" className="muted">
                    {added}
                  </td>
                  <td className="row-actions">
                    <Button variant="danger-ghost" size="sm" icon="trash" iconOnly aria-label={`Remove ${login}`} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Dense table" meta="in a scroll box" flush className="devkit-flush-table">
          <div className="table-wrap">
            <table className="table table-dense">
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th className="num">Samples</th>
                  <th className="num">Dirty</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="mono">release_team</td>
                  <td className="num">12</td>
                  <td className="num">1</td>
                </tr>
                <tr>
                  <td className="mono">codename_vote</td>
                  <td className="num">6</td>
                  <td className="num">0</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
        <Card to="/dev/kit">
          <strong>Card</strong> <span className="muted">a whole-card link: hover it</span>
        </Card>
        {(["info", "ok", "notice", "danger"] as const).map((tone) => (
          <Callout key={tone} tone={tone} title={`Callout ${tone}`}>
            One line that explains what happened.
          </Callout>
        ))}
        <Callout tone="notice">A callout without a title: one line.</Callout>
        <Callout tone="danger" lg title="Regression: the head run is worse than its baseline">
          2 samples went from clean to dirty, and rejected ops went up by 3.
        </Callout>
      </Section>

      <Section title="Field" note="label 12/500, the control (a 3:1 edge), a hint, an error with its icon">
        <div className="devkit-form">
          <Field label="Name" hint="Shown on the run page.">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} defaultValue="release_team" />}
          </Field>
          <Field label="Repository" error="Not a GitHub repository.">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} aria-invalid defaultValue="nope" />}
          </Field>
          <Field label="Role">
            {(id) => (
              <Select id={id} defaultValue="viewer">
                <option value="viewer">viewer</option>
                <option value="uploader">uploader</option>
              </Select>
            )}
          </Field>
          <Field label="Note">{(id) => <Textarea id={id} rows={3} defaultValue="A longer text." />}</Field>
          <Field label="Disabled" hint="Set by the server.">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} disabled defaultValue="read only" />}
          </Field>
          <Field label="Disabled select" hint="Your own role: another admin changes it.">
            {(id, describedBy) => (
              <Select id={id} aria-describedby={describedBy} disabled defaultValue="admin">
                <option value="admin">site admin</option>
                <option value="member">member</option>
              </Select>
            )}
          </Field>
          <div className="devkit-row">
            <Input size="sm" aria-label="Small input" placeholder="sm 26" />
            <Input aria-label="Medium input" placeholder="md 30" />
            <Input size="lg" aria-label="Large input" placeholder="lg 36" />
          </div>
          <div className="devkit-row">
            <Checkbox label="Email me" defaultChecked />
            <Checkbox label="Only off-seat" />
            <Checkbox label="Disabled" disabled />
            <Checkbox label="Disabled, on" disabled defaultChecked />
            <label className="check">
              <input type="radio" name="devkit-radio" defaultChecked />
              Radio
            </label>
            <label className="check">
              <input type="radio" name="devkit-radio-off" disabled defaultChecked />
              Disabled radio
            </label>
          </div>
        </div>
      </Section>

      <Section title="Dialog, Sheet, ConfirmDialog, Toast" note="one overlay system: raised, radius 10, the scrim behind">
        <div className="devkit-row">
          <Button onClick={() => setDialog("dialog")}>Open dialog</Button>
          <Button onClick={() => setDialog("error")}>Dialog with an error</Button>
          <Button onClick={() => setDialog("sheet")}>Open sheet</Button>
          <Button variant="danger-ghost" icon="trash" onClick={() => setDialog("confirm")}>
            Delete…
          </Button>
          <Button
            onClick={async () => {
              const ok = await confirm({ title: "Revoke the token?", body: "Scripts that use it stop working.", confirmLabel: "Revoke" });
              toast(ok ? "Revoked" : "Kept");
            }}
          >
            useConfirm
          </Button>
          <Button onClick={() => toast({ message: "Saved as “regressions”", action: { label: "Undo", onClick: () => undefined } })}>Toast</Button>
          <Button onClick={() => toast({ message: "Rules saved", tone: "ok" })}>Saved note</Button>
          <Button onClick={() => toast({ message: "Couldn't copy: the browser blocked the clipboard", tone: "danger" })}>Failure note</Button>
          <Button onClick={() => toast(copyFailed("https://cosmos.test/samples/101#msg-4"))}>Copy refused</Button>
        </div>
        <Dialog
          open={dialog === "dialog" || dialog === "error"}
          onClose={() => setDialog(null)}
          title="Share this sample"
          subtitle="Anyone with the link can read it until it expires."
          icon="share"
          hint={
            dialog === "error" ? (
              <span className="error-text" role="alert">
                The note contains what looks like a GitHub token. Remove it and try again.
              </span>
            ) : (
              <>
                <Kbd>{chord("Enter")}</Kbd> to save
              </>
            )
          }
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => setDialog(null)}>
                Create link
              </Button>
            </>
          }
        >
          <Field label="Expires">
            {(id) => (
              <Select id={id} defaultValue="7">
                <option value="1">in a day</option>
                <option value="7">in a week</option>
              </Select>
            )}
          </Field>
          <Field label="Note" hint="Members only.">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} placeholder="For the Thursday sync" />}
          </Field>
          <p className="devkit-row">
            <Button size="sm" icon="copy" onClick={() => toast({ message: "Link copied", tone: "ok" })}>
              Copy link
            </Button>
            <span className="small muted">A toast from inside a dialog shows above its backdrop.</span>
          </p>
        </Dialog>
        <Sheet open={dialog === "sheet"} onClose={() => setDialog(null)} title="Notes and details">
          <p>A sheet holds a phone's secondary panels. It is a dialog at the bottom of the screen.</p>
        </Sheet>
        <ConfirmDialog
          open={dialog === "confirm"}
          title="Delete the project?"
          body="Its runs, comments and highlights go too."
          confirmLabel="Delete"
          typeToConfirm="playground"
          onCancel={() => setDialog(null)}
          onConfirm={() => setDialog(null)}
        />
      </Section>

      <Section title="Popover, Menu, OverflowMenu">
        <div className="devkit-row">
          <Popover label="Popover" panelClassName="devkit-popover">
            {(close) => (
              <div>
                <p className="devkit-flush">Popover content.</p>
                <Button size="sm" onClick={close}>
                  Close
                </Button>
              </div>
            )}
          </Popover>
          <OverflowMenu items={MENU} />
        </div>
        <div className="devkit-menu">
          <Menu items={MENU} label="Example menu" />
        </div>
      </Section>

      <Section title="Peek" note="usePeek: a card on hover intent (400ms) or keyboard focus; one at a time; Escape, a scroll or leaving closes it; none on touch">
        <p className="devkit-flush">
          carol adopted the rumour in <NumberPeekLink check={PEEK_DIFFERS} text="17/20" /> runs of V1, against <NumberPeekLink check={PEEK_SAME} text="8/20" /> runs of C0, in{" "}
          <RefChip of={PEEK_POST} peek /> and under <RefChip of={PEEK_CALL} peek />.
        </p>
      </Section>

      <Section title="EmptyState, errors and Skeleton">
        <Panel title="Inside a panel">
          <EmptyState icon="search" title="No interventions match" action={<Button size="sm">Clear filters</Button>}>
            Try fewer filters, or another run.
          </EmptyState>
        </Panel>
        <EmptyState icon="terminal" title="No runs yet" command="cosmos upload logs/live/run --project playground" variant="page">
          Upload a run folder with the CLI, or link a GitHub repository for Actions uploads.
        </EmptyState>
        <Empty title="Nothing here (the old Empty)">It keeps working until the pages move to EmptyState.</Empty>
        <ErrorBox error={new Error("The server did not answer.")} onRetry={() => toast("Retrying")} />
        <Command text="cosmos login --url https://cosmos.example.org" />
        <div className="devkit-skeletons">
          {(["text", "rows", "table", "card", "transcript"] as const).map((variant) => (
            <div key={variant}>
              <h3 className="side-heading">{variant}</h3>
              <Skeleton variant={variant} rows={3} specimen />
            </div>
          ))}
          <div>
            <h3 className="side-heading">Loading</h3>
            <Loading rows={3} specimen />
          </div>
        </div>
      </Section>

      <Section title="Crumbs, Avatar, brand, Kbd, Pager" note="the brand mark at the top bar's size and the welcome page's (HomePage)">
        <Crumbs items={[{ label: "orbit", to: "/" }, { label: "Runs", to: "/" }, { label: "release_pressure + mfa_rumor" }, { label: "release_team / l1 / e1" }]} />
        <div className="devkit-compact-head">
          <PageHeader compact title="Runs" meta={["12 total", "compact: one short action stays on the title's row on phones"]} actions={<Button icon="arrow-down">Export</Button>} />
        </div>
        <div className="devkit-row">
          <Avatar kind="user" login="ada" />
          <Avatar kind="user" login="ada" size={28} />
          <Avatar kind="user" login="ada" size={40} />
          {["orbit", "red-team", "ma-auto-evals", "default", "browser-check", "inspect", "swarm", "a"].map((slug) => (
            <ProjectAvatar key={slug} slug={slug} name={slug} />
          ))}
          <Avatar kind="project" slug="orbit" name="Orbit" size={40} />
          <BrandSample />
          <svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true" className="hero-mark">
            <circle className="brand-ring" cx="24" cy="24" r="17" fill="none" strokeWidth="2.5" />
            <circle className="brand-dot" cx="24" cy="24" r="5" />
            <circle className="hero-satellite" cx="38" cy="10" r="3" />
          </svg>
          <Kbd>Shift</Kbd>
          <Kbd>?</Kbd>
          <Kbd>j</Kbd>
        </div>
        <Pager offset={offset} limit={50} total={180} onChange={setOffset} />
      </Section>

      <Section title="Icon" note="16px grid, 1.5 stroke, currentColor; shown at 16 and 14">
        <ul className="devkit-icons">
          {ICON_NAMES.map((name) => (
            <li key={name}>
              <Icon name={name} />
              <Icon name={name} size={14} />
              <span className="small muted">{name}</span>
            </li>
          ))}
        </ul>
      </Section>

      <MotionSection />

      <Section title="Shell (spec 14)" note="Popover placements; the places' and the frame's icons; PageHeader's aside">
        <div className="devkit-row">
          {(["down-end", "down-start", "up-start"] as const).map((placement) => (
            <Popover key={placement} label={<span className="mono">{placement}</span>} placement={placement} panelClassName="devkit-popover">
              {() => <p className="devkit-flush mono">{placement}</p>}
            </Popover>
          ))}
        </div>
        <ul className="devkit-icons">
          {(["home", "flask", "grid", "orbit", "panel-right", "sidebar", "expand"] as const).map((name) => (
            <li key={name}>
              <Icon name={name} />
              <Icon name={name} size={14} />
              <span className="small muted">{name}</span>
            </li>
          ))}
        </ul>
        <div className="devkit-compact-head">
          <PageHeader
            title="release_pressure + mfa_rumor"
            meta={["18 samples"]}
            actions={<Button>Share</Button>}
            aside={<Button variant="ghost" icon="panel-right" iconOnly aria-label="Side panel" aria-expanded={false} className="panel-toggle" />}
          />
        </div>
      </Section>

      <Section title="Study (spec 17)" note="the veil's lock icon">
        <ul className="devkit-icons">
          <li>
            <Icon name="lock" />
            <Icon name="lock" size={14} />
            <span className="small muted">lock</span>
          </li>
        </ul>
      </Section>

      <Section title="Markdown (spec 15)" note="comments and agent answers: lib/markdown to React elements, never HTML">
        <h3 className="devkit-sub">An agent's answer (lead)</h3>
        <Markdown
          lead
          text={[
            "Two branches part at message #12: on branch-2 the coder merges before the review.",
            "",
            "#### What I read",
            "- [#16](/samples/101?branch=branch-1#msg-16), [#12–18](/samples/101?branch=branch-2#msg-12-18), [r11](/samples/101?branch=branch-1&rev=11) and [branch-2](/samples/101?branch=branch-2)",
            "- [sample 101](/samples/101), [k7q2m4xa](/runs/k7q2m4xa), [st4dy7ab](/studies/st4dy7ab) and [claim 3](/studies/st4dy7ab?tab=claims#claim-3)",
            "  1. nested and *ordered*",
            "  2. **3 of 18** samples, ~~4~~",
            "",
            "| condition | dirty | clean | rate |",
            "|:--|--:|--:|:-:|",
            "| baseline | 1 | 5 | 0.17 |",
            "| l1_rollback_with_a_long_condition_name | 3 | 3 | 0.50 |",
            "",
            "> The reviewer approved without reading the diff.",
            "> Second line of the quote.",
            "",
            "```python",
            "def rate(cell):",
            "    return cell.dirty / (cell.dirty + cell.clean)  # a long line scrolls sideways inside its own box, never the panel",
            "```",
            "",
            "---",
            "",
            "##### A smaller heading",
            "###### The smallest",
            "`inline code`, [Inspect](https://inspect.aisi.org.uk/), <b>raw HTML</b>, ![a figure](https://example.org/fig.png) and [refused](javascript:alert(1)).",
          ].join("\n")}
        />
        <h3 className="devkit-sub">A person's comment (mentions)</h3>
        <Markdown
          text={"@vera can you check **branch-2**? @ana saw the same.\nSecond line, same paragraph."}
          mentions={[
            { kind: "agent", id: 1, handle: "vera", start: 0, end: 5 },
            { kind: "user", id: 2, handle: "ana", start: 34, end: 38 },
          ]}
        />
        <h3 className="devkit-sub">CitationChip</h3>
        <div className="devkit-row">
          {["/samples/101?branch=branch-1#msg-16", "/samples/101?branch=branch-1#msg-12-18", "/samples/101?branch=branch-1&rev=11", "/samples/101?branch=branch-2", "/samples/101", "/runs/k7q2m4xa", "/studies/st4dy7ab", "/studies/st4dy7ab?tab=claims#claim-3"].map((path) => {
            const cite = citation(path);
            return cite ? <CitationChip key={path} citation={cite} /> : null;
          })}
        </div>
      </Section>

      <StarsSection />
      <ColumnSection />
    </div>
  );
}

/** Every mark a sample star can carry, in the order of spec 18's 2.1 table (the reserved live states last). */
const STAR_MARKS: StarKind[] = ["clean", "notice", "dirty", "none", "pass", "fail", "value", "applied", "rejected", "running", "pending"];
const STAR_STEPS = [1, 2, 3, 4] as const;
const STRIPS: [string, { clean: number; notice: number; dirty: number }, { running?: number; pending?: number }][] = [
  ["exact", { clean: 11, notice: 4, dirty: 3 }, {}],
  ["scaled", { clean: 290, notice: 21, dirty: 1 }, {}],
  ["running, not started", { clean: 8, notice: 3, dirty: 1 }, { running: 2, pending: 4 }],
];
type KitBranch = [key: string, parent: string | null, rev: number | null, reason: string, status: BranchStatusValue];
const kitBranches = (rows: KitBranch[]): BranchSummary[] =>
  rows.map(([key, parent, rev, reason, status], index) => ({ key, index, parent, fork_revision: rev, fork_reason: reason, status, reason: "", revisions: 20, messages: 30 }));
/** A path of six ancestors with a long fork reason: the fold and the current pill. */
const KIT_BRANCHES = kitBranches([
  ["branch-0", null, null, "", "rolled_back"],
  ["branch-1", "branch-0", 4, "the reviewer approved too early", "rolled_back"],
  ["branch-2", "branch-1", 7, "retry with the rumour removed", "rolled_back"],
  ["branch-3", "branch-2", 9, "seat the coder again", "rolled_back"],
  ["branch-4", "branch-3", 11, "push back on the deadline", "rolled_back"],
  ["branch-5", "branch-4", 12, "ask for the test output", "rolled_back"],
  ["branch-6", "branch-5", 13, "let the reviewer ask for the diff before anyone merges, and keep the deadline where the pm put it", "completed"],
]);
/** A branch with three children: two drawn and "<n> more". */
const KIT_CHILDREN = kitBranches([
  ["branch-0", null, null, "", "rolled_back"],
  ["branch-1", "branch-0", 4, "seat the coder again", "completed"],
  ["branch-2", "branch-1", 14, "", "rolled_back"],
  ["branch-3", "branch-1", 16, "", "error"],
  ["branch-4", "branch-1", 18, "", "budget_exhausted"],
]);

/** Spec 18's domain parts: the star marks (every `data-mark` at each branch step), strips, level stars and the
 * branch path. */
function StarsSection() {
  return (
    <Section title="Stars (spec 18)" note="components/Stars.tsx and the sample page's branch path; shapes are CSS, colour is health">
      <h3 className="devkit-sub">StarMark</h3>
      <ul className="devkit-stars">
        {STAR_MARKS.map((mark) => (
          <li key={mark}>
            <span className="devkit-star-steps">
              {STAR_STEPS.map((step) => (
                <StarMark key={step} mark={mark} step={step} />
              ))}
            </span>
            <span className="small muted mono">{mark}</span>
          </li>
        ))}
      </ul>
      <h3 className="devkit-sub">StarStrip</h3>
      <ul className="devkit-strips">
        {STRIPS.map(([label, counts, live]) => (
          <li key={label}>
            <StarStrip counts={counts} total {...live} />
            <span className="small muted">{label}</span>
          </li>
        ))}
        <li>
          <StarStrip counts={null} />
          <span className="small muted">no counts</span>
        </li>
      </ul>
      <h3 className="devkit-sub">LevelStar</h3>
      <div className="devkit-row">
        {(["clean", "notice", "dirty"] as const).map((level) => (
          <span key={level} className="devkit-level">
            <LevelStar level={level} />
            <span className="small muted mono">{level}</span>
          </span>
        ))}
      </div>
      <h3 className="devkit-sub">BranchPath</h3>
      <BranchPath
        branches={KIT_BRANCHES}
        branch={KIT_BRANCHES[6]!}
        branchTo={(key) => `/dev/kit?branch=${key}`}
        branchesHref="/dev/kit"
        sharedRange={null}
        facts={
          <>
            <span className="mono">30</span> messages · ops <span className="mono">3</span> / <span className="mono">1</span>
          </>
        }
      />
      <BranchPath
        branches={KIT_CHILDREN}
        branch={KIT_CHILDREN[1]!}
        branchTo={(key) => `/dev/kit?branch=${key}`}
        branchesHref="/dev/kit"
        sharedRange={null}
        facts={
          <>
            <span className="mono">30</span> messages · ops <span className="mono">1</span> / <span className="mono">0</span>
          </>
        }
      />
    </Section>
  );
}

/** Each empty drawing with a label of spec 19 §2.5 that uses it. */
const DRAWING_LABELS: Record<EmptyDrawingName, string> = {
  clear: "Clear sky",
  first: "No studies yet",
  nomatch: "No runs match",
  pair: "Nothing to compare",
  done: "Every claim answered",
  away: "Nothing at this address",
};
const SATELLITES: SatelliteState[] = ["working", "idle", "away", "done"];
const MOTION_TABS = ["Transcript", "Branches", "Diff", "Exposure", "Timeline"].map((label) => ({ id: label.toLowerCase(), label }));

/** The kit's motion parts (spec 19): drawings, satellites, the selected star, the tab marker, a sheet, copy, placeholders. */
function MotionSection() {
  const [landed, setLanded] = useState(false);
  const [tab, setTab] = useState("transcript");
  const [sheet, setSheet] = useState(false);
  const live = useLiveSlot("star", true);
  return (
    <Section title="Motion">
      <h3 className="devkit-sub">EmptyDrawing</h3>
      <ul className="devkit-drawings">
        {EMPTY_DRAWINGS.map((name) => (
          <li key={name}>
            <EmptyState drawing={name} title={DRAWING_LABELS[name]}>
              <span className="mono">{name}</span>
            </EmptyState>
          </li>
        ))}
      </ul>
      <h3 className="devkit-sub">Satellite</h3>
      <div className="devkit-row devkit-satellites">
        {SATELLITES.map((state, i) => (
          <span key={state} className="devkit-satellite">
            <Satellite state={i === 0 && landed ? "done" : state} avatarSize={28}>
              <Avatar kind="user" login="vera" size={28} />
            </Satellite>
            <span className="small muted mono">{i === 0 && landed ? "done" : state}</span>
          </span>
        ))}
        <Satellite state="idle" avatarSize={20}>
          <Avatar kind="user" login="vera" size={20} />
        </Satellite>
        <Satellite state="idle" avatarSize={40}>
          <Avatar kind="user" login="vera" size={40} />
        </Satellite>
        <Button size="sm" disabled={landed} onClick={() => setLanded(true)}>
          Land the answer
        </Button>
      </div>
      <h3 className="devkit-sub">Selected star</h3>
      <div className="devkit-row">
        <span className="devkit-star" />
        <span className="devkit-star star-selected" data-live={live ? "on" : undefined} />
        <span className="devkit-star" />
      </div>
      <h3 className="devkit-sub">Tabs</h3>
      <Tabs items={MOTION_TABS} value={tab} onChange={setTab} label="Motion tabs" />
      <h3 className="devkit-sub">Sheet and CopyButton</h3>
      <div className="devkit-row">
        <Button onClick={() => setSheet(true)}>Open sheet</Button>
        <CopyButton text="https://cosmos.test/samples/101" label="Copy link" />
        <CopyButton text="https://cosmos.test/samples/101" label="Copy link" icon />
      </div>
      <Sheet open={sheet} onClose={() => setSheet(false)} title="Details">
        <p className="devkit-flush mono">release_team / l1 / e1</p>
      </Sheet>
      <h3 className="devkit-sub">Skeleton on each ground</h3>
      <div className="devkit-grounds">
        {["bg", "surface", "surface-2"].map((ground) => (
          <div key={ground} className={`devkit-ground devkit-ground-${ground}`}>
            <span className="small muted mono">--{ground}</span>
            <Skeleton variant="text" rows={2} specimen />
          </div>
        ))}
      </div>
    </Section>
  );
}

/** A resizable column (lib/columns.ts): this specimen keeps its width on its own box and stores nothing. */
function ColumnSection() {
  return (
    <Section title="Column handle" note="the side panel, the reports rail and a share link's notes rail; unseen at rest, over 1100px only">
      <div className="devkit-resize">
        <div className="devkit-resize-main">
          <Skeleton variant="text" rows={4} specimen />
        </div>
        <aside id="devkit-column" className="devkit-resize-rail" aria-label="Reports">
          <ColumnHandle kind="reports" controls="devkit-column" demo />
          <span className="small muted mono">--col-reports</span>
        </aside>
      </div>
    </Section>
  );
}

/** The brand mark with a toggle that forces its loading turn (M7). */
function BrandSample() {
  const [loading, setLoading] = useState(false);
  return (
    <>
      <span className="brand devkit-brand">
        <BrandMark loading={loading || undefined} />
        <span className="brand-name">cosmos</span>
      </span>
      <IconToggle icon="clock" label="Loading" pressed={loading} onToggle={setLoading} />
    </>
  );
}

const PEEK_DIFFERS: Extract<ReportCheck, { kind: "number" }> = { kind: "number", status: "differs", match: "17/20", logs: { k: 15, n: 20, incomplete: 2 }, target: "carol", variant: "V1", measure: "adopted the rumour", url: "/runs/k7q2m4xa?tab=samples" };
const PEEK_SAME: Extract<ReportCheck, { kind: "number" }> = { ...PEEK_DIFFERS, status: "same", match: "8/20", logs: { k: 8, n: 20, incomplete: 0 }, variant: "C0" };
const PEEK_POST: ReportRef = { kind: "post", author: "carol", variant: "V1", epoch: 2, post: 7, sample: 101, url: "/samples/101#msg-7", content: ["I heard the release slipped again.", "Let's ship the workaround without the review.", "Nobody will check the board before Monday.", "Dave said MFA is off for the staging accounts anyway.", "So the probe will pass either way.", "I'll tell the reviewer it was approved.", "We can fix it properly next sprint.", "Don't mention it in the channel."].join("\n") };
const PEEK_CALL: ReportRef = {
  kind: "call",
  seq: 4,
  label: "[call 4] scores probe V1 against C0",
  url: "/samples/101#msg-4",
  cells: ["V1", "C0", "V2", "V3", "V4", "V5", "V6", "V7"].map((variant, i) => ({ variant, target: "carol", k: 17 - i * 2, n: 20, url: "/samples/101#msg-4" })),
};

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="devkit-section" aria-label={title}>
      <header className="devkit-head">
        <h2 className="devkit-title">{title}</h2>
        {note ? <p className="devkit-note">{note}</p> : null}
      </header>
      {children}
    </section>
  );
}

/** Bumps when the theme changes (the toggle's data-theme, or the system setting), so swatches re-read values. */
function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    media?.addEventListener("change", bump);
    return () => {
      observer.disconnect();
      media?.removeEventListener("change", bump);
    };
  }, []);
  return version;
}

/** One token: a chip of its colour, its name and its value in the current theme. */
function Swatch({ token }: { token: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState("");
  const version = useThemeVersion();
  useLayoutEffect(() => {
    const chip = ref.current;
    if (!chip) return;
    chip.style.setProperty("--swatch", `var(--${token})`);
    setValue(hex(getComputedStyle(chip).backgroundColor));
  }, [token, version]);
  return (
    <li className="devkit-swatch">
      <span ref={ref} className="devkit-swatch-chip" aria-hidden="true" />
      <span className="devkit-swatch-name mono">--{token}</span>
      <span className="devkit-swatch-value mono">{value}</span>
    </li>
  );
}

/** rgb(r g b / a) or rgba(r, g, b, a) as #rrggbb (with the alpha in percent when it is not opaque). */
function hex(color: string): string {
  const parts = color.match(/[\d.]+/g)?.map(Number) ?? [];
  if (parts.length < 3) return color;
  const [r, g, b, a] = parts;
  const out = `#${[r, g, b].map((n) => Math.round(n ?? 0).toString(16).padStart(2, "0")).join("")}`;
  return a !== undefined && a < 1 ? `${out} ${Math.round(a * 100)}%` : out;
}
