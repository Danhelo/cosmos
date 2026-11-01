import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, type SampleDetail, type SampleSummary } from "../../api";
import { Counts } from "../../components/Badges";
import { Popover } from "../../components/Popover";
import { Loading } from "../../components/States";
import { Button, Icon, Input } from "../../components/ui";
import { useAsync } from "../../hooks";
import { isAudited } from "../../lib/adapters";
import { baselineSample, otherConditions, parseRef, refString, sampleTitle, type CompareRef } from "../../lib/compare";
import { plural } from "../../lib/format";
import { otherEpochs } from "../../lib/grid";
import { compareHref } from "../../lib/links";
import { readRecent } from "../../lib/recent";
import { defaultBranch } from "../../lib/tree";

/** One sample to compare with: its name, then what tells it apart (an error, its branches, its ops). */
function Choice({ to, label, sample, audited }: { to: string; label: string; sample?: SampleSummary; audited: boolean }) {
  return (
    <li>
      <Link to={to}>
        <span className="clip">{label}</span>
        {sample ? (
          <span className="muted small nowrap">
            {sample.error ? <span className="chip-err">error</span> : null}
            {sample.branches > 1 ? ` ${plural(sample.branches, "branch", "branches")}` : ""}
            {audited ? (
              <>
                {" "}
                ops <Counts {...sample.interventions} />
              </>
            ) : null}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

function Menu({ sample, self, close }: { sample: SampleDetail; self: CompareRef; close: () => void }) {
  const navigate = useNavigate();
  const run = useAsync(() => (sample.run_slug ? api.run(sample.run_slug) : Promise.resolve(null)), [sample.run_slug]);
  const baseline = useAsync(() => baselineSample(sample), [sample.id]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const epochs = run.data ? otherEpochs(run.data.samples, sample) : [];
  const conditions = run.data ? otherConditions(run.data.samples, sample) : [];
  // samples this viewer opened lately in the same project (this browser keeps them), not this one
  const recent = useMemo(() => readRecent().filter((r) => r.id !== sample.id && (!sample.project || r.project === sample.project)).slice(0, 5), [sample.id, sample.project]);
  const audited = isAudited(sample);
  const to = (other: CompareRef) => compareHref(refString(self), refString(other));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const other = parseRef(text);
    if (!other) {
      setError("Give a sample id (812), an id and branch (812:branch-1), or a link to a sample.");
      return;
    }
    close();
    navigate(to(other));
  };
  const loading = !run.data && sample.run_slug && !run.error;
  return (
    <div className="compare-menu">
      <p className="compare-menu-title">
        Compare <span className="mono">{self.branch ?? "this transcript"}</span> with
      </p>
      {run.error ? <p className="error-text small">{run.error.message}</p> : null}
      <section aria-labelledby="compare-conditions">
        <h3 id="compare-conditions" className="compare-menu-heading">
          Same scenario, other conditions
        </h3>
        {loading ? (
          <Loading rows={2} label="Loading the run's samples" />
        ) : conditions.length ? (
          <ul className="compare-choices">
            {conditions.map((c) => (
              <Choice key={c.id} to={to({ sample: c.id, branch: null })} label={`${c.condition} · epoch ${c.epoch}`} sample={c} audited={audited} />
            ))}
          </ul>
        ) : (
          <p className="muted small">This scenario has no other condition in the run.</p>
        )}
      </section>
      <section aria-labelledby="compare-epochs">
        <h3 id="compare-epochs" className="compare-menu-heading">
          Same cell, other epochs
        </h3>
        {loading ? (
          <Loading rows={2} label="Loading the run's samples" />
        ) : epochs.length ? (
          <ul className="compare-choices">
            {epochs.map((e) => (
              <Choice key={e.id} to={to({ sample: e.id, branch: null })} label={`epoch ${e.epoch}`} sample={e} audited={audited} />
            ))}
          </ul>
        ) : (
          <p className="muted small">This cell has no other epochs.</p>
        )}
      </section>
      {baseline.data ? (
        <section aria-labelledby="compare-baseline">
          <h3 id="compare-baseline" className="compare-menu-heading">
            Same cell in the baseline run
          </h3>
          <ul className="compare-choices">
            <Choice to={to(baseline.data)} label={`${sampleTitle(sample)} in the baseline`} audited={false} />
          </ul>
        </section>
      ) : null}
      {recent.length ? (
        <section aria-labelledby="compare-recent">
          <h3 id="compare-recent" className="compare-menu-heading">
            Recently viewed
          </h3>
          <ul className="compare-choices">
            {recent.map((r) => (
              <Choice key={r.id} to={to({ sample: r.id, branch: null })} label={r.title} audited={false} />
            ))}
          </ul>
        </section>
      ) : null}
      <form className="compare-any" onSubmit={submit}>
        <label className="compare-menu-heading" htmlFor="compare-any">
          Any sample
        </label>
        <div className="compare-any-row">
          <Input id="compare-any" size="sm" value={text} onChange={(e) => setText(e.target.value)} placeholder="Sample id or link" autoComplete="off" />
          <Button type="submit" size="sm" variant="primary">
            Compare
          </Button>
        </div>
        {error ? (
          <p className="error-text small" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}

/** "Compare with…" on the sample page: the scenario under the run's other conditions (the baseline condition
 * first), other epochs of the cell, the cell in the baseline run, samples viewed lately, or any sample. */
export function CompareWith({ sample }: { sample: SampleDetail }) {
  const [params] = useSearchParams();
  const branch = params.get("branch") ?? defaultBranch(sample.branches) ?? null;
  const self = { sample: sample.id, branch };
  return (
    <Popover
      className="compare-popover"
      panelClassName="compare-with-panel"
      title="Compare this transcript with another"
      label={
        <>
          <Icon name="columns" size={14} />
          {/* "Compare" on phones, where the header's actions share one row with the sample's position */}
          <span className="compare-label-long">Compare with…</span>
          <span className="compare-label-short">Compare</span>
        </>
      }
    >
      {(close) => <Menu sample={sample} self={self} close={close} />}
    </Popover>
  );
}
