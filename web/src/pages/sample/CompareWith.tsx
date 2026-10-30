import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, type SampleDetail } from "../../api";
import { Counts } from "../../components/Badges";
import { Popover } from "../../components/Popover";
import { Loading } from "../../components/States";
import { useAsync } from "../../hooks";
import { isAudited } from "../../lib/adapters";
import { baselineSample, parseRef, refString, sampleTitle, type CompareRef } from "../../lib/compare";
import { plural } from "../../lib/format";
import { otherEpochs } from "../../lib/grid";
import { compareHref } from "../../lib/links";
import { defaultBranch } from "../../lib/tree";

const COMPARE_ICON = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="btn-icon">
    <rect x="1.75" y="2.75" width="5" height="10.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <rect x="9.25" y="2.75" width="5" height="10.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

function Menu({ sample, self, close }: { sample: SampleDetail; self: CompareRef; close: () => void }) {
  const navigate = useNavigate();
  const run = useAsync(() => (sample.run_slug ? api.run(sample.run_slug) : Promise.resolve(null)), [sample.run_slug]);
  const baseline = useAsync(() => baselineSample(sample), [sample.id]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const epochs = run.data ? otherEpochs(run.data.samples, sample) : [];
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
  return (
    <div className="compare-menu">
      <p className="compare-menu-title">
        Compare <span className="mono">{self.branch ?? "this transcript"}</span> with
      </p>
      <section aria-labelledby="compare-epochs">
        <h3 id="compare-epochs" className="compare-menu-heading">
          Other epochs of this cell
        </h3>
        {run.error ? (
          <p className="error-text small">{run.error.message}</p>
        ) : !run.data && sample.run_slug ? (
          <Loading rows={2} label="Loading the run's samples" />
        ) : epochs.length ? (
          <ul className="compare-choices">
            {epochs.map((e) => (
              <li key={e.id}>
                <Link to={to({ sample: e.id, branch: null })}>
                  <span>epoch {e.epoch}</span>
                  <span className="muted small">
                    {e.error ? <span className="chip-err">error</span> : null}
                    {e.branches > 1 ? ` ${plural(e.branches, "branch", "branches")}` : ""}
                    {audited ? (
                      <>
                        {" "}
                        ops <Counts {...e.interventions} />
                      </>
                    ) : null}
                  </span>
                </Link>
              </li>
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
            <li>
              <Link to={to(baseline.data)}>{sampleTitle(sample)} in the baseline</Link>
            </li>
          </ul>
        </section>
      ) : null}
      <form className="compare-any" onSubmit={submit}>
        <label className="compare-menu-heading" htmlFor="compare-any">
          Any sample
        </label>
        <div className="compare-any-row">
          <input id="compare-any" value={text} onChange={(e) => setText(e.target.value)} placeholder="Sample id or link" autoComplete="off" />
          <button type="submit" className="btn btn-small btn-primary">
            Compare
          </button>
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

/** "Compare with…" on the sample page: other epochs of the cell, the baseline's cell, or any sample. */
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
          {COMPARE_ICON}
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
