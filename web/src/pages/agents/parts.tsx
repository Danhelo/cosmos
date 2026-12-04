// The parts of the Agents pages moved from the old settings tab as they were (docs/specs/15 §5.3): running an
// agent, a secret shown once, its key, settings and tokens, its use, mention rows, adding one, auto-triage.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  api,
  type AgentProvider,
  type AgentRunner,
  type AgentSettings,
  type WhoCanMention,
  type AgentTemplate,
  type MentionRow,
  type ProjectAgent,
  type ProjectDetail,
} from "../../api";
import { CopyButton } from "../../components/CopyButton";
import { Feedback, useAction } from "../../components/Forms";
import { Badge, Button, Checkbox, Dialog, Field, FilterChip, Select, useConfirm, useToast } from "../../components/ui";
import {
  compactCount,
  handleProblem,
  inboxCurl,
  INSTALL_CLI,
  LIMITS,
  localPath,
  mcpConfig,
  PRESETS,
  PROVIDERS,
  runCommand,
  RUNNERS,
  splitLogins,
  TEMPLATES,
  tokenLine,
  WHO_CAN_MENTION,
  type Preset,
} from "../../lib/agents";
import { formatDate, timeAgo } from "../../lib/format";
import { toPlainText } from "../../lib/markdown";
import { anchorLabel } from "../../lib/threads";
import { traceLabel } from "../../lib/trace";
import { mentionForm, mentionTone } from "./lines";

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

// --- running it -----------------------------------------------------------------------------

/** How to start the agent: the bridge command per CLI, or the MCP config and inbox URL of an external one. */
export function RunIt({ agent, token, origin }: { agent: ProjectAgent; token?: string; origin: string }) {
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
        {chosen.note} It wakes once per mention in an empty folder, reaches cosmos with this agent&apos;s token (this project only), and posts its answer here. Without the cosmos CLI, install
        it with <code>{INSTALL_CLI}</code>.
      </p>
    </div>
  );
}

