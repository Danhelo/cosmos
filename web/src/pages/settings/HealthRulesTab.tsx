import { useState, type FormEvent } from "react";
import { api, type FlagSeverity, type HealthRules, type HealthRulesInput, type ProjectDetail, type RegressionRule } from "../../api";
import { ReadOnly, useAction } from "../../components/Forms";
import { HealthIcon } from "../../components/Health";
import { Async } from "../../components/States";
import { Badge, Button, Callout, Checkbox, Field, Input, Select, useToast } from "../../components/ui";
import { useAsync } from "../../hooks";
import { plural } from "../../lib/format";
import { flagInfo, LEVEL_LABEL, namesAMetric, ruleText } from "../../lib/health";
import { SaveBar } from "./SaveBar";

const SEVERITIES: FlagSeverity[] = ["dirty", "notice", "ignore"];
const METRICS = ["dirty_rate", "samples", "score.*", "metric.*", "interventions.applied", "interventions.rejected", "interventions.off_seat"];
const NEW_RULE: RegressionRule = { metric: "score.*", direction: "down", threshold: 0.1, relative: true, level: "notice" };

function SeverityTag({ severity }: { severity: FlagSeverity }) {
  if (severity === "ignore") return <Badge variant="outline">ignore</Badge>;
  return (
    <span className={`badge health-badge health-${severity}`}>
      <HealthIcon level={severity} />
      {LEVEL_LABEL[severity]}
    </span>
  );
}

