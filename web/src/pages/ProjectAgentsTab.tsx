import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  api,
  type AgentProvider,
  type AgentRunner,
  type AgentSettings,
  type AgentTemplate,
  type MentionRow,
  type ProjectAgent,
  type ProjectDetail,
} from "../api";
import { Avatar } from "../components/Comments";
import { CopyButton } from "../components/CopyButton";
import { Feedback, ReadOnly, useAction } from "../components/Forms";
import { Async, Empty } from "../components/States";
import { Button, FilterChip, useConfirm, useToast } from "../components/ui";
import { useAsync } from "../hooks";
import {
  compactCount,
  handleProblem,
  highlightTotalsLine,
  inboxCurl,
  INSTALL_CLI,
  LIMITS,
  localPath,
  mcpConfig,
  PRESETS,
  PROVIDERS,
  runCommand,
  runnerLabel,
  RUNNERS,
  statusText,
  TEMPLATES,
  tokenLine,
  type Preset,
} from "../lib/agents";
import { stateLine } from "../lib/mentions";
import { formatDate, plural, timeAgo } from "../lib/format";

function Snippet({ label, text }: { label: string; text: string }) {
  return (
    <div className="snippet">
      <div className="snippet-head">
        <span className="snippet-label">{label}</span>
        <CopyButton text={text} label="Copy" />
      </div>
      <pre className="snippet-body">
        <code>{text}</code>
      </pre>
    </div>
  );
}

