import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type MutableRefObject, type ReactNode } from "react";
import type { GridSettings, HealthLevel, RunLayout, SampleSummary } from "../../api";
import { ScopedLink } from "../../components/ScopedLink";
import { StarMark } from "../../components/Stars";
import { EmptyState, usePhone } from "../../components/ui";
import { chipNames, type GridChoice } from "../../lib/adapters";
import { plural, truncate } from "../../lib/format";
import { gridLayout, sampleGrid, starFacts, type GridColour, type SampleGridModel } from "../../lib/grid";
import { queueHref } from "../../lib/health";
import { useLiveSlot } from "../../lib/live";
import { liveStarStatus, type LiveRunLike } from "../../lib/liveRun";
import { routeLoads } from "../../lib/loading";
import { arrivalBucket, density, moveFocus, stackedLayout, starMark, starName, starStep, type ScoredBy } from "../../lib/stars";
import { carriesLabel } from "../../lib/tags";
import { breakable } from "../../lib/wrap";

/** Two samples picked on the grid to compare. */
export interface StarPick {
  selected: number[];
  toggle: (id: number) => void;
}

export interface StarGridProps {
  samples: SampleSummary[];
  layout?: RunLayout;
  grid?: GridSettings | null;
  choice: GridChoice;
  /** The health level the grid shows (`?health=`). */
  level: HealthLevel | null;
  /** The grid is narrowed to a cell: a sample that is not clean opens in its level's queue. */
  narrowed: boolean;
  pick?: StarPick;
  colour: GridColour | null;
  scored: ScoredBy | null;
  /** The tag the grid is filtered by. */
  tag: string | null;
  /** The sample last opened from this run in this tab (`readLastSample`): the selected star. */
  selected: number | null;
  /** True until the run's stars have come out once on this page visit; the grid sets it to false. */
  arrival?: MutableRefObject<boolean>;
  /** The facts of the hovered or focused star, or null when none is (`useGridReadout`). */
  onReadout?: (facts: string | null) => void;
  /** The run, for its provisional samples' stars: running in aurora only while it streams (`liveStarStatus`). */
  run?: LiveRunLike;
}

/** How long the arrival classes stay on: the stagger's eight steps and the fade, with room to spare. */
const ARRIVAL_MS = 400;

/**
 * The run's samples as a constellation (docs/specs/18, 2.1): a table of scenario × condition (or the run's own
 * axes) whose cells hold the samples as stars, a stacked list of the same on phones. One tab stop with the
 * arrow keys inside; a hovered or focused star's facts go to the readout; a row or column header's hover dims
 * the other stars. Nothing here re-renders on hover or focus: the readout, the tab stop and the dim are set on
 * the DOM.
 */
export function StarGrid(props: StarGridProps) {
  if (!props.samples.length) return <EmptyState drawing="first" title="No samples in this run" />;
  return <Constellation {...props} />;
}

