import { useState } from "react";
import type { Panel, SampleDetail } from "../../api";
import { JsonTree } from "../../components/JsonTree";
import { DisclosureIcon } from "../../components/ui";
import { ErrorBox } from "../../components/States";
import { useReader } from "../../hooks";
import { adapterLabel, metricGroups } from "../../lib/adapters";
import { panelView, type PanelTable } from "../../lib/panels";

/** Cells up to this long stay on one line (names, statuses); longer ones wrap. */
const SHORT = 24;

function TableView({ table }: { table: PanelTable }) {
  return (
    <div className="panel-table-wrap">
      <table className="panel-table">
        <caption>{table.caption}</caption>
        <thead>
          <tr>
            {table.columns.map((c) => (
              <th key={c.key} scope="col" className={c.numeric ? "num" : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.key} className={row.highlight ? "panel-row-mark" : undefined}>
              {row.cells.map((cell, i) => (
                <td key={table.columns[i]!.key} className={table.columns[i]!.numeric ? "num" : cell.length <= SHORT ? "nowrap" : undefined}>
                  {i === 0 ? <span className="mono">{cell}</span> : cell}
                  {i === 0 && row.highlight ? <span className="sr-only"> (marked)</span> : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.quiet.length ? <p className="panel-quiet small muted">None in any row: {table.quiet.join(", ")}</p> : null}
    </div>
  );
}

/** A framework panel's facts and tables, or its JSON when cosmos does not know its shape. */
export function PanelBody({ panel }: { panel: Panel }) {
  const view = panelView(panel);
  if (!view) return <JsonTree value={panel.data} />;
  return (
    <>
      {view.facts.length ? (
        <dl className="facts">
          {view.facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {view.tables.map((t) => (
        <TableView key={t.caption} table={t} />
      ))}
    </>
  );
}

/** One collapsible block per framework panel (swarm budget, swarm metrics, Orbit roster, ...). */
export function PanelBlocks({ panels, wide }: { panels: Panel[]; wide: boolean }) {
  return (
    <>
      {panels.map((panel, i) => (
        <details key={`${panel.key}-${wide}`} id={`panel-${panel.key}`} open={wide && i < 2} className="side-block panel-block">
          <summary>
            <DisclosureIcon />
            {panel.title || panel.key} <span className="badge adapter-badge">{adapterLabel(panel.adapter)}</span>
          </summary>
          <PanelBody panel={panel} />
        </details>
      ))}
    </>
  );
}

/** The sample's metrics, grouped by the adapter that derived them. */
export function MetricsBody({ metrics }: { metrics: SampleDetail["metrics"] }) {
  return (
    <>
      {metricGroups(metrics).map(([group, rows]) => (
        <div key={group} className="metric-group">
          {group ? <p className="metric-group-name">{adapterLabel(group)}</p> : null}
          <ul className="kv-list">
            {rows.map(([name, value]) => (
              <li key={name}>
                <span>{name}</span>
                <span className="mono small">{value}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

export function MetricsBlock({ metrics, wide }: { metrics: SampleDetail["metrics"]; wide: boolean }) {
  if (!metricGroups(metrics).length) return null;
  return (
    <details open={wide} key={`metrics-${wide}`} className="side-block">
      <summary>
        <DisclosureIcon />
        Metrics
      </summary>
      <MetricsBody metrics={metrics} />
    </details>
  );
}

type Loaded = { state: "loading" } | { state: "done"; value: unknown } | { state: "error"; error: Error };

/** The sample's Inspect store: its keys, each value fetched from the log on demand. */
export function StoreBody({ sample }: { sample: SampleDetail }) {
  const keys = sample.store_keys ?? [];
  const reader = useReader();
  const [values, setValues] = useState<Record<string, Loaded>>({});
  const load = async (key: string) => {
    setValues((v) => ({ ...v, [key]: { state: "loading" } }));
    try {
      const value = await reader.storeValue(sample.id, key);
      setValues((v) => ({ ...v, [key]: { state: "done", value } }));
    } catch (error) {
      setValues((v) => ({ ...v, [key]: { state: "error", error: error instanceof Error ? error : new Error(String(error)) } }));
    }
  };
  const hide = (key: string) =>
    setValues((v) => {
      const next = { ...v };
      delete next[key];
      return next;
    });
  return (
    <ul className="store-keys">
      {keys.map((key) => {
        const loaded = values[key];
        return (
          <li key={key}>
            <button type="button" className="store-key" aria-expanded={Boolean(loaded)} onClick={() => (loaded ? hide(key) : load(key))}>
              <DisclosureIcon /> <span className="mono">{key}</span>
            </button>
            {loaded?.state === "loading" ? <p className="muted small">Reading the log…</p> : null}
            {loaded?.state === "error" ? <ErrorBox error={loaded.error} title="Couldn't read this value." onRetry={() => load(key)} /> : null}
            {loaded?.state === "done" ? (
              <div className="store-value">
                <JsonTree value={loaded.value} />
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The store as a block of the share rail's Details. */
export function StoreBlock({ sample }: { sample: SampleDetail }) {
  const keys = sample.store_keys ?? [];
  if (!keys.length) return null;
  return (
    <details className="side-block store-block">
      <summary>
        <DisclosureIcon />
        Store ({keys.length})
      </summary>
      <StoreBody sample={sample} />
    </details>
  );
}