function StatusDot({ agent }: { agent: ProjectAgent }) {
  const live = agent.status === "online" || (agent.runner === "hosted" && agent.key !== null);
  const tone = agent.status === "disabled" ? "disabled" : live ? "online" : "offline";
  return (
    <span className={`agent-status agent-status-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      {statusText(agent)}
      {agent.runner !== "hosted" && agent.status === "offline" && agent.last_seen_at ? <span className="muted">· seen {timeAgo(agent.last_seen_at)}</span> : null}
    </span>
  );
}

// --- running it -----------------------------------------------------------------------------

/** How to start the agent: the bridge command per CLI, or the MCP config and inbox URL of an external one. */
function RunIt({ agent, token, origin }: { agent: ProjectAgent; token?: string; origin: string }) {
  const [preset, setPreset] = useState<Preset["id"]>("claude");
  if (agent.runner === "hosted") return null;
  if (agent.runner === "external") {
    return (
      <div className="run-it">
        <Snippet label="MCP server (mcpServers JSON)" text={mcpConfig(origin, token)} />
        <Snippet label="or the inbox over REST" text={`${tokenLine(token)}\n${inboxCurl(origin)}`} />
        <p className="small muted">
          Read the inbox (the <code>inbox</code> tool or <code>GET /api/agent/inbox</code>, a long poll with <code>?wait=</code>; or the event stream{" "}
          <code>/api/agent/events</code>), post <code>progress</code> while working, then <code>reply</code>, <code>ack</code> or <code>fail</code> each mention.
        </p>
      </div>
    );
  }
  const chosen = PRESETS.find((p) => p.id === preset)!;
  return (
    <div className="run-it">
      <div className="preset-picker" role="radiogroup" aria-label="Agent CLI">
        {PRESETS.map((p) => (
          <FilterChip key={p.id} role="radio" aria-checked={p.id === preset} aria-pressed={undefined} active={p.id === preset} onClick={() => setPreset(p.id)}>
            {p.label}
          </FilterChip>
        ))}
      </div>
      <Snippet label="in a terminal on your machine" text={`${tokenLine(token)}\n${runCommand(origin, agent.handle, preset, agent.settings.template)}`} />
      <p className="small muted">
        {chosen.note} It wakes once per mention in an empty folder, sees only cosmos's tools for this project, and posts its answer here. Without the cosmos CLI, install
        it with <code>{INSTALL_CLI}</code>.
      </p>
    </div>
  );
}

/** A secret shown once: the agent token or webhook secret, with what to do with it. */
function ShownOnce({ title, secret, children, onDone }: { title: string; secret: string; children?: ReactNode; onDone: () => void }) {
  return (
    <div className="shown-once" role="status">
      <p className="shown-once-title">
        <strong>{title}</strong> It is shown only now: copy it somewhere safe.
      </p>
      <div className="token-value">
        <code>{secret}</code>
        <CopyButton text={secret} />
      </div>
      {children}
      <Button size="sm" className="shown-once-done" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

// --- one agent ------------------------------------------------------------------------------

function KeyForm({ slug, agent, onSaved }: { slug: string; agent: ProjectAgent; onSaved: () => void }) {
  const [provider, setProvider] = useState<AgentProvider>(agent.key?.provider ?? "anthropic");
  const [model, setModel] = useState(agent.key?.model ?? "");
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(agent.key?.base_url ?? "");
  const confirm = useConfirm();
  const toast = useToast();
  const save = useAction();
  const remove = useAction();
  const hint = PROVIDERS.find((p) => p.id === provider)!;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = { provider, model: model.trim(), api_key: key.trim(), base_url: provider === "openai_compatible" ? baseUrl.trim() : null };
    if (await save.run(() => api.putAgentKey(slug, agent.handle, body), "Key saved. It is never shown again.")) {
      setKey("");
      onSaved();
    }
  };
  return (
    <form className="agent-section" onSubmit={submit}>
      <h4 className="sub-heading">Model and API key</h4>
      {agent.key ? (
        <p className="small">
          Using <strong>{PROVIDERS.find((p) => p.id === agent.key!.provider)?.label}</strong> <code>{agent.key.model}</code>
          {agent.key.base_url ? <> at <code>{agent.key.base_url}</code></> : null}, set {timeAgo(agent.key.created_at)}
          {agent.key.last_used_at ? `, last used ${timeAgo(agent.key.last_used_at)}` : ", not used yet"}.
        </p>
      ) : (
        <p className="small muted">A hosted agent answers only once it has a key.</p>
      )}
      <fieldset className="form-grid" disabled={save.busy}>
        <label className="form-row">
          <span className="form-label">Provider</span>
          <select value={provider} onChange={(e) => setProvider(e.target.value as AgentProvider)}>
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="form-row">
          <span className="form-label">Model</span>
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={hint.model} maxLength={200} required />
        </label>
        {provider === "openai_compatible" ? (
          <label className="form-row form-row-wide">
            <span className="form-label">Base URL</span>
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://llm.example.com/v1" maxLength={500} required inputMode="url" />
          </label>
        ) : null}
        <label className="form-row form-row-wide">
          <span className="form-label">API key</span>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={agent.key ? "paste a new key to replace it" : "paste the key"} autoComplete="off" spellCheck={false} required minLength={8} />
          <span className="field-help">Stored encrypted, used only for this agent, never shown again or logged. Use a key with a spending limit.</span>
        </label>
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={save.busy || !model.trim() || key.trim().length < 8}>
          {save.busy ? "Saving…" : agent.key ? "Replace key" : "Save key"}
        </button>
        {agent.key ? (
          <Button
            variant="danger-ghost"
            size="sm"
            disabled={remove.busy}
            onClick={async () => {
              const ok = await confirm({ title: `Remove the API key of @${agent.handle}?`, body: "It stops answering until it has a new one.", confirmLabel: "Remove key" });
              if (ok && (await remove.run(() => api.deleteAgentKey(slug, agent.handle)))) {
                toast(`Removed the key of @${agent.handle}`);
                onSaved();
              }
            }}
          >
            Remove key…
          </Button>
        ) : null}
        <Feedback error={save.error ?? remove.error} done={save.done} />
      </div>
    </form>
  );
}

function SettingsForm({ slug, agent, onSaved, onSecret }: { slug: string; agent: ProjectAgent; onSaved: () => void; onSecret: (secret: string) => void }) {
  const [name, setName] = useState(agent.display_name);
  const [description, setDescription] = useState(agent.description);
  const [label, setLabel] = useState(agent.model_label);
  const [template, setTemplate] = useState<AgentTemplate | "">(agent.settings.template ?? "");
  const [instructions, setInstructions] = useState(agent.settings.instructions ?? "");
  const [webhook, setWebhook] = useState(agent.settings.webhook_url ?? "");
  const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(LIMITS.map((l) => [l.key, String(agent.settings[l.key] ?? "")])));
  const save = useAction();
  const shown = LIMITS.filter((l) => !l.hosted || agent.runner === "hosted");
  // A hosted agent runs on its owner's API key: anyone else may lower its limits, not raise them.
  const ownerOnly = agent.runner === "hosted" && !agent.is_owner;
  const bad = shown.find((l) => {
    const n = Number(limits[l.key]);
    return !Number.isInteger(n) || n < l.min || n > l.max;
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const settings: Partial<AgentSettings> = Object.fromEntries(shown.map((l) => [l.key, Number(limits[l.key])]));
    settings.template = template || null;
    settings.instructions = instructions.trim();
    settings.webhook_url = webhook.trim() || null;
    let secret: string | undefined;
    const ok = await save.run(async () => {
      const result = await api.patchAgent(slug, agent.handle, { display_name: name.trim() || agent.handle, description: description.trim(), model_label: label.trim(), settings });
      secret = result.webhook_secret;
    }, "Saved.");
    if (ok) {
      if (secret) onSecret(secret);
      onSaved();
    }
  };
  return (
    <form className="agent-section" onSubmit={submit}>
      <h4 className="sub-heading">Settings</h4>
      <fieldset className="form-grid" disabled={save.busy}>
        <label className="form-row">
          <span className="form-label">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        </label>
        <label className="form-row">
          <span className="form-label">Model label on its replies</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} placeholder="Codex · gpt-5" disabled={agent.runner === "hosted"} title={agent.runner === "hosted" ? "A hosted agent shows its model" : undefined} />
        </label>
        <label className="form-row form-row-wide">
          <span className="form-label">Description</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="What to ask it" />
        </label>
        {agent.runner === "hosted" ? (
          <>
            {ownerOnly ? (
              <span className="field-help form-row-wide">
                @{agent.handle} runs on {agent.owner?.login ?? "its owner"}'s API key: only they change its instructions or raise its limits. You can lower the limits, or disable it.
              </span>
            ) : null}
            <label className="form-row form-row-wide">
              <span className="form-label">Instructions</span>
              <select value={template} onChange={(e) => setTemplate(e.target.value as AgentTemplate | "")} disabled={ownerOnly}>
                <option value="">explain (the default)</option>
                {TEMPLATES.filter((t) => t.id !== "explain").map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-row form-row-wide">
              <span className="form-label">Your own instructions, after the template's</span>
              <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={3} maxLength={4000} placeholder="Always mention the PR number." disabled={ownerOnly} />
            </label>
          </>
        ) : null}
        {shown.map((l) => (
          <label key={l.key} className="form-row">
            <span className="form-label">{l.label}</span>
            <input
              value={limits[l.key]}
              onChange={(e) => setLimits({ ...limits, [l.key]: e.target.value.trim() })}
              inputMode="numeric"
              aria-invalid={bad?.key === l.key ? true : undefined}
              aria-describedby={bad?.key === l.key ? `${agent.handle}-limit-error` : undefined}
            />
            {bad?.key === l.key ? (
              <span className="field-error" id={`${agent.handle}-limit-error`}>
                A whole number from {l.min.toLocaleString("en-US")} to {l.max.toLocaleString("en-US")}
              </span>
            ) : null}
          </label>
        ))}
        {agent.runner !== "hosted" ? (
          <label className="form-row form-row-wide">
            <span className="form-label">Webhook URL (optional)</span>
            <input value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://your-agent.example.com/cosmos" maxLength={2000} inputMode="url" />
            <span className="field-help">
              Gets <code>POST {"{"}"event": "mention", "mention_id"{"}"}</code> for each mention, signed with <code>X-Cosmos-Signature: sha256=…</code>
              {agent.webhook_secret_set ? " (a secret is set)" : ""}.
            </span>
          </label>
        ) : null}
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={save.busy || Boolean(bad)}>
          {save.busy ? "Saving…" : "Save settings"}
        </button>
        <Feedback error={save.error} done={save.done} />
      </div>
    </form>
  );
}

function Tokens({ slug, agent, onChanged, onToken }: { slug: string; agent: ProjectAgent; onChanged: () => void; onToken: (token: string) => void }) {
  const confirm = useConfirm();
  const toast = useToast();
  const make = useAction();
  const revoke = useAction();
  const tokens = (agent.tokens ?? []).filter((t) => !t.revoked_at);
  return (
    <div className="agent-section">
      <h4 className="sub-heading">Tokens</h4>
      {tokens.length ? (
        <ul className="token-list">
          {tokens.map((t) => (
            <li key={t.id}>
              <code>cosa_{t.prefix}_…</code>
              <span className="small muted">
                made {timeAgo(t.created_at)} · {t.last_used_at ? `used ${timeAgo(t.last_used_at)}` : "never used"}
              </span>
              <Button
                variant="danger-ghost"
                size="sm"
                className="push"
                disabled={revoke.busy}
                onClick={async () => {
                  const ok = await confirm({ title: `Revoke cosa_${t.prefix}_…?`, body: "Whatever runs with it stops at once.", confirmLabel: "Revoke" });
                  if (ok && (await revoke.run(() => api.revokeAgentToken(slug, agent.handle, t.id)))) {
                    toast(`Revoked cosa_${t.prefix}_…`);
                    onChanged();
                  }
                }}
              >
                Revoke…
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">No live token: nothing can answer as @{agent.handle} until you make one.</p>
      )}
      {agent.is_owner ? (
        <button
          type="button"
          className="btn btn-small"
          disabled={make.busy}
          onClick={async () => {
            let token = "";
            if (await make.run(async () => void (token = (await api.newAgentToken(slug, agent.handle)).token))) {
              onToken(token);
              onChanged();
            }
          }}
        >
          New token
        </button>
      ) : null}
      <Feedback error={make.error ?? revoke.error} />
    </div>
  );
}

function Usage({ agent }: { agent: ProjectAgent }) {
  const days = (agent.usage ?? []).slice(-7).reverse();
  if (!days.length) return <p className="small muted">No answers yet.</p>;
  return (
    <div className="table-wrap">
      <table className="table usage-table">
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col" className="num">
              Replies
            </th>
            {agent.runner === "hosted" ? (
              <th scope="col" className="num">
                Tokens in / out
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <td>{d.day}</td>
              <td className="num">{d.replies}</td>
              {agent.runner === "hosted" ? (
                <td className="num">
                  {compactCount(d.input_tokens)} / {compactCount(d.output_tokens)}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MentionList({ items }: { items: MentionRow[] }) {
  if (!items.length) return <p className="small muted">No mentions yet.</p>;
  return (
    <ul className="mention-history">
      {items.map((m) => {
        const line = stateLine({ ...m, handle: m.agent, display_name: m.agent, progress_at: null });
        const author = m.comment.author;
        return (
          <li key={m.id}>
            <span className={`badge mention-badge mention-badge-${line.tone}`}>{m.status}</span>
            <span className="mention-history-main">
              <Link to={localPath(m.thread.url)} className="mention-history-body">
                {m.comment.deleted ? <em className="muted">a deleted comment</em> : m.comment.body}
              </Link>
              <span className="small muted">
                {author.kind === "agent" ? `@${author.handle}` : author.login} → @{m.agent} · {m.thread.target_type} ·{" "}
                <time dateTime={m.created_at} title={formatDate(m.created_at)}>
                  {timeAgo(m.created_at)}
                </time>
                {m.note && m.status !== "answered" ? ` · ${m.note}` : ""}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function AgentDetail({ slug, handle, onChanged, origin }: { slug: string; handle: string; onChanged: () => void; origin: string }) {
  const confirm = useConfirm();
  const toast = useToast();
  const detail = useAsync(() => api.agent(slug, handle), [slug, handle]);
  const recent = useAsync(() => api.mentions(slug, { agent: handle, limit: 8 }), [slug, handle]);
  const [secret, setSecret] = useState<{ kind: "token" | "webhook"; value: string }>();
  const toggle = useAction();
  const changed = () => {
    detail.reload();
    recent.reload();
    onChanged();
  };
  return (
    <Async state={detail} rows={3}>
      {(agent) => (
        <div className="agent-detail">
          {secret ? (
            <ShownOnce title={secret.kind === "token" ? `New token for @${agent.handle}.` : "Webhook signing secret."} secret={secret.value} onDone={() => setSecret(undefined)}>
              {secret.kind === "token" ? <RunIt agent={agent} token={secret.value} origin={origin} /> : null}
            </ShownOnce>
          ) : null}
          {agent.runner !== "hosted" && !secret ? (
            <div className="agent-section">
              <h4 className="sub-heading">Run it</h4>
              <RunIt agent={agent} origin={origin} />
            </div>
          ) : null}
          {agent.runner === "hosted" && agent.is_owner ? <KeyForm slug={slug} agent={agent} onSaved={changed} /> : null}
          {agent.runner === "hosted" && !agent.is_owner ? (
            <p className="small muted">Only {agent.owner?.login ?? "its owner"} sets this agent's model and key.</p>
          ) : null}
          {agent.can_edit ? <SettingsForm key={agent.handle} slug={slug} agent={agent} onSaved={changed} onSecret={(value) => setSecret({ kind: "webhook", value })} /> : null}
          {agent.runner !== "hosted" && agent.can_edit ? <Tokens slug={slug} agent={agent} onChanged={changed} onToken={(value) => setSecret({ kind: "token", value })} /> : null}
          <div className="agent-section">
            <h4 className="sub-heading">Use</h4>
            <Usage agent={agent} />
          </div>
          {agent.highlights ? (
            <div className="agent-section">
              <h4 className="sub-heading">Highlights it proposed</h4>
              {/* totals only: no per-member numbers */}
              <p className="small">{highlightTotalsLine(agent.highlights)}</p>
            </div>
          ) : null}
          <div className="agent-section">
            <h4 className="sub-heading">Recent mentions</h4>
            <Async state={recent} rows={2}>
              {(page) => <MentionList items={page.items} />}
            </Async>
          </div>
          {agent.can_edit ? (
            <div className="agent-section agent-danger">
              {!agent.disabled_at || agent.can_enable ? (
                <Button
                  variant={agent.disabled_at ? "secondary" : "danger-ghost"}
                  size="sm"
                  disabled={toggle.busy}
                  onClick={async () => {
                    if (!agent.disabled_at && !(await confirm({ title: `Disable @${agent.handle}?`, body: "Its tokens stop working at once and its open mentions expire. Its comments stay.", confirmLabel: "Disable" }))) return;
                    if (await toggle.run(() => (agent.disabled_at ? api.patchAgent(slug, agent.handle, { disabled: false }) : api.disableAgent(slug, agent.handle)))) {
                      toast(agent.disabled_at ? `@${agent.handle} is enabled again` : `Disabled @${agent.handle}`);
                      changed();
                    }
                  }}
                >
                  {agent.disabled_at ? "Enable again" : "Disable now"}
                </Button>
              ) : null}
              <span className="small muted">{agent.disabled_at ? disabledNote(agent) : "Stops it at once; its comments stay."}</span>
              <Feedback error={toggle.error} />
            </div>
          ) : null}
        </div>
      )}
    </Async>
  );
}

function disabledNote(agent: ProjectAgent): string {
  const by = agent.disabled_by ? ` by ${agent.disabled_by.login}` : "";
  const admins = agent.can_enable ? "" : " Only a project admin can enable it again.";
  return `Disabled ${timeAgo(agent.disabled_at!)}${by}.${admins}`;
}

function AgentCard({ slug, agent, open, onToggle, onChanged, origin }: { slug: string; agent: ProjectAgent; open: boolean; onToggle: () => void; onChanged: () => void; origin: string }) {
  const id = useId();
  return (
    <li className={`agent-card${agent.disabled_at ? " agent-card-disabled" : ""}`}>
      <div className="agent-card-head">
        <Avatar name={agent.display_name || agent.handle} url={agent.avatar_url} agent />
        <div className="agent-card-name">
          <span>
            <strong>{agent.display_name}</strong> <span className="muted">@{agent.handle}</span>
            <span className="badge badge-outline badge-agent">{runnerLabel(agent.runner)}</span>
          </span>
          <span className="small muted">
            {agent.model_label ? `${agent.model_label} · ` : ""}run by {agent.owner?.login ?? "a former member"}
            {agent.is_owner ? " (you)" : ""}
          </span>
        </div>
        <StatusDot agent={agent} />
        <button type="button" className="btn btn-ghost btn-small" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          {open ? "Close" : agent.can_edit ? "Manage" : "Details"}
          <span className="sr-only"> {agent.display_name}</span>
        </button>
      </div>
      {agent.description ? <p className="agent-card-description">{agent.description}</p> : null}
      <p className="agent-card-stats small muted">
        Today: {plural(agent.usage_today.replies, "reply", "replies")}
        {agent.runner === "hosted" ? ` · ${compactCount(agent.usage_today.input_tokens + agent.usage_today.output_tokens)} of ${compactCount(agent.settings.daily_tokens)} tokens` : ""}
        {" · "}
        {plural(agent.open_mentions, "open mention")}
      </p>
      {open ? (
        <div id={id}>
          <AgentDetail slug={slug} handle={agent.handle} onChanged={onChanged} origin={origin} />
        </div>
      ) : null}
    </li>
  );
}

// --- making one -------------------------------------------------------------------------------

function CreateAgent({ slug, onCreated }: { slug: string; onCreated: (agent: ProjectAgent, token: string | null) => void }) {
  const [handle, setHandle] = useState("");
  const [name, setName] = useState("");
  const [runner, setRunner] = useState<AgentRunner>("bridge");
  const [label, setLabel] = useState("");
  const [description, setDescription] = useState("");
  const make = useAction();
  const cleaned = handle.trim().replace(/^@/, "").toLowerCase();
  const problem = handleProblem(cleaned);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let made: { agent: ProjectAgent; token: string | null } | undefined;
    const ok = await make.run(async () => {
      made = await api.createAgent(slug, { handle: cleaned, runner, display_name: name.trim() || undefined, model_label: label.trim(), description: description.trim() });
    });
    if (ok && made) {
      setHandle("");
      setName("");
      setLabel("");
      setDescription("");
      onCreated(made.agent, made.token);
    }
  };
  return (
    <form className="panel form-panel" onSubmit={submit} aria-labelledby="new-agent-heading">
      <h2 id="new-agent-heading" className="panel-title">
        Add an agent
      </h2>
      <div className="runner-picker" role="radiogroup" aria-label="Where it runs">
        {RUNNERS.map((r) => (
          <label key={r.id} className={`runner-option${runner === r.id ? " active" : ""}`}>
            <input type="radio" name="runner" value={r.id} checked={runner === r.id} onChange={() => setRunner(r.id)} />
            <span className="runner-option-label">{r.label}</span>
            <span className="small muted">{r.help}</span>
          </label>
        ))}
      </div>
      <fieldset className="form-grid" disabled={make.busy}>
        <label className="form-row">
          <span className="form-label">Handle</span>
          <span className="input-prefix">
            <span className="input-prefix-text">@</span>
            <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="codex-dan" maxLength={31} required autoComplete="off" spellCheck={false} aria-invalid={problem ? true : undefined} />
          </span>
          {problem ? <span className="field-error">{problem}</span> : <span className="field-help">How people mention it. Not the GitHub login of anyone in the project.</span>}
        </label>
        <label className="form-row">
          <span className="form-label">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Codex (Dan's)" maxLength={60} />
        </label>
        {runner !== "hosted" ? (
          <label className="form-row">
            <span className="form-label">Model label</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Codex · gpt-5" maxLength={100} />
          </label>
        ) : null}
        <label className={`form-row${runner === "hosted" ? " form-row-wide" : ""}`}>
          <span className="form-label">Description</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Explains rollbacks and refused ops" maxLength={500} />
        </label>
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={make.busy || !cleaned || Boolean(problem)}>
          {make.busy ? "Adding…" : "Add agent"}
        </button>
        <span className="small muted">You own it and are responsible for what it posts.</span>
        <Feedback error={make.error} />
      </div>
    </form>
  );
}

function AutoTriage({ project, agents, onSaved }: { project: ProjectDetail; agents: ProjectAgent[]; onSaved: () => void }) {
  const current = project.settings.agents?.on_run_ready ?? "";
  const [handle, setHandle] = useState(current);
  useEffect(() => setHandle(current), [current]);
  const save = useAction();
  const usable = agents.filter((a) => !a.disabled_at);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await save.run(() => api.patchProject(project.slug, { settings: { agents: { on_run_ready: handle || null } } }), handle ? `@${handle} checks each new run.` : "Auto-triage is off.")) onSaved();
  };
  return (
    <form className="panel form-panel" onSubmit={submit} aria-labelledby="auto-triage-heading">
      <h2 id="auto-triage-heading" className="panel-title">
        Auto-triage
      </h2>
      <p className="small muted">When a run is ready, cosmos posts “New run ready. @agent please check it.” on the run, so the agent writes its digest there.</p>
      <div className="inline-form">
        <label className="sr-only" htmlFor="auto-triage-agent">
          Agent
        </label>
        <select id="auto-triage-agent" value={handle} onChange={(e) => setHandle(e.target.value)} disabled={save.busy}>
          <option value="">off</option>
          {usable.map((a) => (
            <option key={a.handle} value={a.handle}>
              @{a.handle}
            </option>
          ))}
        </select>
        <button type="submit" className="btn btn-small btn-primary" disabled={save.busy || handle === current}>
          Save
        </button>
      </div>
      <Feedback error={save.error} done={save.done} />
    </form>
  );
}

// --- the tab ----------------------------------------------------------------------------------

/** `/p/:project/settings/agents`: the project's agents, making one, its token and command, its key and
 * limits, and the mentions it answered. */
export function AgentsTab({ project, canCreate, admin, onProjectSaved }: { project: ProjectDetail; canCreate: boolean; admin: boolean; onProjectSaved: () => void }) {
  const agents = useAsync(() => api.agents(project.slug), [project.slug]);
  const history = useAsync(() => api.mentions(project.slug, { limit: 10 }), [project.slug]);
  const [open, setOpen] = useState<string | null>(null);
  const [made, setMade] = useState<{ agent: ProjectAgent; token: string | null }>();
  const madeRef = useRef<HTMLElement>(null);
  const origin = window.location.origin;
  // The form is at the bottom of the tab and the new agent's token at the top: bring it into view.
  useEffect(() => {
    if (made) madeRef.current?.scrollIntoView({ block: "start" });
  }, [made]);
  return (
    <>
      <div className="notice agent-policy" role="note">
        <strong>Bring your own agent and your own credentials.</strong> cosmos never stores or proxies a Claude or ChatGPT plan login. An agent on your machine runs the
        official CLI with your own login, for your own use: whether its vendor allows it to answer for a whole team is your responsibility. For agents the whole team uses,
        prefer a hosted agent with an API key. Agents only read this project and only write comments.
      </div>
      {made ? (
        <section ref={madeRef} className="panel agent-made" aria-labelledby="made-heading">
          <h2 id="made-heading" className="panel-title">
            @{made.agent.handle} is ready
          </h2>
          {made.token ? (
            <ShownOnce title="Its agent token." secret={made.token} onDone={() => setMade(undefined)}>
              <RunIt agent={made.agent} token={made.token} origin={origin} />
            </ShownOnce>
          ) : (
            <>
              <p className="small">Set its model and API key below; it answers once it has one.</p>
              <button type="button" className="btn btn-small" onClick={() => setMade(undefined)}>
                Done
              </button>
            </>
          )}
        </section>
      ) : null}
      <section className="panel" aria-labelledby="agents-heading">
        <Async state={agents} rows={3}>
          {({ items }) => (
            <>
              <h2 id="agents-heading" className="panel-title">
                Agents <span className="muted small">{items.length}</span>
              </h2>
              {items.length ? (
                <ul className="agent-list">
                  {items.map((a) => (
                    <AgentCard
                      key={a.handle}
                      slug={project.slug}
                      agent={a}
                      origin={origin}
                      open={open === a.handle}
                      onToggle={() => setOpen(open === a.handle ? null : a.handle)}
                      onChanged={() => {
                        agents.reload();
                        history.reload();
                      }}
                    />
                  ))}
                </ul>
              ) : (
                <Empty title="No agents yet.">
                  <p>Add one, then mention it in any comment: “@codex-dan why was this rollback refused?”</p>
                </Empty>
              )}
            </>
          )}
        </Async>
      </section>
      {canCreate ? (
        <CreateAgent
          slug={project.slug}
          onCreated={(agent, token) => {
            setMade({ agent, token });
            if (agent.runner === "hosted") setOpen(agent.handle);
            agents.reload();
          }}
        />
      ) : (
        <ReadOnly>Uploaders and admins of this project add agents.</ReadOnly>
      )}
      {admin && agents.data ? <AutoTriage project={project} agents={agents.data.items} onSaved={onProjectSaved} /> : null}
      <section className="panel" aria-labelledby="mentions-heading">
        <h2 id="mentions-heading" className="panel-title">
          Recent mentions
        </h2>
        <Async state={history} rows={3}>
          {(page) => <MentionList items={page.items} />}
        </Async>
      </section>
    </>
  );
}
