import { useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { BranchStatus, CountBadge, MetaBadge, OutcomeBadge, RunStatusBadge } from "../components/Badges";
import { HealthBadge, HealthBar, HealthGlyph } from "../components/Health";
import { RoleBadge } from "../components/Projects";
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
  ConfirmDialog,
  Crumbs,
  Dialog,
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
  useToast,
  type ButtonVariant,
  type MenuEntry,
  type Tone,
} from "../components/ui";

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "ghost", "danger", "danger-ghost"];
const TONES: Tone[] = ["neutral", "info", "ok", "notice", "danger"];
const MENU: MenuEntry[] = [
  { label: "Copy link", icon: "link", kbd: "c" },
  { label: "Open in a new tab", icon: "external" },
  "separator",
  { label: "Delete", icon: "trash", danger: true },
];

/**
 * Every primitive of the kit in its variants and states, on one page (`/dev/kit`). Only dev and mock builds
 * have this route, so a production bundle carries none of it; the screenshot tools shoot it in every theme.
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
  const [tab, setTab] = useState<"one" | "two" | "three">("one");
  const [chips, setChips] = useState<Record<string, boolean>>({ agents: true });
  const [facet, setFacet] = useState<string | undefined>("rejected");
  const [pinned, setPinned] = useState(false);
  const [dialog, setDialog] = useState<"dialog" | "sheet" | "confirm" | null>(null);
  return (
    <div className="page devkit">
      <PageHeader
        crumbs={[{ label: "Dev", to: "/dev/kit" }, { label: "Kit" }]}
        title="Kit"
        badges={<Badge tone="info">A0</Badge>}
        pin={<IconToggle icon="pin" label="Pin" pressedLabel="Pinned" pressed={pinned} onToggle={setPinned} />}
        actions={<Button variant="primary" icon="plus">New thing</Button>}
        overflow={<OverflowMenu items={MENU} />}
        meta={["web/src/components/ui", "docs/ui.md"]}
      />

      <Section title="Button">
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
          <Button icon="copy">With icon</Button>
          <Button icon="gear" iconOnly aria-label="Settings" />
          <Button loading>Loading</Button>
          <Button disabled>Disabled</Button>
          <Button variant="primary" disabled>
            Primary disabled
          </Button>
          <ButtonLink to="/dev/kit" icon="external">
            ButtonLink
          </ButtonLink>
        </div>
      </Section>

      <Section title="Badge">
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
          <Badge tone="ok" glyph="check">
            with glyph
          </Badge>
        </div>
      </Section>

      <Section title="Domain badges">
        <div className="devkit-row">
          <HealthBadge level="clean" />
          <HealthBadge level="notice" />
          <HealthBadge level="dirty" />
          <HealthGlyph level="notice" />
          <HealthBar counts={{ clean: 11, notice: 6, dirty: 1 }} compact />
        </div>
        <div className="devkit-row">
          <OutcomeBadge outcome="applied" />
          <OutcomeBadge outcome="rejected" />
          <RunStatusBadge status="parsing" />
          <BranchStatus status="completed" />
          <BranchStatus status="rolled_back" />
          <BranchStatus status={null} />
          <RoleBadge role="admin" />
          <RoleBadge role="viewer" />
        </div>
        <div className="devkit-row">
          <MetaBadge kind="adapter" value="orbit">
            Orbit
          </MetaBadge>
          <MetaBadge kind="layout">multi-agent</MetaBadge>
          <MetaBadge kind="model">gpt-4.1-nano</MetaBadge>
          <span>
            Requests <CountBadge count={2} needsAction />
          </span>
          <span>
            Branches <CountBadge count={3} />
          </span>
        </div>
      </Section>

      <Section title="IdentityChip">
        <div className="devkit-row">
          <IdentityChip kind="author" tone="agent">
            planner
          </IdentityChip>
          <IdentityChip kind="author" tone="as">
            auditor as planner
          </IdentityChip>
          <IdentityChip kind="author" tone="auditor">
            auditor
          </IdentityChip>
          <IdentityChip kind="author" tone="harness">
            tool
          </IdentityChip>
          <IdentityChip kind="agent" name="reviewer" hue={2} />
          <IdentityChip kind="rev" revision={3} />
          <IdentityChip kind="code">k7q2m4xa</IdentityChip>
          <IdentityChip kind="kbd">Esc</IdentityChip>
        </div>
      </Section>

      <Section title="FilterChip and Segmented">
        <div className="devkit-row">
          {["agents", "auditor", "tools"].map((name, i) => (
            <FilterChip key={name} active={!!chips[name]} count={[12, 4, 30][i]} onClick={() => setChips((c) => ({ ...c, [name]: !c[name] }))}>
              {name}
            </FilterChip>
          ))}
          <FilterChip dot="red" onRemove={() => toast("Removed")} removeLabel="Remove the tag filter">
            regression
          </FilterChip>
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
        </div>
      </Section>

      <Section title="Tabs and SectionNav">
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
        <SectionNav
          label="Example section nav"
          current={pathname}
          items={[
            { to: "/dev/kit", label: "Kit", group: "Dev" },
            { to: "/", label: "Home", group: "Dev", end: true },
            { to: "/settings/tokens", label: "API tokens", group: "Account", count: 2 },
          ]}
        />
      </Section>

      <Section title="FacetList and FilterBar">
        <div className="devkit-columns">
          <FacetList
            label="Outcome"
            value={facet}
            onPick={setFacet}
            facets={[
              { value: "applied", label: "Applied", count: 41 },
              { value: "rejected", label: "Rejected", count: 3, alert: true },
            ]}
            saved={[{ id: 1, label: "Off-seat edits", notify: true }]}
          />
          <FilterBar
            query={<Input type="search" placeholder="Search" aria-label="Search" />}
            controls={
              <Select aria-label="Condition" defaultValue="">
                <option value="">Any condition</option>
                <option value="l1">l1</option>
              </Select>
            }
            more={<Checkbox label="Only off-seat" />}
            moreCount={1}
            active={[{ key: "op", label: "op: edit", onRemove: () => toast("Filter removed") }]}
            onClear={() => toast("Cleared")}
          />
        </div>
      </Section>

      <Section title="Panel, Card and Callout">
        <Panel title="Panel" meta="12 rows" actions={<Button size="sm">Action</Button>}>
          <p>Body text inside a panel.</p>
        </Panel>
        <Panel title="Flush panel" flush>
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="num">Count</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>release_team</td>
                <td className="num">12</td>
              </tr>
            </tbody>
          </table>
        </Panel>
        <Card to="/dev/kit">
          <strong>Card</strong> <span className="muted">a whole-card link</span>
        </Card>
        {(["info", "ok", "notice", "danger"] as const).map((tone) => (
          <Callout key={tone} tone={tone} title={`Callout ${tone}`}>
            One line that explains what happened.
          </Callout>
        ))}
      </Section>

      <Section title="Field">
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
          <Checkbox label="Email me" defaultChecked />
        </div>
      </Section>

      <Section title="Dialog, Sheet, ConfirmDialog, Toast">
        <div className="devkit-row">
          <Button onClick={() => setDialog("dialog")}>Open dialog</Button>
          <Button onClick={() => setDialog("sheet")}>Open sheet</Button>
          <Button variant="danger-ghost" onClick={() => setDialog("confirm")}>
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
        </div>
        <Dialog
          open={dialog === "dialog"}
          onClose={() => setDialog(null)}
          title="Dialog title"
          subtitle="A subtitle"
          icon="share"
          hint="Ctrl+Enter to save"
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => setDialog(null)}>
                Save
              </Button>
            </>
          }
        >
          <p>Dialog body.</p>
        </Dialog>
        <Sheet open={dialog === "sheet"} onClose={() => setDialog(null)} title="Sheet title">
          <p>Sheet body.</p>
        </Sheet>
        <ConfirmDialog
          open={dialog === "confirm"}
          title="Delete the project?"
          body="Its runs, comments and highlights go too."
          confirmLabel="Delete"
          typeToConfirm="orbit-dev"
          onCancel={() => setDialog(null)}
          onConfirm={() => setDialog(null)}
        />
      </Section>

      <Section title="Popover, Menu, OverflowMenu">
        <div className="devkit-row">
          <Popover label="Popover" panelClassName="devkit-popover">
            {(close) => (
              <div>
                <p>Popover content.</p>
                <Button size="sm" onClick={close}>
                  Close
                </Button>
              </div>
            )}
          </Popover>
          <OverflowMenu items={MENU} />
        </div>
        <Menu items={MENU} label="Example menu" />
      </Section>

      <Section title="EmptyState and Skeleton">
        <EmptyState icon="search" title="No interventions match" action={<Button size="sm">Clear filters</Button>}>
          Try fewer filters.
        </EmptyState>
        <EmptyState icon="terminal" title="No runs yet" command="cosmos upload logs/live/run" />
        {(["text", "rows", "table", "card", "transcript"] as const).map((variant) => (
          <Skeleton key={variant} variant={variant} rows={3} />
        ))}
      </Section>

      <Section title="Crumbs, Avatar, Kbd">
        <Crumbs items={[{ label: "orbit", to: "/" }, { label: "Runs", to: "/" }, { label: "k7q2m4xa" }]} />
        <div className="devkit-row">
          <Avatar kind="user" login="ada" />
          <Avatar kind="user" login="ada" size={28} />
          <Avatar kind="user" login="ada" size={40} />
          <Avatar kind="project" slug="orbit" name="Orbit" />
          <Avatar kind="project" slug="orbit" name="Orbit" size={40} />
          <Kbd>Shift</Kbd>
          <Kbd>?</Kbd>
        </div>
      </Section>

      <Section title="Icon">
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
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="devkit-section" aria-label={title}>
      <h2 className="devkit-title">{title}</h2>
      {children}
    </section>
  );
}
