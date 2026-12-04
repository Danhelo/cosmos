// One agent (`/p/:project/agents/:handle`, docs/specs/15 §2.13): what it is doing now, its recent work, use and
// highlights; in the aside how to run it and, for those who may, its key, settings, tokens, switch and Delete.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError, api, type MentionRow, type Page, type ProjectAgent } from "../../api";
import { Feedback, useAction } from "../../components/Forms";
import { PanelToggle } from "../../components/SidePanel";
import { Avatar, Button, Callout, DisclosureIcon, PageHeader, Panel, Satellite, Skeleton, useArrival, useConfirm, useToast } from "../../components/ui";
import { useAsync, useDocumentTitle, useMe } from "../../hooks";
import { highlightTotalsLine, localPath, satelliteState } from "../../lib/agents";
import { timeAgo } from "../../lib/format";
import { projectName, projectPath } from "../../lib/projects";
import { usePanel } from "../../lib/sidePanel";
import { anchorLabel, turnLine } from "../../lib/threads";
import { ItemNotFound } from "../NotFound";
import { agentPath } from "./AgentCard";
import { AgentsLive } from "./AgentsPage";
import { activityOf, statusWords, whereLine } from "./lines";
import { KeyForm, MentionList, RunIt, SettingsForm, ShownOnce, Tokens, Usage } from "./parts";

/** Recent work: 20 per page. */
const PAGE = 20;

type Secret = { kind: "token" | "webhook"; value: string };

export function AgentPage() {
  const { project = "", handle: raw = "" } = useParams();
  // `agents/@new` opens an agent whose handle is a word the add page uses
  const handle = raw.replace(/^@/, "");
  return <AgentOf key={`${project}/${handle}`} project={project} handle={handle} />;
}

