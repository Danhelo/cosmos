import { Fragment } from "react";
import { api, type Reproduce } from "../api";
import { useAsync } from "../hooks";
import { CopyButton } from "./CopyButton";
import { Popover } from "./Popover";
import { Async } from "./States";

const TERMINAL = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="btn-icon">
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M4.5 6l2 2-2 2M8 10.5h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function Commands({ data, what }: { data: Reproduce; what: string }) {
  if (!data.lines.length) {
    return (
      <>
        <p className="repro-title">Run {what} again</p>
        <p className="small">cosmos cannot build a command for {what}.</p>
        <Notes notes={data.notes} />
      </>
    );
  }
  return (
    <>
      <div className="repro-head">
        <p className="repro-title">Run {what} again</p>
        <span className="push" />
        <CopyButton text={data.lines.join("\n")} label={data.lines.length > 1 ? "Copy all" : "Copy"} />
      </div>
      <pre className="code repro-code" tabIndex={0} aria-label={`Commands to run ${what} again`}>
        {data.lines.map((line, i) => (
          <span key={i} className="repro-line">
            <span className="repro-prompt" aria-hidden="true">
              ${" "}
            </span>
            {/* wrap between words only: a flag like --epochs never breaks at its dashes */}
            {line.split(" ").map((word, j) => (
              <Fragment key={j}>
                {j ? " " : null}
                <span className="nowrap">{word}</span>
              </Fragment>
            ))}
          </span>
        ))}
      </pre>
      <Notes notes={data.notes} />
    </>
  );
}

function Notes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <ul className="repro-notes small">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

function Panel({ load, what }: { load: () => Promise<Reproduce>; what: string }) {
  const state = useAsync(load, []);
  return (
    <div className="repro" role="group" aria-label={`Reproduce ${what}`}>
      <Async state={state} rows={3}>
        {(data) => <Commands data={data} what={what} />}
      </Async>
    </div>
  );
}

/** The "Reproduce" button of a run page (the whole run) or a sample page (one epoch of its cell). */
export function ReproduceButton({ run, sample }: { run?: string; sample?: number }) {
  const what = sample !== undefined ? "this sample" : "this run";
  const load = () => (sample !== undefined ? api.sampleReproduce(sample) : api.runReproduce(run ?? ""));
  return (
    <Popover
      className="repro-popover"
      panelClassName="repro-panel"
      title={`The commands that run ${what} again`}
      label={
        <>
          {TERMINAL}
          Reproduce
        </>
      }
    >
      {() => <Panel load={load} what={what} />}
    </Popover>
  );
}
