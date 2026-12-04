// A judge audit (spec 12 §12.3; design: docs/specs/12-l2-review-ux.md, Flow D): `/p/:project/review/:audit` is
// the audit's page (the question, start or continue labelling, the results, and the caller's labels against
// the judge's once they stop or finish); `/p/:project/review/:audit/:item` is one item in the blind frame, in
// the review layout (spec 17 §2.12: no sidebar, no side panel, no agents; this page draws its own header).
//
// The blind frame is the sample page's transcript (TranscriptTab, `blind`), read through the item's own
// endpoints (`blindReader`): no title, crumbs or sample id (the route has the item's number), no scenario,
// condition, factor chips, Variant panel, scores, outcome strip, health, comments or highlights. Author chips
// stay: who wrote a post is evidence. 11.2's factor chips live in the sample page's header (SampleHeader and
// OutcomeStrip), which this frame never renders.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError, blindReader, type JudgeAudit, type JudgeAuditItem, type JudgeAuditResults, type JudgeAuditReveal, type JudgeLabel } from "../api";
import { BrandMark } from "../components/BrandMark";
import { ScopedLink } from "../components/ScopedLink";
import { useShortcuts } from "../components/Shortcuts";
import { Async, ErrorBox, Loading } from "../components/States";
import { Badge, Button, ButtonLink, Callout, COLUMNS_QUERY, EmptyState, Kbd, OverflowMenu, PageHeader, Panel, Skeleton, useMediaQuery, usePhone } from "../components/ui";
import { ReaderContext, useAsync, useDocumentTitle, useEnterProject, useMe } from "../hooks";
import { plural } from "../lib/format";
import { auditLine, formatKappa, itemReady, LABELS, labelName } from "../lib/judgeAudits";
import { projectName, projectPath, runsPath } from "../lib/projects";
import { countLabel } from "../lib/results";
import { ItemNotFound } from "./NotFound";
import { TranscriptTab, type BlindFrame } from "./sample/TranscriptTab";
import { Term } from "../components/Term";

const reviewPath = (project: string, audit: number | string, item?: number) => projectPath(project, `/review/${audit}${item ? `/${item}` : ""}`);

export function JudgeAuditPage() {
  const { project = "", audit: id = "" } = useParams();
  useEnterProject(project);
  const me = useMe();
  const audit = useAsync(() => api.judgeAudit(id), [id]);
  const reveal = useAsync(() => api.judgeAuditReveal(id), [id]);
  const next = useAsync(() => api.judgeAuditNext(id), [id]);
  const projectName = me?.projects.find((p) => p.slug === project)?.name ?? project;
  useDocumentTitle("Judge audit", [projectName]);
  if (audit.error instanceof ApiError && audit.error.status === 404) {
    return (
      <div className="page page-reading">
        <ItemNotFound title="Judge audit not found" />
      </div>
    );
  }
  return (
    <div className="page page-reading judge-audit-page">
      <Async state={audit} rows={6}>
        {(data) => (
          <>
            <PageHeader
              crumbs={[{ label: projectName, to: projectPath(project) }, { label: "Runs", to: runsPath(project) }, { label: <span className="crumb-run">{data.run}</span>, to: `/runs/${data.run}?tab=results&measure=${encodeURIComponent(data.field)}` }, { label: "Judge audit" }]}
              title="Judge audit"
              badges={
                <Badge variant="outline" className="mono">
                  {data.scorer}
                </Badge>
              }
              meta={[
                <span key="field">
                  <span className="mono">{data.field}</span> counted {countLabel("number", data.count_as ?? "")}
                </span>,
                <span key="items" className="num">
                  {plural(data.total, "item")} · {plural(data.per_cell, "item")} per cell
                </span>,
                data.created_by ? <span key="by">by {data.created_by}</span> : null,
              ]}
              actions={next.data === undefined && !next.error ? <StartHeld audit={data} /> : <Start audit={data} next={next.data?.item?.position ?? null} />}
            />
            <Panel title="The question" className="audit-question-panel">
              <p className="audit-question">{data.question}</p>
              <p className="small muted num">
                You have labelled {data.labelled} of {data.total}. Each person labels each item once, in their own order.
              </p>
            </Panel>
            {data.labelled === data.total ? (
              <EmptyState
                drawing="done"
                title="Every item labelled"
                action={
                  <Button size="sm" variant="secondary" onClick={() => document.getElementById("audit-results")?.scrollIntoView({ block: "start" })}>
                    See results
                  </Button>
                }
              />
            ) : null}
            <Results audit={data} />
            {reveal.data?.items.length ? (
              <Reveal audit={data} reveal={reveal.data} />
            ) : reveal.error ? (
              <ErrorBox error={reveal.error} onRetry={reveal.reload} title="Couldn't load your labels." />
            ) : reveal.data === undefined && data.labelled ? (
              // the head row and one row per label, so the cells under them stay put
              <Skeleton variant="table" rows={Math.min(data.labelled, 8) + 1} label="Loading your labels" />
            ) : null}
            <Cells audit={data} />
          </>
        )}
      </Async>
    </div>
  );
}