function Section({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  const id = `agent-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section className={className ?? "agent-section"} aria-labelledby={id}>
      <h2 id={id} className="agent-section-title">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** A closed-by-default section of the aside; `open` opens it once, by itself. */
function Disclosure({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(Boolean(open));
  useEffect(() => {
    if (open) setShown(true);
  }, [open]);
  return (
    <details className="agent-aside-section" open={shown} onToggle={(e) => setShown(e.currentTarget.open)}>
      <summary>
        <DisclosureIcon /> {title}
      </summary>
      <div className="agent-aside-body">{children}</div>
    </details>
  );
}

/** "Now": the turn's state line, its thread, and Stop for whoever may. */
function Now({ agent, onChanged }: { agent: ProjectAgent; onChanged: () => void }) {
  const now = agent.now!;
  const thread = now.thread;
  // the mention's own state (its step and who may stop it) only where the viewer may open its thread
  const state = useAsync(() => (thread ? api.mentionSteps(now.mention_id).then((s) => s.mention) : Promise.resolve(null)), [now.mention_id, thread !== null, now.step?.key, now.step?.status], { keepPrevious: true });
  const stop = useAction();
  const mention = state.data;
  const line = mention ? turnLine(mention)?.text : null;
  return (
    <Section title="Now">
      <p className="agent-now">
        {line ?? "Working"} ·{" "}
        {thread && !now.private ? <Link to={localPath(thread.url)}>{anchorLabel(thread)}</Link> : "Private question"}
      </p>
      {mention?.can_stop ? (
        <p className="agent-now-actions">
          <Button
            variant="ghost"
            size="sm"
            disabled={stop.busy}
            onClick={async () => {
              if (await stop.run(() => api.stopMention(now.mention_id))) onChanged();
            }}
          >
            Stop
          </Button>
          <Feedback error={stop.error} />
        </p>
      ) : null}
    </Section>
  );
}

function RecentWork({ project, handle, version, answered, first }: {
  project: string;
  handle: string;
  version: number;
  /** It has answered before, so its first page has rows. */
  answered: boolean;
  /** The first page, loaded with the agent so the page draws once (when it could not be, the section loads it). */
  first?: Page<MentionRow>;
}) {
  const [rows, setRows] = useState<MentionRow[] | undefined>(first?.items);
  const [total, setTotal] = useState(first?.total ?? 0);
  // the first page came with the agent: the first load is not needed
  const given = useRef(first !== undefined);
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  // how many rows are shown, so a reload keeps the pages already opened
  const shown = useRef(0);
  shown.current = rows?.length ?? 0;
  // the newest request: a reload that starts while "Show more" loads wins, so no page lands on rows it no longer follows
  const latest = useRef(0);
  const load = useCallback(
    async (offset: number) => {
      const request = ++latest.current;
      setBusy(true);
      try {
        const page = await api.mentions(project, { agent: handle, limit: offset ? PAGE : Math.max(PAGE, shown.current), offset });
        if (request !== latest.current) return;
        setRows((prev) => (offset ? [...(prev ?? []), ...page.items] : page.items));
        setTotal(page.total);
        setError(undefined);
      } catch (e) {
        if (request === latest.current) setError(e instanceof Error ? e : new Error(String(e)));
      } finally {
        if (request === latest.current) setBusy(false);
      }
    },
    [project, handle],
  );
  useEffect(() => {
    if (given.current) {
      given.current = false;
      return;
    }
    void load(0);
  }, [load, version]);
  let body;
  if (rows) {
    body = (
      <>
        <MentionList items={rows} detailed empty="No mentions yet" />
        {rows.length < total ? (
          <Button variant="ghost" size="sm" className="agent-more" disabled={busy} onClick={() => void load(rows.length)}>
            Show more
          </Button>
        ) : null}
      </>
    );
  } else if (error) {
    body = (
      <Callout tone="danger" role="alert" title="Couldn't load the mentions.">
        <Button size="sm" onClick={() => void load(0)}>
          Try again
        </Button>
      </Callout>
    );
  } else body = <Skeleton variant="rows" rows={answered ? 3 : 1} label="Loading the mentions" className="agent-work-skeleton" />;
  return <Section title="Recent work">{body}</Section>;
}

function SwitchSection({ project, agent, onChanged }: { project: string; agent: ProjectAgent; onChanged: () => void }) {
  const confirm = useConfirm();
  const toast = useToast();
  const toggle = useAction();
  const off = Boolean(agent.disabled_at);
  const note = off
    ? `Switched off ${timeAgo(agent.disabled_at!)}${agent.disabled_by ? ` by ${agent.disabled_by.login}` : ""}.${agent.can_enable ? "" : " Only a project admin can switch it on again."}`
    : null;
  return (
    <Disclosure title={off ? "Switch on" : "Switch off"}>
      <div className="agent-switch">
        {!off || agent.can_enable ? (
          <Button
            variant={off ? "secondary" : "danger-ghost"}
            size="sm"
            disabled={toggle.busy}
            onClick={async () => {
              if (!off && !(await confirm({ title: `Switch off @${agent.handle}?`, body: "Its tokens stop working at once and its open mentions expire. Its comments stay.", confirmLabel: "Switch off" }))) return;
              if (await toggle.run(() => (off ? api.patchAgent(project, agent.handle, { disabled: false }) : api.disableAgent(project, agent.handle)))) {
                toast(off ? `Switched on @${agent.handle}` : `Switched off @${agent.handle}`);
                onChanged();
              }
            }}
          >
            {off ? "Switch on" : "Switch off"}
          </Button>
        ) : null}
        {note ? <span className="small muted">{note}</span> : null}
        <Feedback error={toggle.error} />
      </div>
    </Disclosure>
  );
}

/** Delete, for good: the agent leaves the project's lists, and what it wrote stays under its name. */
function DeleteSection({ project, agent }: { project: string; agent: ProjectAgent }) {
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const remove = useAction();
  return (
    <Disclosure title="Delete">
      <div className="agent-switch">
        <Button
          variant="danger-ghost"
          size="sm"
          disabled={remove.busy}
          onClick={async () => {
            const body = "It leaves the project for good: its tokens, key and settings are removed, and it cannot be mentioned or switched on again. What it wrote stays under its name.";
            if (!(await confirm({ title: `Delete @${agent.handle}?`, body, confirmLabel: "Delete" }))) return;
            if (await remove.run(() => api.deleteAgent(project, agent.handle))) {
              toast(`Deleted @${agent.handle}`);
              navigate(projectPath(project, "/agents"), { replace: true });
            }
          }}
        >
          Delete @{agent.handle}
        </Button>
        <span className="small muted">What it wrote stays under its name.</span>
        <Feedback error={remove.error} />
      </div>
    </Disclosure>
  );
}

function AgentOf({ project, handle }: { project: string; handle: string }) {
  const me = useMe();
  // the agent and its first page of mentions together, so the page draws once with both: drawn apart, the
  // mentions' placeholder took a guess at their height and the panels under it moved when they landed
  const [first, setFirst] = useState<Page<MentionRow>>();
  const state = useAsync(async () => {
    const [found, mentions] = await Promise.all([api.agent(project, handle), api.mentions(project, { agent: handle, limit: PAGE }).catch(() => undefined)]);
    setFirst(mentions);
    return found;
  }, [project, handle]);
  const [secret, setSecret] = useState<Secret>();
  const [version, setVersion] = useState(0);
  const agent = state.data;
  const name = agent ? agent.display_name || agent.handle : `@${handle}`;
  useDocumentTitle(name, [projectName(me, project), "Agents"]);
  const arrive = useArrival(agent !== undefined, `${project}/${handle}`);
  usePanel({ kind: "other", scope: { project }, context: { type: "project", id: project, url: agentPath(project, handle), label: "this project" } });
  const reloadAgent = state.reload;
  const changed = useCallback(() => {
    reloadAgent();
    setVersion((v) => v + 1);
  }, [reloadAgent]);
  const crumbs = [{ label: "Agents", to: projectPath(project, "/agents") }, { label: `@${handle}` }];

  if (!agent) {
    if (state.error && !state.loading) {
      if (state.error instanceof ApiError && state.error.status === 404)
        return (
          <div className="page page-reading">
            <ItemNotFound title="Agent not found" />
          </div>
        );
      return (
        <div className="page agent-page">
          <PageHeader crumbs={crumbs} title={`@${handle}`} />
          <Callout tone="danger" role="alert" title={`Couldn't load @${handle}.`}>
            <Button size="sm" onClick={state.reload}>
              Try again
            </Button>
          </Callout>
        </div>
      );
    }
    return (
      <div className="page agent-page">
        <PageHeader crumbs={crumbs} title={`@${handle}`} />
        <Skeleton variant="card" rows={2} label={`Loading @${handle}`} />
      </div>
    );
  }

  const activity = activityOf(agent);
  const status = statusWords(agent, activity);
  const where = whereLine(agent);
  const origin = window.location.origin;
  const hosted = agent.runner === "hosted";
  const tokens = (agent.tokens ?? []).filter((t) => !t.revoked_at).length;
  return (
    <div className={`page agent-page${arrive ? ` ${arrive}` : ""}`}>
      <AgentsLive project={project} agents={[agent]} onMoved={changed} />
      <PageHeader
        crumbs={crumbs}
        className="agent-page-head"
        title={
          <span className="agent-page-title">
            <Satellite avatarSize={40} state={satelliteState(activity)}>
              <Avatar kind="agent" handle={agent.handle} name={name} src={agent.avatar_url} size={40} away={activity === "away" || activity === "off"} />
            </Satellite>
            <span className="agent-page-name" title={name}>
              {name}
            </span>
          </span>
        }
        meta={[
          <span key="handle" className="agent-handle">
            @{agent.handle}
          </span>,
          <span key="status" className="agent-status" data-tone={status.tone}>
            {status.text}
          </span>,
        ]}
        aside={<PanelToggle />}
      />
      <p className="agent-where" title={where}>
        {where}
      </p>
      <div className="agents-layout">
        <div className="agents-main">
          {agent.now ? <Now agent={agent} onChanged={changed} /> : null}
          <RecentWork key={`${project}/${agent.handle}`} project={project} handle={agent.handle} version={version} answered={Boolean(agent.last_answer)} first={first} />
          <Section title="Use">
            <Usage agent={agent} />
          </Section>
          {agent.highlights ? (
            <Section title="Highlights it proposed">
              {/* totals only: no per-member numbers */}
              <p className="small num">{highlightTotalsLine(agent.highlights)}</p>
            </Section>
          ) : null}
        </div>
        <aside className="agents-aside agent-aside">
          {secret ? (
            <ShownOnce title={secret.kind === "token" ? `New token for @${agent.handle}.` : "Webhook signing secret."} secret={secret.value} onDone={() => setSecret(undefined)} />
          ) : null}
          {!hosted ? (
            <Panel title="Run it" className="run-it-panel">
              <RunIt agent={agent} token={secret?.kind === "token" ? secret.value : undefined} origin={origin} />
            </Panel>
          ) : null}
          {hosted ? (
            <Disclosure title="Model and API key" open={!agent.key && agent.is_owner}>
              {agent.is_owner ? <KeyForm slug={project} agent={agent} onSaved={changed} /> : <p className="small muted">Only {agent.owner?.login ?? "its owner"} sets this agent's model and key.</p>}
            </Disclosure>
          ) : null}
          {agent.can_edit ? (
            <Disclosure title="Settings">
              <SettingsForm key={agent.handle} slug={project} agent={agent} onSaved={changed} onSecret={(value) => setSecret({ kind: "webhook", value })} />
            </Disclosure>
          ) : null}
          {!hosted && agent.can_edit ? (
            <Disclosure title={`Tokens (${tokens})`} open={secret?.kind === "token"}>
              <Tokens slug={project} agent={agent} onChanged={changed} onToken={(value) => setSecret({ kind: "token", value })} />
            </Disclosure>
          ) : null}
          {agent.can_edit ? <SwitchSection project={project} agent={agent} onChanged={changed} /> : null}
          {agent.can_edit ? <DeleteSection project={project} agent={agent} /> : null}
        </aside>
      </div>
    </div>
  );
}
