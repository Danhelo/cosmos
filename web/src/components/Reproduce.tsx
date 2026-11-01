import { Fragment } from "react";
import { api, type Reproduce } from "../api";
import { useAsync } from "../hooks";
import { useCloseThen } from "./closing";
import { CopyButton } from "./CopyButton";
import { Async } from "./States";
import { Dialog } from "./ui";

/** One word of a command, on one line: a flag like --epochs never breaks at its dashes. A long path may
 * break after a slash or before an @ (`scripts/` `make_log.py` `@task`), so it fits a phone. */
function Word({ word }: { word: string }) {
  const parts = word.length > 24 ? word.replace(/\//g, "/\n").replace(/@/g, "\n@").split("\n").filter(Boolean) : [word];
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i ? <wbr /> : null}
          <span className="nowrap">{part}</span>
        </Fragment>
      ))}
    </>
  );
}

function Commands({ data, what, titled }: { data: Reproduce; what: string; titled: boolean }) {
  if (!data.lines.length) {
    return (
      <>
        {titled ? <p className="repro-title">Run {what} again</p> : null}
        <p className="small">cosmos cannot build a command for {what}.</p>
        <Notes notes={data.notes} />
      </>
    );
  }
  return (
    <>
      <div className="repro-head">
        {titled ? <p className="repro-title">Run {what} again</p> : <p className="repro-title small muted">From the run&apos;s manifest and logs</p>}
        <span className="push" />
        <CopyButton text={data.lines.join("\n")} label={data.lines.length > 1 ? "Copy all" : "Copy"} />
      </div>
      <pre className="code repro-code" tabIndex={0} aria-label={`Commands to run ${what} again`}>
        {data.lines.map((line, i) => (
          <span key={i} className="repro-line">
            <span className="repro-prompt" aria-hidden="true">
              ${" "}
            </span>
            {line.split(" ").map((word, j) => (
              <Fragment key={j}>
                {j ? " " : null}
                <Word word={word} />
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

function Panel({ load, what, titled = true }: { load: () => Promise<Reproduce>; what: string; titled?: boolean }) {
  const state = useAsync(load, []);
  return (
    <div className="repro" role="group" aria-label={`Reproduce ${what}`}>
      <Async state={state} rows={3}>
        {(data) => <Commands data={data} what={what} titled={titled} />}
      </Async>
    </div>
  );
}

/** Reproduce from a "⋯" menu: on the sample page (`sample`), the commands that run one epoch of the sample's
 * cell again; on the run page (`run`), the commands that run the whole run again. */
export function ReproduceDialog(props: ({ sample: number } | { run: string }) & { onClose: () => void }) {
  const { open, close } = useCloseThen(props.onClose);
  if ("run" in props) {
    const { run } = props;
    return (
      <Dialog open={open} onClose={() => close()} title="Reproduce this run" subtitle="The commands that run every cell again, with its recorded settings" icon="terminal" size={680} className="repro-dialog">
        <Panel load={() => api.runReproduce(run)} what="this run" titled={false} />
      </Dialog>
    );
  }
  const { sample } = props;
  return (
    <Dialog open={open} onClose={() => close()} title="Run this sample again" subtitle="One epoch of its cell, with the run's recorded settings" icon="terminal" size={680} className="repro-dialog">
      <Panel load={() => api.sampleReproduce(sample)} what="this sample" titled={false} />
    </Dialog>
  );
}
