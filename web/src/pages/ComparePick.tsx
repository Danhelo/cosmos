import { Fragment, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, type BranchSummary, type RunSummary, type SampleSummary } from "../api";
import { branchStatusLabel } from "../components/Badges";
import { Button, DisclosureIcon, Field, Input, Select } from "../components/ui";
import { useAsync } from "../hooks";
import { parseRef, refString, type CompareRef } from "../lib/compare";
import { compareHref } from "../lib/links";
import { readRecent, type RecentSample } from "../lib/recent";
import { defaultBranch } from "../lib/tree";

/** One side being picked: a run, one of its samples (a cell and an epoch) and, with several, a branch. */
interface SidePick {
  run: string | null;
  sample: number | null;
  /** Null: the branch the sample opens on. */
  branch: string | null;
}

const EMPTY: SidePick = { run: null, sample: null, branch: null };
const RUNS = 30;

const cellOf = (s: Pick<SampleSummary, "scenario" | "condition">) => `${s.scenario} / ${s.condition}`;
const runName = (r: Pick<RunSummary, "slug" | "name" | "pr">) => `${r.name ? `${r.name} · ` : ""}${r.slug}${r.pr ? ` · #${r.pr}` : ""}`;

/** The run's cells, scenario by scenario, the baseline condition first (as the run grid reads them). */
function cells(samples: SampleSummary[]): string[] {
  const seen = new Map<string, SampleSummary>();
  for (const s of samples) if (!seen.has(cellOf(s))) seen.set(cellOf(s), s);
  const baselineFirst = (s: SampleSummary) => (/baseline/i.test(s.condition) ? 0 : 1);
  return [...seen.values()]
    .sort((a, b) => a.scenario.localeCompare(b.scenario) || baselineFirst(a) - baselineFirst(b) || a.condition.localeCompare(b.condition))
    .map(cellOf);
}

/** The branch option a side starts on: the one the sample opens on, named as researchers know it. */
function openingBranch(branches: Pick<BranchSummary, "key" | "index" | "status">[]): string {
  const key = defaultBranch(branches);
  const adopted = branches.some((b) => b.key === key && b.status === "completed");
  return `${adopted ? "Adopted" : "Newest"} branch (${key ?? "default"})`;
}

const byEpoch = (a: SampleSummary, b: SampleSummary) => a.epoch - b.epoch || a.sample_id.localeCompare(b.sample_id);