/** A secret shown once: the agent token or webhook secret, with what to do with it. */
export function ShownOnce({ title, secret, children, onDone }: { title: string; secret: string; children?: ReactNode; onDone: () => void }) {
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

export function KeyForm({ slug, agent, onSaved }: { slug: string; agent: ProjectAgent; onSaved: () => void }) {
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

export function SettingsForm({ slug, agent, onSaved, onSecret }: { slug: string; agent: ProjectAgent; onSaved: () => void; onSecret: (secret: string) => void }) {
  const [name, setName] = useState(agent.display_name);
  const [description, setDescription] = useState(agent.description);
  const [label, setLabel] = useState(agent.model_label);
  const [template, setTemplate] = useState<AgentTemplate | "">(agent.settings.template ?? "");
  const [instructions, setInstructions] = useState(agent.settings.instructions ?? "");
  const [webhook, setWebhook] = useState(agent.settings.webhook_url ?? "");
  const [who, setWho] = useState<WhoCanMention>(agent.settings.who_can_mention ?? "project");
  const [logins, setLogins] = useState((agent.settings.mention_logins ?? []).join(", "));
  const [triage, setTriage] = useState(agent.settings.auto_triage ?? true);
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
    settings.who_can_mention = who;
    settings.mention_logins = splitLogins(logins);
    settings.auto_triage = triage;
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
        <label className="form-row form-row-wide">
          <span className="form-label">Who can wake it</span>
          <select value={who} onChange={(e) => setWho(e.target.value as WhoCanMention)}>
            {WHO_CAN_MENTION.map((w, i) => (
              // only its owner lets more people wake it: anyone else may narrow it
              <option key={w.id} value={w.id} disabled={!agent.is_owner && i > WHO_CAN_MENTION.findIndex((x) => x.id === agent.settings.who_can_mention)}>
                {w.label(agent.owner?.login ?? "its owner", agent.is_owner)}
              </option>
            ))}
          </select>
          <span className="field-help">
            Anyone can still write @{agent.handle}; a mention from someone else stays in the thread with a note and does not wake it.
            {agent.is_owner ? "" : ` Only ${agent.owner?.login ?? "its owner"} can let more people wake it; you can narrow it.`}
          </span>
        </label>
        {who === "listed" ? (
          <label className="form-row form-row-wide">
            <span className="form-label">GitHub logins that can wake it, besides {agent.is_owner ? "you" : (agent.owner?.login ?? "its owner")}</span>
            <input value={logins} onChange={(e) => setLogins(e.target.value)} placeholder="wlanderson0, octocat" maxLength={2000} />
          </label>
        ) : null}
        <div className="form-row form-row-wide">
          <Checkbox
            label="Auto-triage may wake it when a run is ready"
            checked={triage}
            onChange={(e) => setTriage(e.target.checked)}
            // only its owner lets auto-triage wake it: anyone else may switch it off
            disabled={!agent.is_owner && !(agent.settings.auto_triage ?? true)}
          />
          <span className="field-help">
            {agent.runner === "bridge" ? "It then reads transcripts that anyone who can upload wrote, with nobody asking. " : ""}
            It also needs “Anyone in the project” above.
          </span>
        </div>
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

export function Tokens({ slug, agent, onChanged, onToken }: { slug: string; agent: ProjectAgent; onChanged: () => void; onToken: (token: string) => void }) {
  const confirm = useConfirm();
  const toast = useToast();
  const make = useAction();
  const revoke = useAction();
  const tokens = (agent.tokens ?? []).filter((t) => !t.revoked_at);
  return (
    <div className="agent-section">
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

/** Use, newest day first: answers, and tokens whenever a day has them. */
export function Usage({ agent }: { agent: ProjectAgent }) {
  const days = [...(agent.usage ?? [])].reverse();
  if (!days.length) return <p className="small muted">No answers yet.</p>;
  const tokens = days.some((d) => d.input_tokens + d.output_tokens > 0);
  return (
    <div className="table-wrap">
      <table className="table usage-table">
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col" className="num">
              Answers
            </th>
            {tokens ? (
              <th scope="col" className="num">
                Tokens in / out
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <td className="num">{d.day}</td>
              <td className="num">{d.replies}</td>
              {tokens ? (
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

/** Where a mention was, without the server's label: "run k7q2m4xa", "sample 101", "branch-2", "#3–6". */
function rowAnchor(thread: MentionRow["thread"]): string {
  const { target_type, target_id } = thread;
  if (target_id === null) return "Private question";
  if (target_type === "run" || target_type === "sample" || target_type === "study") return `${target_type} ${target_id}`;
  return anchorLabel({ target_type, target_id });
}

function When({ at }: { at: string }) {
  return (
    <time dateTime={at} title={formatDate(at)}>
      {timeAgo(at)}
    </time>
  );
}

/** One mention: its status, the comment as plain text linking to its thread, who asked whom where and when.
 * Someone else's private question and a thread on a study the viewer reviews blind show no text and no link.
 * `detailed` (an agent's own page) adds the attempt, the chain depth, and for an answer its trace and tokens. */
function MentionItem({ row, detailed }: { row: MentionRow; detailed: boolean }) {
  const form = mentionForm(row);
  const author = row.comment.author;
  const badge = (
    <Badge tone={mentionTone(row.status)} size="sm" className="mention-badge">
      {row.status}
    </Badge>
  );
  if (form !== "full") {
    return (
      <li>
        {badge}
        <span className="mention-history-main">
          <span className="small muted">
            {form === "private" ? "Private question" : "On a study you are reviewing blind"} → @{row.agent} · <When at={row.created_at} />
          </span>
        </span>
      </li>
    );
  }
  const text = row.comment.deleted || row.comment.body === null ? null : toPlainText(row.comment.body).slice(0, 300);
  const body = text === null ? <em className="muted">a deleted comment</em> : text;
  const anchor = rowAnchor(row.thread);
  const who = author ? (author.kind === "agent" ? `@${author.handle}` : author.login) : "";
  const tokens = (row.input_tokens ?? 0) + (row.output_tokens ?? 0);
  const facts = detailed
    ? [
        row.attempts > 1 ? `attempt ${row.attempts}` : null,
        row.depth > 0 ? `chain ${row.depth}` : null,
        row.status === "answered" && row.steps ? traceLabel({ steps: row.steps, reads: row.reads, working: false }) : null,
        row.status === "answered" && tokens > 0 ? `${compactCount(tokens)} tokens` : null,
      ].filter(Boolean)
    : [];
  return (
    <li>
      {badge}
      <span className="mention-history-main">
        {row.thread.url ? (
          <Link to={localPath(row.thread.url)} className="mention-history-body">
            {body}
          </Link>
        ) : (
          <span className="mention-history-body">{body}</span>
        )}
        <span className="small muted">
          {detailed ? anchor : `${who} → @${row.agent} · ${row.thread.target_type}`} · <When at={row.created_at} />
          {row.note && row.status !== "answered" ? ` · ${row.note}` : ""}
          {facts.length ? <span className="num">{` · ${facts.join(" · ")}`}</span> : null}
        </span>
      </span>
    </li>
  );
}

export function MentionList({ items, detailed = false, empty }: { items: MentionRow[]; detailed?: boolean; empty: string }) {
  if (!items.length) return <p className="small muted">{empty}</p>;
  return (
    <ul className="mention-history">
      {items.map((m) => (
        <MentionItem key={m.id} row={m} detailed={detailed} />
      ))}
    </ul>
  );
}

/** Auto-triage (§2.12 item 3): the agent new runs go to first, and for admins "Change" with today's select. */
export function AutoTriage({ project, agents, admin, onSaved }: { project: ProjectDetail; agents: ProjectAgent[]; admin: boolean; onSaved: () => void }) {
  const current = project.settings.agents?.on_run_ready ?? "";
  const [open, setOpen] = useState(false);
  const [handle, setHandle] = useState(current);
  useEffect(() => setHandle(current), [current, open]);
  const save = useAction();
  const toast = useToast();
  const usable = agents.filter((a) => !a.disabled_at);
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (await save.run(() => api.patchProject(project.slug, { settings: { agents: { on_run_ready: handle || null } } }))) {
      setOpen(false);
      toast("Saved");
      onSaved();
    }
  };
  return (
    <div className="auto-triage">
      <span className="auto-triage-text">
        {current ? (
          <>
            New runs go to <span className="mention-chip mention-agent">@{current}</span> first
          </>
        ) : (
          "Auto-triage is off"
        )}
      </span>
      {admin ? (
        <Button variant="ghost" size="sm" className="auto-triage-change" onClick={() => setOpen(true)}>
          Change
        </Button>
      ) : null}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Auto-triage"
        size={480}
        hint={<Feedback error={save.error} />}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={save.busy} disabled={handle === current} onClick={() => void submit()}>
              Save
            </Button>
          </>
        }
      >
        <form onSubmit={submit} className="auto-triage-form">
          <p className="small muted">When a run is ready, cosmos posts “New run ready. @agent please check it.” on the run, so the agent writes its digest there.</p>
          <Field label="Agent">
            {(id) => (
              <Select id={id} value={handle} onChange={(e) => setHandle(e.target.value)} disabled={save.busy}>
                <option value="">off</option>
                {usable.map((a) => (
                  <option key={a.handle} value={a.handle}>
                    @{a.handle}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </form>
      </Dialog>
    </div>
  );
}

// --- making one -------------------------------------------------------------------------------

export function CreateAgent({ slug, runner, onRunner, onCreated }: { slug: string; runner: AgentRunner; onRunner: (runner: AgentRunner) => void; onCreated: (agent: ProjectAgent, token: string | null) => void }) {
  const [handle, setHandle] = useState("");
  const [name, setName] = useState("");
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
      <h2 id="new-agent-heading" className="sr-only">
        Add an agent
      </h2>
      <div className="runner-picker" role="radiogroup" aria-label="Where it runs">
        {RUNNERS.map((r) => (
          <label key={r.id} className={`runner-option${runner === r.id ? " active" : ""}`}>
            <input type="radio" name="runner" value={r.id} checked={runner === r.id} onChange={() => onRunner(r.id)} />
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