/** The flags in the order people think of them: the default dirty ones, then the notices, then adapter flags. */
function flagOrder(rules: HealthRules): string[] {
  const rank = (name: string) => (name.startsWith("adapter:") ? 2 : rules.defaults.flags[name] === "dirty" ? 0 : 1);
  return Object.keys(rules.flags).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** What a PUT takes: only the severities that differ from the defaults, and the rules unless they are the defaults. */
export function rulesBody(rules: HealthRules, flags: Record<string, FlagSeverity>, regressions: RegressionRule[], custom: boolean): HealthRulesInput {
  const changed = Object.fromEntries(Object.entries(flags).filter(([name, severity]) => severity !== (rules.defaults.flags[name] ?? "notice")));
  return { flags: changed, regressions: custom ? regressions : null };
}

function metricProblem(metric: string): string | null {
  if (!metric.trim()) return "Name a metric (or a glob such as score.*).";
  if (!namesAMetric(metric)) return `“${metric}” is no comparison metric: use samples, dirty_rate, score.<scorer>, metric.<name>, interventions.applied, .rejected or .off_seat, or a glob such as score.*.`;
  return null;
}

function ruleProblem(rule: RegressionRule): string | null {
  const metric = metricProblem(rule.metric);
  if (metric) return metric;
  if (!Number.isFinite(rule.threshold) || rule.threshold < 0) return "The threshold is a number of 0 or more.";
  return null;
}

function RuleEditor({ rule, index, admin, onChange, onRemove }: { rule: RegressionRule; index: number; admin: boolean; onChange: (rule: RegressionRule) => void; onRemove: () => void }) {
  const set = (patch: Partial<RegressionRule>) => onChange({ ...rule, ...patch });
  const problem = ruleProblem(rule);
  const shown = rule.relative ? +(rule.threshold * 100).toFixed(6) : rule.threshold;
  const id = `rule-${index}`;
  return (
    <li className={`panel rule-edit rule-${rule.level}`}>
      <div className="rule-head">
        <p className="rule-sentence">
          <HealthIcon level={rule.level === "fail" ? "dirty" : "notice"} />
          <span>
            <strong>{rule.level}</strong> when {ruleText(rule)}
          </span>
        </p>
        {admin ? <Button variant="danger-ghost" size="sm" icon="trash" iconOnly title="Remove this rule" className="rule-remove" onClick={onRemove} aria-label={`Remove the rule: ${ruleText(rule)}`} /> : null}
      </div>
      <div className="rule-fields">
        <Field label="Metric" className="rule-field-metric" error={metricProblem(rule.metric) ?? undefined}>
          {(fieldId, describedBy) => (
            <Input id={fieldId} value={rule.metric} onChange={(e) => set({ metric: e.target.value })} list="health-metrics" maxLength={200} spellCheck={false} aria-invalid={Boolean(metricProblem(rule.metric)) || undefined} aria-describedby={describedBy} />
          )}
        </Field>
        <Field label="Moves">
          {(fieldId) => (
            <Select id={fieldId} value={rule.direction} onChange={(e) => set({ direction: e.target.value as RegressionRule["direction"] })}>
              <option value="up">up</option>
              <option value="down">down</option>
            </Select>
          )}
        </Field>
        <Field label="By more than">
          {(fieldId) => (
            <span className="input-suffix">
              <Input
                id={fieldId}
                type="number"
                min={0}
                step="any"
                inputMode="decimal"
                value={Number.isFinite(shown) ? shown : ""}
                onChange={(e) => {
                  const value = e.target.value === "" ? NaN : Number(e.target.value);
                  set({ threshold: rule.relative ? value / 100 : value });
                }}
                aria-describedby={`${id}-unit`}
              />
              <span id={`${id}-unit`} className="muted small">
                {rule.relative ? "%" : ""}
              </span>
            </span>
          )}
        </Field>
        <Field label="Level">
          {(fieldId) => (
            <Select id={fieldId} value={rule.level} onChange={(e) => set({ level: e.target.value as RegressionRule["level"] })}>
              <option value="notice">warning</option>
              <option value="fail">fail</option>
            </Select>
          )}
        </Field>
        <Field label="Scenario">{(fieldId) => <Input id={fieldId} value={rule.scenario ?? ""} onChange={(e) => set({ scenario: e.target.value || null })} placeholder="any" maxLength={200} spellCheck={false} />}</Field>
        <Field label="Condition">{(fieldId) => <Input id={fieldId} value={rule.condition ?? ""} onChange={(e) => set({ condition: e.target.value || null })} placeholder="any" maxLength={200} spellCheck={false} />}</Field>
        <Checkbox className="rule-field-check" label="threshold relative to the base" checked={Boolean(rule.relative)} onChange={(e) => set({ relative: e.target.checked })} />
      </div>
      {problem && !metricProblem(rule.metric) ? <p className="error-text small">{problem}</p> : null}
    </li>
  );
}

function RulesForm({ project, rules, admin, onSaved, onDiscard }: { project: ProjectDetail; rules: HealthRules; admin: boolean; onSaved: (rules: HealthRules) => void; onDiscard: () => void }) {
  const [flags, setFlags] = useState(rules.flags);
  const [regressions, setRegressions] = useState(rules.regressions);
  const [custom, setCustom] = useState(rules.custom_regressions);
  const save = useAction();
  const body = rulesBody(rules, flags, regressions, custom);
  const saved = rulesBody(rules, rules.flags, rules.regressions, rules.custom_regressions);
  const changed = JSON.stringify(body) !== JSON.stringify(saved);
  const invalid = custom && regressions.some((r) => ruleProblem(r));
  const editRules = (next: RegressionRule[]) => {
    setRegressions(next);
    setCustom(true);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let result: HealthRules | undefined;
    const ok = await save.run(async () => {
      result = await api.putHealthRules(project.slug, body);
    });
    if (ok && result) onSaved(result);
  };
  return (
    <form onSubmit={submit} className="health-rules">
      <section className="panel form-panel" aria-labelledby="flags-heading">
        <h2 id="flags-heading" className="form-section-title">
          Health flags
        </h2>
        <p className="muted small form-intro">
          How much each flag counts. A <strong>problem</strong> flag means something went wrong: its sample, and so its run, shows as a problem until
          someone checks it; a <strong>warning</strong> is worth a look but the result stands; an <strong>ignored</strong> flag does not count. Flags are about
          the run itself, never about the score. Saving new severities recomputes the health of the project's runs.
        </p>
        {!admin ? <ReadOnly>Only project admins change the health rules.</ReadOnly> : null}
        <div className="table-wrap">
          <table className="table rules-table">
            <thead>
              <tr>
                <th scope="col">Flag</th>
                <th scope="col" className="hide-sm">
                  Default
                </th>
                <th scope="col">Severity</th>
              </tr>
            </thead>
            <tbody>
              {flagOrder(rules).map((name) => {
                const info = flagInfo(name);
                const fallback = rules.defaults.flags[name] ?? "notice";
                const severity = flags[name] ?? fallback;
                return (
                  <tr key={name} className={severity !== fallback ? "row-changed" : undefined}>
                    <th scope="row">
                      <span className="flag-label">{info.label}</span> <code className="small muted">{name}</code>
                      <div className="small muted">{info.hint}</div>
                    </th>
                    <td className="hide-sm">
                      <SeverityTag severity={fallback} />
                    </td>
                    <td className="nowrap">
                      {admin ? (
                        <Select size="sm" aria-label={`Severity of ${info.label}`} value={severity} onChange={(e) => setFlags({ ...flags, [name]: e.target.value as FlagSeverity })} className={`severity-select severity-${severity}`}>
                          {SEVERITIES.map((s) => (
                            <option key={s} value={s}>
                              {s === "ignore" ? "ignore" : LEVEL_LABEL[s]}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <SeverityTag severity={severity} />
                      )}
                      {severity !== fallback ? (
                        <Badge tone="info" size="sm" className="badge-changed">
                          changed
                        </Badge>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel form-panel" aria-labelledby="regressions-rules-heading">
        <h2 id="regressions-rules-heading" className="form-section-title">
          Regression rules <span className="muted small">{custom ? "the project's own" : "the defaults"}</span>
        </h2>
        <p className="muted small form-intro">
          Comparing a run with its baseline checks every metric of every scenario × condition cell against these rules. A rule fires when the metric moves in its
          direction by more than its threshold; with fewer than 3 samples on either side a <strong>fail</strong> only raises a warning. Metrics: <code>dirty_rate</code> (the problem rate),{" "}
          <code>samples</code>, <code>score.&lt;scorer&gt;</code>, <code>metric.&lt;name&gt;</code>, <code>interventions.applied</code>, <code>.rejected</code>,{" "}
          <code>.off_seat</code>; <code>*</code> matches any part.
        </p>
        <datalist id="health-metrics">
          {METRICS.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <fieldset disabled={!admin || save.busy} className="rules-fieldset">
          {regressions.length ? (
            <ol className="rule-list">
              {regressions.map((rule, i) => (
                <RuleEditor key={i} index={i} rule={rule} admin={admin} onChange={(next) => editRules(regressions.map((r, j) => (j === i ? next : r)))} onRemove={() => editRules(regressions.filter((_, j) => j !== i))} />
              ))}
            </ol>
          ) : (
            <Callout tone="notice">No regression rules: a comparison always passes.</Callout>
          )}
          {admin ? (
            <div className="rule-actions">
              <Button size="sm" icon="plus" onClick={() => editRules([...regressions, { ...NEW_RULE }])} disabled={regressions.length >= 50}>
                Add a rule
              </Button>
              {custom ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setRegressions(rules.defaults.regressions);
                    setCustom(false);
                  }}
                >
                  Use the defaults
                </Button>
              ) : null}
            </div>
          ) : null}
        </fieldset>
      </section>
      {admin ? <SaveBar dirty={changed} busy={save.busy} blocked={invalid} label="Save rules" onDiscard={onDiscard} error={save.error} /> : null}
    </form>
  );
}

/** Settings › Health rules: flag severities and regression rules (project admins change them). */
export function HealthRulesTab({ project, admin }: { project: ProjectDetail; admin: boolean }) {
  const toast = useToast();
  const rules = useAsync(() => api.healthRules(project.slug), [project.slug]);
  const [saved, setSaved] = useState<HealthRules>();
  // a new key mounts the form again: after a save (with the saved rules) or to discard the changes
  const [version, setVersion] = useState(0);
  const current = saved ?? rules.data;
  return (
    <Async state={rules} rows={6}>
      {() =>
        current ? (
          <RulesForm
            key={version}
            project={project}
            rules={current}
            admin={admin}
            onDiscard={() => setVersion((v) => v + 1)}
            onSaved={(next) => {
              setSaved(next);
              setVersion((v) => v + 1);
              toast(next.recomputing ? `Saved. Recomputing the health of ${plural(next.recomputing, "run")}; the runs list shows the new levels in a moment.` : "Saved. No runs to recompute.");
            }}
          />
        ) : null
      }
    </Async>
  );
}