/** A side's run › cell › epoch › branch selects. */
function SidePicker({ label, pick, onChange, runs }: { label: "A" | "B"; pick: SidePick; onChange: (pick: SidePick) => void; runs: RunSummary[] }) {
  const run = useAsync(() => (pick.run ? api.run(pick.run) : Promise.resolve(null)), [pick.run]);
  const samples = useMemo(() => run.data?.samples ?? [], [run.data]);
  const picked = samples.find((s) => s.id === pick.sample);
  const cell = picked ? cellOf(picked) : "";
  const inCell = useMemo(() => samples.filter((s) => cellOf(s) === cell).sort(byEpoch), [samples, cell]);
  const several = new Set(inCell.map((s) => s.sample_id)).size > 1;
  const detail = useAsync(() => (picked && picked.branches > 1 ? api.sample(picked.id) : Promise.resolve(null)), [picked?.id, picked?.branches], { keepPrevious: true });
  // a run that is not among the latest (a recently viewed sample's) still shows as picked
  const options = pick.run && !runs.some((r) => r.slug === pick.run) ? [{ slug: pick.run, name: null, pr: null }, ...runs] : runs;
  const lower = label.toLowerCase();
  return (
    <fieldset className={`compare-pick-side compare-side-${lower}`}>
      <legend>
        <span className="diff-side-label compare-label">{label}</span>
        <span className="compare-pick-legend">Side {label}</span>
      </legend>
      <Field label="Run">
        {(id) => (
          <Select id={id} value={pick.run ?? ""} onChange={(e) => onChange({ ...EMPTY, run: e.target.value || null })}>
            <option value="">Choose a run…</option>
            {options.map((r) => (
              <option key={r.slug} value={r.slug}>
                {runName(r)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Cell" hint={run.error ? run.error.message : undefined}>
        {(id, describedBy) => (
          <Select
            id={id}
            aria-describedby={describedBy}
            value={cell}
            disabled={!samples.length}
            onChange={(e) => {
              const first = samples.filter((s) => cellOf(s) === e.target.value).sort(byEpoch)[0];
              onChange({ run: pick.run, sample: first?.id ?? null, branch: null });
            }}
          >
            <option value="">{pick.run && run.loading ? "Loading the run…" : "Choose a cell…"}</option>
            {cells(samples).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="compare-pick-row">
        <Field label="Epoch">
          {(id) => (
            <Select id={id} value={pick.sample ?? ""} disabled={!inCell.length} onChange={(e) => onChange({ run: pick.run, sample: Number(e.target.value), branch: null })}>
              {!inCell.length ? <option value="">—</option> : null}
              {inCell.map((s) => (
                <option key={s.id} value={s.id}>
                  epoch {s.epoch}
                  {several ? ` · ${s.sample_id}` : ""}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Branch">
          {(id) => (
            <Select id={id} value={pick.branch ?? ""} disabled={!detail.data} onChange={(e) => onChange({ ...pick, branch: e.target.value || null })}>
              <option value="">{detail.data ? openingBranch(detail.data.branches) : picked ? "branch-0 (its only one)" : "—"}</option>
              {(detail.data?.branches ?? []).map((b) => (
                <option key={b.key} value={b.key}>
                  {b.key} · {branchStatusLabel(b.status)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </fieldset>
  );
}

/** Two sample ids or links to compare, typed or pasted. */
function PasteForm({ a, b, problem }: { a: string; b: string; problem?: string }) {
  const navigate = useNavigate();
  const [left, setLeft] = useState(a);
  const [right, setRight] = useState(b);
  const [error, setError] = useState(problem);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const refA = parseRef(left);
    const refB = parseRef(right);
    if (!refA || !refB) {
      setError(`${!refA ? "A" : "B"} is not a sample: give its id (812), id and branch (812:branch-1), or a link to it.`);
      return;
    }
    navigate(compareHref(refString(refA), refString(refB)));
  };
  return (
    <details className="side-block compare-paste" open={Boolean(problem)}>
      <summary>
        <DisclosureIcon />
        Paste two links or ids instead
      </summary>
      <form onSubmit={submit}>
        <p className="small muted">Any two transcripts you can open, in any runs or projects: a sample&apos;s link, its id (812), or its id and branch (812:branch-1).</p>
        <div className="compare-pick-fields">
          <Field label="A" className="grow">
            {(id) => <Input id={id} value={left} onChange={(e) => setLeft(e.target.value)} placeholder="812, 812:branch-1 or a sample link" aria-label="Sample A" />}
          </Field>
          <Field label="B" className="grow">
            {(id) => <Input id={id} value={right} onChange={(e) => setRight(e.target.value)} placeholder="815 or a sample link" aria-label="Sample B" />}
          </Field>
          <Button type="submit" variant="secondary">
            Compare
          </Button>
        </div>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </details>
  );
}

/** The samples this viewer opened last (this browser keeps them), each one a click away from side A or B. */
function Recent({ items, onUse }: { items: RecentSample[]; onUse: (side: "a" | "b", sample: RecentSample) => void }) {
  return (
    <section className="panel compare-recent" aria-labelledby="compare-recent-title">
      <h2 id="compare-recent-title" className="compare-recent-title">
        Recently viewed samples
      </h2>
      {items.length ? (
        <ul className="compare-recent-list">
          {items.map((r) => (
            <li key={r.id}>
              <Link to={`/samples/${r.id}`} className="compare-recent-name mono">
                {/* wraps only between the parts: "epoch 1" stays whole */}
                {r.title.split(" / ").map((part, i) => (
                  <Fragment key={i}>
                    {i ? " / " : null}
                    <span className="nowrap">{part}</span>
                  </Fragment>
                ))}
              </Link>
              {/* the run by its name (its slug in the tooltip); an entry kept before names were kept has its slug */}
              {r.runName ? (
                <span className="small muted clip compare-recent-run" title={r.run ? `Run ${r.run}` : undefined}>
                  {r.runName}
                </span>
              ) : r.run ? (
                <span className="small muted mono clip compare-recent-run">{r.run}</span>
              ) : (
                <span />
              )}
              <span className="compare-recent-use">
                <Button size="sm" variant="ghost" onClick={() => onUse("a", r)} aria-label={`Use ${r.title} as A`}>
                  Use as A
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onUse("b", r)} aria-label={`Use ${r.title} as B`}>
                  Use as B
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">The samples you open in this browser show here.</p>
      )}
    </section>
  );
}

/**
 * The empty Compare transcripts page: pick each side from the latest runs (of the project, when the page has
 * one; else of every project the viewer opens) as run › cell › epoch and branch, or from the samples viewed
 * lately; paste two links or ids as the other way in.
 */
export function ComparePick({ project, projectName, a, b, problem }: { project: string | undefined; projectName?: string | null; a: string; b: string; problem?: string }) {
  const navigate = useNavigate();
  const runs = useAsync(() => api.runs({ ...(project ? { project } : {}), status: "ready", limit: RUNS }), [project]);
  const [sides, setSides] = useState<{ a: SidePick; b: SidePick }>({ a: EMPTY, b: EMPTY });
  const recent = useMemo(() => readRecent().filter((r) => !project || r.project === project), [project]);
  // a side given in the link (one that parses) starts picked
  useEffect(() => {
    let live = true;
    for (const [side, raw] of [["a", a] as const, ["b", b] as const]) {
      const ref: CompareRef | null = parseRef(raw);
      if (!ref) continue;
      api
        .sample(ref.sample)
        .then((d) => live && setSides((s) => ({ ...s, [side]: { run: d.run_slug ?? null, sample: d.id, branch: ref.branch } })))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [a, b]);
  const use = (side: "a" | "b", r: RecentSample) => setSides((s) => ({ ...s, [side]: { run: r.run, sample: r.id, branch: null } }));
  const ready = sides.a.sample !== null && sides.b.sample !== null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (sides.a.sample === null || sides.b.sample === null) return;
    navigate(compareHref(refString({ sample: sides.a.sample, branch: sides.a.branch }), refString({ sample: sides.b.sample, branch: sides.b.branch })));
  };
  const list = runs.data?.items ?? [];
  return (
    <div className="compare-start">
      <form className="panel compare-pick" onSubmit={submit} aria-label="Pick two transcripts">
        <p className="small muted compare-pick-intro">
          {/* the scope by name: the header's switcher reads "All projects" on this page */}
          Pick two transcripts from the latest runs {project ? <>of {projectName || project}</> : <>of your projects</>}: epochs of a cell, conditions of a scenario, or one run against another.
        </p>
        {runs.error ? (
          <p className="error-text small" role="alert">
            {runs.error.message}
          </p>
        ) : null}
        <div className="compare-pick-sides">
          <SidePicker label="A" pick={sides.a} onChange={(p) => setSides((s) => ({ ...s, a: p }))} runs={list} />
          <SidePicker label="B" pick={sides.b} onChange={(p) => setSides((s) => ({ ...s, b: p }))} runs={list} />
        </div>
        <div className="compare-pick-actions">
          <Button type="submit" variant="primary" disabled={!ready}>
            Compare
          </Button>
          {!ready ? <span className="small muted">Pick a cell on each side.</span> : null}
        </div>
      </form>
      <Recent items={recent} onUse={use} />
      <PasteForm a={a} b={b} problem={problem} />
    </div>
  );
}