/** Start's place while the next item loads: the same button, out of sight and out of the Tab order. */
function StartHeld({ audit }: { audit: JudgeAudit }) {
  // every item labelled: there is no next one, so no button
  if (audit.total && audit.labelled >= audit.total) return null;
  return (
    <Button size="sm" className="button-held" tabIndex={-1} aria-hidden="true">
      {audit.labelled ? `Continue (${audit.total - audit.labelled} left)` : "Start labelling"}
    </Button>
  );
}

function Start({ audit, next }: { audit: JudgeAudit; next: number | null }) {
  if (next === null) return null;
  return (
    <ButtonLink to={reviewPath(audit.project, audit.id, next)} size="sm">
      {audit.labelled ? `Continue (${audit.total - audit.labelled} left)` : "Start labelling"}
    </ButtonLink>
  );
}

/** "audited 24 · agree 88% · κ 0.81", the errors by direction and how often people agreed. */
function Results({ audit }: { audit: JudgeAudit }) {
  const r = audit.results;
  return (
    <Panel title="Results" titleId="audit-results" id="audit-results-panel" className="audit-results">
      <p className="audit-line num">
        <span className="mono">{audit.scorer}</span> · {auditLine(r)}
        {r.n && r.small_n ? (
          <>
            {" "}
            <Badge tone="notice" size="sm">
              <Term id="small-n" />
            </Badge>
          </>
        ) : null}
      </p>
      {r.n ? (
        <ul className="audit-facts small">
          <li className="num">
            {r.agree} of {r.n} yes-or-no labels agree with the judge · <Term id="kappa">κ</Term> {formatKappa(r.kappa)}
            {r.kappa === null ? <span className="muted"> (undefined: every label or every judge answer is the same)</span> : null}
          </li>
          <ErrorsLine what="Flagged where people say no" errors={r.flagged} />
          <ErrorsLine what="Missed where people say yes" errors={r.missed} />
          <li className="num">
            {r.reviewers.items ? `People agreed on ${r.reviewers.agree} of ${plural(r.reviewers.items, "item")} more than one of them labelled` : "No item has been labelled by more than one person yet"} · {plural(r.people, "person", "people")}
          </li>
          {r.cant_tell ? <li className="num muted">{plural(r.cant_tell, "can't-tell answer")}, left out</li> : null}
        </ul>
      ) : (
        <p className="small muted">No yes or no labels yet: the judge is not audited.</p>
      )}
    </Panel>
  );
}

function ErrorsLine({ what, errors }: { what: string; errors: JudgeAuditResults["flagged"] }) {
  const hidden = errors.items - errors.positions.length;
  return (
    <li className="num">
      {what}: {plural(errors.count, "label")}
      {errors.count ? ` on ${plural(errors.items, "item")}` : ""}
      {errors.positions.length ? (
        <>
          {" · "}
          {errors.positions.map((p, i) => (
            <span key={p}>
              {i ? ", " : ""}
              <a href={`#item-${p}`}>item {p}</a>
            </span>
          ))}
        </>
      ) : null}
      {hidden > 0 ? <span className="muted"> · {plural(hidden, "item")} you haven&apos;t labelled</span> : null}
    </li>
  );
}

