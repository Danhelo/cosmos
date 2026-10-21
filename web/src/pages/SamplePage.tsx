import { lazy, Suspense, useRef, type KeyboardEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, type SampleDetail } from "../api";
import { Counts } from "../components/Badges";
import { Async, Loading } from "../components/States";
import { useAsync, useDocumentTitle } from "../hooks";
import { breakable } from "../lib/wrap";
import { DiffTab } from "./sample/DiffTab";
import { TranscriptTab } from "./sample/TranscriptTab";

// React Flow is only needed on the Branches tab.
const BranchesTab = lazy(() => import("./sample/BranchesTab").then((m) => ({ default: m.BranchesTab })));

const TABS = [
  { id: "transcript", label: "Transcript" },
  { id: "branches", label: "Branches" },
  { id: "diff", label: "Diff" },
] as const;
type Tab = (typeof TABS)[number]["id"];

function Tabs({ tab, sample }: { tab: Tab; sample: SampleDetail }) {
  const [, setParams] = useSearchParams();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (id: Tab) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id === "transcript") next.delete("tab");
      else next.set("tab", id);
      return next;
    });
  const onKey = (event: KeyboardEvent, index: number) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    const next = (index + delta + TABS.length) % TABS.length;
    select(TABS[next]!.id);
    refs.current[next]?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label="Sample views">
      {TABS.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={tab === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          className={tab === t.id ? "active" : ""}
          onClick={() => select(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
          {t.id === "branches" ? <span className="tab-count">{sample.branches.length}</span> : null}
        </button>
      ))}
    </div>
  );
}

function SampleHeader({ sample }: { sample: SampleDetail }) {
  return (
    <div className="page-head sample-head">
      <div>
        <p className="crumbs">
          <Link to="/">Runs</Link>
          {sample.run_slug ? (
            <>
              {" / "}
              <Link to={`/runs/${sample.run_slug}`} className="mono">
                {sample.run_slug}
              </Link>
            </>
          ) : null}
          {" / "}
          <span>sample {sample.id}</span>
        </p>
        <h1>
          <span className="mono">{breakable(sample.scenario)}</span>
          <span className="muted"> / </span>
          <span className="mono">{breakable(sample.condition)}</span>
          <span className="muted"> / epoch {sample.epoch}</span>
        </h1>
        <p className="muted small">
          {sample.task} · {sample.sample_id} · ops <Counts {...sample.interventions} />
        </p>
      </div>
    </div>
  );
}

export function SamplePage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const tab: Tab = TABS.some((t) => t.id === params.get("tab")) ? (params.get("tab") as Tab) : "transcript";
  const sample = useAsync(() => api.sample(id), [id]);
  useDocumentTitle(sample.data ? `${sample.data.scenario}/${sample.data.condition}/${sample.data.epoch}` : `Sample ${id}`);
  return (
    <div className="page">
      <Async state={sample} rows={8}>
        {(data) => (
          <>
            <SampleHeader sample={data} />
            {data.error ? (
              <div className="error-box" role="alert">
                <strong>Sample error:</strong> <span className="mono small">{data.error}</span>
              </div>
            ) : null}
            <Tabs tab={tab} sample={data} />
            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tab-panel">
              {tab === "transcript" ? <TranscriptTab sample={data} /> : null}
              {tab === "branches" ? (
                <Suspense fallback={<Loading rows={6} />}>
                  <BranchesTab sample={data} />
                </Suspense>
              ) : null}
              {tab === "diff" ? <DiffTab sample={data} /> : null}
            </div>
          </>
        )}
      </Async>
    </div>
  );
}