function Constellation({ samples, layout, grid, choice, level, narrowed, pick, colour, scored, tag, selected, arrival, onReadout, run }: StarGridProps) {
  const phone = usePhone();
  const root = useRef<HTMLDivElement>(null);
  const model = sampleGrid(samples, layout, grid, choice);
  const shown = (s: SampleSummary) => !level || s.health?.level === level;
  const counts = gridLayout(model, shown);
  const total = counts.flat().reduce((a, b) => a + b, 0);
  const dense = phone ? "compact" : density(total, Math.max(0, ...counts.flat()));
  const generic = layout === "inspect" || layout === "single";
  const epochs = samples.some((s) => s.epoch > 1);
  const byHealth = colour === "health" || colour === null;
  const byId = new Map(samples.map((s) => [s.id, s]));
  const isShown = selected !== null && byId.has(selected) && shown(byId.get(selected)!);
  const live = useLiveSlot("star", isShown);

  // M3: the stars come out once per page visit, never again on a filter, a colouring, a poll or a tab
  const [arriving, setArriving] = useState(() => Boolean(arrival?.current));
  useEffect(() => {
    if (arrival) arrival.current = false;
    if (!arriving) return;
    const timer = window.setTimeout(() => setArriving(false), ARRIVAL_MS);
    return () => window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on the first render with stars
  }, []);

  // the one tab stop: the star last focused, else the selected one, else the first
  const current = useRef<number | null>(isShown ? selected : null);
  useLayoutEffect(() => {
    const items = [...(root.current?.querySelectorAll<HTMLElement>("[data-star]") ?? [])];
    const holder = items.find((el) => el.dataset.star === String(current.current)) ?? items[0];
    for (const el of items) el.tabIndex = el === holder ? 0 : -1;
  });

  // the readout: the star under the pointer, else the one with focus
  const hovered = useRef<string | null>(null);
  const focused = useRef<string | null>(null);
  const factsOf = (target: EventTarget | null): string | null => {
    const star = target instanceof Element ? target.closest<HTMLElement>("[data-sample]") : null;
    const s = star ? byId.get(Number(star.dataset.sample)) : undefined;
    return s ? starFacts(s, { generic, scored }) : null;
  };
  const tell = () => onReadout?.(hovered.current ?? focused.current);

  // M5: a row or column header's hover keeps its stars and dims the rest; a class on the table, no re-render
  const lit = useRef<HTMLElement[]>([]);
  const litBy = useRef<HTMLElement | null>(null);
  const unlight = () => {
    root.current?.querySelector(".grid-table")?.classList.remove("grid-dim");
    for (const el of lit.current) el.classList.remove("grid-lit");
    lit.current = [];
    litBy.current = null;
  };
  const light = (header: HTMLElement) => {
    const table = header.closest("table");
    if (!table) return;
    const cells = header.dataset.dimCol !== undefined ? [...table.querySelectorAll<HTMLElement>(`td[data-col="${header.dataset.dimCol}"]`)] : [...(header.closest("tr")?.querySelectorAll<HTMLElement>("td") ?? [])];
    unlight();
    for (const el of cells) el.classList.add("grid-lit");
    lit.current = cells;
    litBy.current = header;
    table.classList.add("grid-dim");
  };

  const onMouseOver = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const header = target.closest<HTMLElement>("th[data-dim-row], th[data-dim-col]");
    if (header && header !== litBy.current) light(header);
    else if (!header && litBy.current) unlight();
    const facts = factsOf(target);
    if (facts !== hovered.current) {
      hovered.current = facts;
      tell();
    }
  };
  const onMouseLeave = () => {
    unlight();
    hovered.current = null;
    tell();
  };
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const star = (event.target as Element).closest<HTMLElement>("[data-star]");
    if (!star) return;
    current.current = Number(star.dataset.star);
    for (const el of root.current?.querySelectorAll<HTMLElement>("[data-star]") ?? []) el.tabIndex = el === star ? 0 : -1;
    focused.current = factsOf(star);
    tell();
  };
  const onBlur = () => {
    focused.current = null;
    tell();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const star = event.target as HTMLElement;
    if (star.dataset.star === undefined || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const items = [...(root.current?.querySelectorAll<HTMLElement>("[data-star]") ?? [])];
    const to = moveFocus(phone ? stackedLayout(counts) : counts, items.indexOf(star), event.key);
    if (to === null) return;
    event.preventDefault();
    items[to]?.focus();
  };

  // reading order numbers each star, for its arrival bucket
  let index = 0;
  const stars = (row: string, col: string): ReactNode => {
    const list = model.cell(row, col).filter(shown);
    if (!list.length) return <span className="muted grid-none">–</span>;
    return list.map((s) => (
      <Star
        key={s.id}
        s={s}
        model={model}
        choice={choice}
        dense={dense}
        generic={generic}
        epochs={epochs}
        pick={pick}
        queue={level ?? (narrowed && s.health && s.health.level !== "clean" ? s.health.level : null)}
        colour={colour}
        scored={scored}
        tag={tag}
        selected={s.id === selected}
        status={run ? liveStarStatus(s.live_state, run) : s.live_state === "running" ? "running" : undefined}
        live={live}
        arrive={arriving ? arrivalBucket(index++, total) : null}
      />
    ));
  };
  const dirtyIn = (cell: SampleSummary[]) => byHealth && cell.some((s) => s.health?.level === "dirty");
  const rowDirty = (row: string) => model.cols.some((col) => dirtyIn(model.cell(row, col)));
  const caption = `${plural(total, "sample")} by ${model.axes.rows.label.toLowerCase()} and ${model.axes.cols.label.toLowerCase()}. Arrow keys move between samples; Enter opens one.`;
  const handlers = { onMouseOver, onMouseLeave, onFocus, onBlur, onKeyDown };

  if (phone) {
    return (
      <div ref={root} className={`grid-wrap grid-${dense}`} {...handlers}>
        <div className="grid-table grid-stacked">
          <p className="sr-only">{caption}</p>
          {model.rows.map((row) => (
            <section key={row} className="grid-stacked-row">
              <h3 className="mono">
                {rowDirty(row) ? <span className="level-star grid-worst" data-mark="dirty" aria-hidden="true" /> : null}
                {breakable(row)}
              </h3>
              <ul>
                {model.cols.map((col) => (
                  <li key={col} data-worst={dirtyIn(model.cell(row, col)) ? "dirty" : undefined}>
                    <span className="grid-stacked-col mono">{breakable(col)}</span>
                    <span className="grid-stars">
                      {dirtyIn(model.cell(row, col)) ? <span className="sr-only">This cell has a sample with a problem flag.</span> : null}
                      {stars(row, col)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div ref={root} className={`grid-wrap grid-${dense}`} {...handlers}>
      <table className="grid-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="grid-corner">
              {model.axes.rows.label} <span className="muted">×</span> {model.axes.cols.label}
            </th>
            {model.cols.map((col, ci) => (
              <th scope="col" key={col} data-dim-col={ci}>
                {breakable(col)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.rows.map((row) => (
            <tr key={row}>
              <th scope="row" className="mono" data-dim-row="">
                {rowDirty(row) ? <span className="level-star grid-worst" data-mark="dirty" aria-hidden="true" /> : null}
                {breakable(row)}
              </th>
              {model.cols.map((col, ci) => (
                <td key={col} data-col={ci} data-worst={dirtyIn(model.cell(row, col)) ? "dirty" : undefined}>
                  <div className="grid-stars">
                    {dirtyIn(model.cell(row, col)) ? <span className="sr-only">This cell has a sample with a problem flag.</span> : null}
                    {stars(row, col)}
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One sample: a link to it (a tick box in pick mode) holding its mark and, in the labelled density, its caption. */
function Star({ s, model, choice, dense, generic, epochs, pick, queue, colour, scored, tag, selected, status, live, arrive }: {
  s: SampleSummary;
  model: SampleGridModel;
  choice: GridChoice;
  dense: "labelled" | "compact";
  generic: boolean;
  epochs: boolean;
  pick?: StarPick;
  queue: HealthLevel | null;
  colour: GridColour | null;
  scored: ScoredBy | null;
  tag: string | null;
  selected: boolean;
  /** A provisional sample's live state: running in aurora (spec 21 §1), or not heard from in a run that stalled. */
  status: "running" | "quiet" | undefined;
  live: boolean;
  arrive: number | null;
}) {
  // with nothing else to colour by, the stars are health's (dim until the run's health is computed)
  const info = starMark(s, colour ?? "health", scored, status);
  const name = starName(s, { generic, scored, tag, status });
  const classes = `sample-star${info.error ? " star-error" : ""}${info.limit ? " star-limit" : ""}${selected ? " is-selected" : ""}${arrive !== null ? ` arrive-star arrive-d${arrive}` : ""}`;
  const mark = <StarMark mark={info.mark} step={starStep(s.branches)} className={selected ? "star-selected" : undefined} live={selected && live} />;
  const caption = dense === "labelled" ? <StarCaption s={s} status={status} names={model.axes.custom ? chipNames(s, model.axes, choice.factors) : []} generic={generic} epochs={epochs} value={info.mark === "value" ? info.value : undefined} tag={tag} /> : null;
  if (pick) {
    const checked = pick.selected.includes(s.id);
    return (
      <label className={`${classes} star-pick${checked ? " star-picked" : ""}`} title={name} data-sample={s.id} data-mark={info.mark}>
        <input type="checkbox" data-star={s.id} checked={checked} disabled={!checked && pick.selected.length >= 2} onChange={() => pick.toggle(s.id)} aria-label={starName(s, { generic, pick: true })} />
        {mark}
        {caption}
      </label>
    );
  }
  // with a level picked (or one cell shown, for a star that is not clean) the sample opens in its level's queue
  const to = queue && s.health?.level === queue ? queueHref(s.id, queue) : `/samples/${s.id}`;
  return (
    <ScopedLink to={to} className={classes} title={name} aria-label={name} data-star={s.id} data-sample={s.id} data-mark={info.mark}>
      {mark}
      {caption}
    </ScopedLink>
  );
}

/** The labelled density's caption: `e1` (or the sample id), then muted the ops, an error or limit, the value, the
 * other axes' names and where the filter's tag sits. */
function StarCaption({ s, status, names, generic, epochs, value, tag }: { s: SampleSummary; status?: "running" | "quiet"; names: string[]; generic: boolean; epochs: boolean; value?: string; tag: string | null }) {
  const { applied, rejected } = s.interventions;
  const extra: ReactNode[] = [];
  if (status === "running") extra.push(<span key="live">running</span>);
  else if (status === "quiet") extra.push(<span key="live">not heard from</span>);
  if (applied || rejected) extra.push(<span key="ops" className="num">{`${applied} / ${rejected}`}</span>);
  if (s.error) extra.push(<span key="err">error</span>);
  else if (s.limit_hit) extra.push(<span key="limit">{s.limit_hit.type} limit</span>);
  if (value !== undefined) extra.push(<span key="value" className="star-value mono">{value}</span>);
  if (names.length) extra.push(<span key="names" className="star-names mono">{truncate(names.join(" · "), 28)}</span>);
  if (tag && carriesLabel(s.tags ?? [], tag) === "inside") {
    extra.push(
      <span key="tag">
        #{truncate(tag, 16)}
        <span className="star-tag-where"> inside</span>
      </span>,
    );
  }
  return (
    <span className="star-label">
      {generic ? (
        <>
          <span className="mono">{truncate(s.sample_id, 18)}</span>
          {epochs ? <span className="mono"> e{s.epoch}</span> : null}
        </>
      ) : (
        <span className="mono">e{s.epoch}</span>
      )}
      {extra.length ? <span className="star-extra"> {extra.map((part, i) => [i ? " " : null, part])}</span> : null}
    </span>
  );
}

/** Still dim discs in the grid's place while the run or the project's grid settings load: a row of five per row
 * of the grid (three until the run is known), each as tall as the grid's; on phones the stacked list's shape, a
 * heading and a line per column for each row, so the sections under it stay put when the grid lands. */
export function GridSkeleton({ rows = 3, cols = 3 }: { rows?: number; cols?: number }) {
  useEffect(() => routeLoads.begin(), []);
  const phone = usePhone();
  if (phone) {
    return (
      <div className="grid-wrap grid-compact grid-skeleton-stacked" role="status" aria-live="polite">
        <span className="sr-only">Loading…</span>
        <div className="grid-table grid-stacked" aria-hidden="true">
          {Array.from({ length: rows }, (_, r) => (
            <section key={r} className="grid-stacked-row">
              <h3 className="mono">{"\u00a0"}</h3>
              <ul>
                {Array.from({ length: cols }, (_, c) => (
                  <li key={c}>
                    <span className="grid-stacked-col mono">{"\u00a0"}</span>
                    <span className="grid-stars">
                      <span className="grid-skeleton-star" />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="grid-skeleton" role="status" aria-live="polite">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="grid-skeleton-row" aria-hidden="true">
          {Array.from({ length: 5 }, (_, i) => (
            <span key={i} className="grid-skeleton-star" />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The grid's readout line (`GridReadout`) and the callback `StarGrid` tells it a star's facts with. */
export function useGridReadout(): { ref: MutableRefObject<HTMLSpanElement | null>; onReadout: (facts: string | null) => void } {
  const ref = useRef<HTMLSpanElement | null>(null);
  const onReadout = useCallback((facts: string | null) => {
    const line = ref.current;
    if (!line) return;
    const out = line.querySelector<HTMLElement>(".grid-legend-star");
    if (out) out.textContent = facts ?? "";
    line.classList.toggle("is-reading", facts !== null);
  }, []);
  return { ref, onReadout };
}

/**
 * The readout (`.grid-legend`): at rest the legend for the colouring (`children`); while a star is hovered or
 * focused that star's facts in its place, swapped at once. One line, never moving the layout. Hidden from
 * screen readers: each star's own name carries the same facts.
 */
export function GridReadout({ readout, children }: { readout: ReturnType<typeof useGridReadout>; children: ReactNode }) {
  return (
    <span ref={readout.ref} className="grid-legend" aria-hidden="true">
      <span className="grid-legend-rest">{children}</span>
      <span className="grid-legend-star" />
    </span>
  );
}