/** The caller's labels against the judge's, each with its cell unmasked and a link to the sample. */
function Reveal({ audit, reveal }: { audit: JudgeAudit; reveal: JudgeAuditReveal }) {
  return (
    <Panel title="Your labels against the judge's" meta={<span className="num">{auditLine(reveal.mine)}</span>} flush className="audit-reveal">
      <div className="table-wrap">
        <table className="table table-dense table-stack">
          <thead>
            <tr>
              <th scope="col" className="num">
                Item
              </th>
              <th scope="col">Cell</th>
              <th scope="col">You</th>
              <th scope="col">Judge</th>
              <th scope="col">
                <span className="sr-only">Agreement</span>
              </th>
              <th scope="col">Sample</th>
            </tr>
          </thead>
          <tbody>
            {reveal.items.map((i) => (
              <tr key={i.position} id={`item-${i.position}`}>
                <td data-label="Item" className="num">
                  {i.position}
                </td>
                <td data-label="Cell">
                  <span className="mono">{i.target}</span> · {[i.row_label, i.col_label].filter(Boolean).join(" · ")}
                </td>
                <td data-label="You">{labelName(i.label)}</td>
                <td data-label="Judge">
                  {labelName(i.judge)} <span className="muted num">({String(i.value)})</span>
                </td>
                <td data-label="Agreement">
                  {i.agree === null ? (
                    <span className="muted">not compared</span>
                  ) : i.agree ? (
                    <Badge tone="ok" size="sm" glyph="check">
                      agree
                    </Badge>
                  ) : (
                    <Badge tone="notice" size="sm">
                      {i.judge === "yes" ? "flagged" : "missed"}
                    </Badge>
                  )}
                </td>
                <td data-label="Sample">
                  <ScopedLink to={`/samples/${i.sample}`} className="mono">
                    {i.scenario} / {i.condition} / e{i.epoch}
                  </ScopedLink>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {audit.labelled < audit.total ? <p className="small muted audit-reveal-note">The judge&apos;s labels of the items you haven&apos;t labelled stay hidden until you do.</p> : null}
    </Panel>
  );
}

function Cells({ audit }: { audit: JudgeAudit }) {
  const short = audit.cells.filter((c) => c.drawn < c.asked);
  return (
    <details className="audit-cells">
      <summary>
        Cells drawn from ({audit.cells.length}){short.length ? ` · ${plural(short.length, "cell")} had fewer samples than asked` : ""}
      </summary>
      <ul className="small">
        {audit.cells.map((c, i) => (
          <li key={i} className="num">
            <span className="mono">{c.target}</span> · {[c.row_label, c.cols ? c.col_label : null].filter(Boolean).join(" · ")}: {c.drawn} of {c.asked}
          </li>
        ))}
      </ul>
    </details>
  );
}

// --- the blind frame ---------------------------------------------------------------------------

export function JudgeAuditItemPage() {
  const { project = "", audit: id = "", item: position = "" } = useParams();
  useEnterProject(project);
  const me = useMe();
  const state = useAsync(() => api.judgeAuditItem(id, position), [id, position]);
  const loaded = state.data;
  // the item's place in the audit, as its header says, then the audit and the project
  const step = loaded ? Math.min(loaded.audit.labelled + (loaded.item.label !== null ? 0 : 1), loaded.audit.total) : null;
  useDocumentTitle(step !== null && loaded ? `Item ${step} of ${loaded.audit.total}` : "Judge audit item", [projectName(me, project), "Judge audit"]);
  const reader = useMemo(() => blindReader(id, position), [id, position]);
  const navigate = useNavigate();
  const back = reviewPath(project, id);
  const stop = useCallback(() => navigate(back), [navigate, back]);
  const data = state.data;
  if (data && !state.error) {
    return (
      <ReaderContext.Provider value={reader}>
        <Frame key={`${id}/${data.item.position}`} project={project} data={data} ready={itemReady(state.loading, position, data.item.position)} stop={stop} />
      </ReaderContext.Provider>
    );
  }
  const missing = state.error instanceof ApiError && state.error.status === 404;
  return (
    <>
      <ItemHead project={project} stop={stop} />
      <div className={missing ? "page page-reading" : "page sample-page blind-page"}>
        {missing ? <ItemNotFound title="Item not found" /> : state.error ? <ErrorBox error={state.error} onRetry={state.reload} /> : <Loading rows={8} />}
      </div>
    </>
  );
}

/** The review layout's header (spec 17 §2.12): the brand mark, `Judge audit · item {i} of {N}` once the item
 * has loaded, `Stop`, and on phones the ⋯ with Skip and Stop. */
function ItemHead({ project, stop, step, total, more }: { project: string; stop: () => void; step?: number; total?: number; more?: ReactNode }) {
  return (
    <header className="audit-item-head">
      <div className="audit-item-bar">
        <Link to={projectPath(project)} className="brand" aria-label="cosmos home">
          <BrandMark />
        </Link>
        <h1 className="audit-item-title num">
          <span className="audit-item-name">Judge audit</span>
          {step !== undefined && total !== undefined ? <span className="audit-item-step"> · item {Math.min(step, total)} of {total}</span> : null}
        </h1>
        <div className="audit-item-end">
          <Button size="sm" variant="secondary" onClick={stop}>
            Stop
          </Button>
          {more}
        </div>
      </div>
      <p className="audit-item-note">Blind: the sample&apos;s name, condition, scores and notes are hidden until you stop.</p>
    </header>
  );
}

function Frame({ project, data, ready, stop }: { project: string; data: JudgeAuditItem; ready: boolean; stop: () => void }) {
  const navigate = useNavigate();
  const wide = useMediaQuery(COLUMNS_QUERY);
  const phone = usePhone();
  const started = useRef(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const { audit, item } = data;
  const done = item.label !== null;
  const back = reviewPath(project, audit.id);
  const step = audit.labelled + (done ? 0 : 1);
  const label = useCallback(
    (value: JudgeLabel) => {
      if (done || busy || !ready) return;
      setBusy(true);
      setError(null);
      api.labelJudgeAuditItem(audit.id, item.position, value, Date.now() - started.current).then(
        (res) => {
          setStatus(`Recorded: ${labelName(value)}.`);
          navigate(res.next === null ? `${back}#audit-results` : reviewPath(project, audit.id, res.next));
        },
        (err: unknown) => {
          setBusy(false);
          setError(err instanceof Error ? err.message : String(err));
        },
      );
    },
    [done, busy, ready, audit.id, item.position, navigate, back, project],
  );
  const skip = useCallback(() => {
    if (!ready) return;
    void api.judgeAuditNext(audit.id, item.position).then((res) => navigate(res.item && res.item.position !== item.position ? reviewPath(project, audit.id, res.item.position) : back));
  }, [ready, audit.id, item.position, navigate, project, back]);
  useShortcuts({ "tab.1": () => label("yes"), "tab.2": () => label("no"), "tab.3": () => label("cant_tell"), "sample.next": skip });
  useEffect(() => {
    started.current = Date.now();
  }, [item.position]);
  const question = (
    <div className={`audit-ask${wide ? " audit-ask-side" : " audit-ask-footer"}`} role="region" aria-label="Your label">
      <p className="audit-ask-question" id="audit-ask-question">
        {audit.question}
      </p>
      <p className="small muted">
        About <span className="mono audit-target">{item.target}</span>
      </p>
      {done ? (
        <p className="small">
          You answered <strong>{labelName(item.label)}</strong>.
        </p>
      ) : null}
      <div className="audit-ask-buttons" role="group" aria-labelledby="audit-ask-question">
        {LABELS.map((l) => (
          <Button key={l.value} variant="secondary" disabled={done || busy || !ready} onClick={() => label(l.value)} aria-keyshortcuts={l.key}>
            {l.label}
            <Kbd className="audit-kbd">{l.key}</Kbd>
          </Button>
        ))}
      </div>
      {error ? (
        <p className="small field-error" role="alert">
          {error} Press the button again to retry.
        </p>
      ) : null}
      <p className="sr-only" role="status">
        {status}
      </p>
      {!phone ? (
        <div className="audit-ask-more">
          <Button size="sm" variant="ghost" onClick={skip} aria-keyshortcuts="e">
            {done ? "Next item" : "Skip"} <Kbd className="audit-kbd">e</Kbd>
          </Button>
          <Button size="sm" variant="ghost" onClick={stop}>
            Stop and see my labels
          </Button>
        </div>
      ) : null}
    </div>
  );
  const blind: BlindFrame = useMemo(() => ({ aside: question }), [question]);
  return (
    <>
      <ItemHead
        project={project}
        stop={stop}
        step={step}
        total={audit.total}
        more={
          phone ? (
            <OverflowMenu
              label="More audit actions"
              items={[
                { label: done ? "Next item" : "Skip this item", icon: "chevron-right", onSelect: skip },
                { label: "Stop and see my labels", icon: "x", onSelect: stop },
              ]}
            />
          ) : undefined
        }
      />
      <div className="page sample-page blind-page">
        {done ? (
          <Callout tone="info" role="status" className="blind-done">
            You have labelled this item. <ScopedLink to={back}>Back to the audit</ScopedLink>
          </Callout>
        ) : null}
        <TranscriptTab sample={data.sample} blind={blind} />
        {!wide ? question : null}
      </div>
    </>
  );
}
