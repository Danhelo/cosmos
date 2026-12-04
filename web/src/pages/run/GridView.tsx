import type { Measure } from "../../api";
import { useProjectTags } from "../../components/Highlights";
import { StarMark } from "../../components/Stars";
import { Field, Popover, Segmented, Select } from "../../components/ui";
import type { AxisKey, GridAxis } from "../../lib/adapters";
import { gridViewLabel, type GridColour } from "../../lib/grid";
import { Term } from "../../components/Term";

const COLOUR_LABEL: Record<GridColour, string> = { health: "Health", score: "Score", ops: "Ops" };

export interface GridViewProps {
  /** The colourings the run offers and the one in use (`?colour=`). */
  colours: GridColour[];
  colour: GridColour | null;
  onColour: (colour: GridColour) => void;
  /** Colour by score: the run's measures, whether samples have a headline score, the measure shown
   * (`?score=`), its agents and the one shown (`?target=`). */
  measures: Measure[];
  headline: boolean;
  measure: string | null;
  onMeasure: (measure: string | null) => void;
  targets: string[];
  target: string | null;
  onTarget: (target: string) => void;
  /** Rows and Columns, on a run with factors (`?grid_rows=`, `?grid_cols=`). */
  axes: { rows: GridAxis; cols: GridAxis } | null;
  axisOptions: GridAxis[];
  onAxis: (which: "rows" | "cols", key: AxisKey) => void;
  /** The project whose tags filter the samples (`?tag=`); null on a share link, which has no tag filter. */
  project: string | null;
  tag: string | null;
  onTag: (tag: string | null) => void;
  /** The measure and agent whose values colour the stars, for the button's label. */
  scored: { measure: string; target: string } | null;
}

/**
 * The grid view button at the right of the run's tab row (docs/specs/18, 2.1): its label says what the stars
 * show, and its panel holds Colour by, the score pickers, the axes and the tag filter. Esc closes the panel and
 * focus goes back to the button.
 */
export function GridView({ colours, colour, onColour, measures, headline, measure, onMeasure, targets, target, onTarget, axes, axisOptions, onAxis, project, tag, onTag, scored }: GridViewProps) {
  const label = gridViewLabel(colour, scored);
  // nothing to pick (one colouring, no axes, no tag filter on a share link): the label alone, no empty panel
  if (!(colours.length > 1 && colour) && !(colour === "score" && measures.length) && !axes && !project) return <span className="grid-view grid-view-static">{label}</span>;
  return (
    <Popover label={label} className="grid-view" panelClassName="grid-view-panel">
      {() => (
        <div className="grid-view-body">
          {colours.length > 1 && colour ? (
            <div className="grid-view-row grid-colour">
              <span className="field-label" aria-hidden="true">
                Colour by
              </span>
              <Segmented label="Colour by" value={colour} onChange={onColour} options={colours.map((c) => ({ value: c, label: COLOUR_LABEL[c] }))} />
            </div>
          ) : null}
          {colour === "score" && measures.length ? (
            <>
              <Field label="Score shown" className="grid-view-row">
                {(id) => (
                  <Select id={id} size="sm" aria-label="Score shown" value={measure ?? ""} onChange={(e) => onMeasure(e.target.value || null)}>
                    {headline ? <option value="">Headline score</option> : null}
                    {measures.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.key}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {measure && targets.length ? (
                <Field label="Target agent" className="grid-view-row">
                  {(id) => (
                    <Select id={id} size="sm" aria-label="Target agent" value={target ?? ""} onChange={(e) => onTarget(e.target.value)}>
                      {targets.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              ) : null}
            </>
          ) : null}
          {axes
            ? (["rows", "cols"] as const).map((which) => (
                <Field key={which} label={which === "rows" ? "Rows" : "Columns"} className="grid-view-row">
                  {(id) => (
                    <Select id={id} size="sm" aria-label={which === "rows" ? "Grid rows" : "Grid columns"} value={axes[which].key} onChange={(e) => onAxis(which, e.target.value as AxisKey)}>
                      {axisOptions.map((o) => (
                        <option key={o.key} value={o.key}>
                          {o.label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              ))
            : null}
          {project ? <TagSelect project={project} value={tag} onChange={onTag} /> : null}
        </div>
      )}
    </Popover>
  );
}

/** The tag filter: "Any tag", then the project's tags (its vocabulary, then the others in use) with their counts. */
function TagSelect({ project, value, onChange }: { project: string; value: string | null; onChange: (tag: string | null) => void }) {
  const vocabulary = useProjectTags(project);
  const used = (vocabulary.data ?? []).filter((t) => t.tagged || t.defined);
  if (!used.length && !value) return null;
  return (
    <Field label="Tag" className="grid-view-row">
      {(id) => (
        <Select id={id} size="sm" aria-label="Filter samples by tag" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} className="grid-tag-select">
          <option value="">Any tag</option>
          {value && !used.some((t) => t.tag === value) ? <option value={value}>{value}</option> : null}
          {used.map((t) => (
            <option key={t.tag} value={t.tag}>
              {t.tag}
              {t.tagged ? ` (${t.tagged})` : ""}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

/**
 * The readout's text at rest: what the stars' colours, shapes, sizes and captions mean under the colouring in
 * use (docs/specs/18, 2.7). The legend's marks are the stars' own.
 */
export function GridLegend({ colour, generic, measure, target, values, branched = true }: { colour: GridColour | null; generic: boolean; measure: string | null; target: string | null; values: "loading" | "failed" | "ready"; /** A sample has more than one branch, so a star's size means something. */ branched?: boolean }) {
  if (colour === "score" && measure) {
    if (values === "failed") return <>The values could not be loaded.</>;
    if (values === "loading") return <>Loading the values…</>;
    if (!target) return <>No sample has a value of {measure}.</>;
    return (
      <>
        {measure} of {target}: <StarMark mark="pass" size="level" /> true · <StarMark mark="fail" size="level" /> false · – incomplete · otherwise its value
      </>
    );
  }
  if (colour === "score") {
    return (
      <>
        Score: <StarMark mark="pass" size="level" /> pass · <StarMark mark="fail" size="level" /> fail · otherwise its value
      </>
    );
  }
  if (colour === "ops") {
    return (
      <>
        Ops: <StarMark mark="rejected" size="level" /> a rejected op · <StarMark mark="applied" size="level" /> applied only · <StarMark mark="none" size="level" /> none · caption: applied / rejected
      </>
    );
  }
  return (
    <>
      <Term id="health-flag">Health</Term>: <StarMark mark="clean" size="level" /> unflagged · <StarMark mark="notice" size="level" /> warning · <StarMark mark="dirty" size="level" /> problem ·{" "}
      {branched ? (
        <>
          size: <Term id="branch">branches</Term> ·{" "}
        </>
      ) : null}
      caption: {generic ? "sample id, " : ""}
      <Term id="epoch">epoch</Term>
      {generic ? null : (
        <>
          , <Term id="ops-applied-rejected">ops applied / rejected</Term>
        </>
      )}
    </>
  );
}
