// The reports shelf (docs/specs/16 §2.1): "Made by this run" or "Made by this audit", as cards (Home's study
// card, the run page's aside) or as a list (the rail of every report view). One link per item; the server
// orders the items and gives each its label and route. A shelf with nothing, or that failed to load, is not
// drawn.
import { useEffect, useMemo, useState } from "react";
import { reportReader, type ReportItem, type ReportShelf } from "../../api";
import { useShare } from "../../hooks";
import { monoTitle, shelfCut, shelfThumb } from "../../lib/reports";
import { breakable } from "../../lib/wrap";
import { ScopedLink } from "../ScopedLink";
import { cx, Skeleton } from "../ui";

export type ShelfSource = { run: string } | { study: string };

/**
 * A run's or a study's shelf, loaded once per run or study (through the share link on a shared page):
 * undefined while it loads, null when it failed (the error goes to the console and the shelf is not drawn).
 */
export function useReportsShelf(source: ShelfSource | null, limit?: number): ReportShelf | null | undefined {
  const share = useShare();
  const token = share?.token ?? null;
  const key = source ? ("run" in source ? `run:${source.run}` : `study:${source.study}`) : null;
  const [state, setState] = useState<{ key: string | null; shelf: ReportShelf | null | undefined }>({ key: null, shelf: undefined });
  useEffect(() => {
    if (!source || !key) return;
    let live = true;
    const reader = reportReader(token);
    const load = "run" in source ? reader.runReports(source.run, limit) : reader.studyReports(source.study, limit);
    load.then(
      (shelf) => live && setState({ key, shelf }),
      (error: unknown) => {
        console.error(error);
        if (live) setState({ key, shelf: null });
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the source is named by its key
  }, [key, token, limit]);
  return state.key === key ? state.shelf : undefined;
}

/** A card's still thumbnail: the text, figure or window glyph, or the image itself (never a counted rate). */
function Thumb({ item }: { item: ReportItem }) {
  const thumb = shelfThumb(item);
  if (thumb === "image" && item.file_url) {
    return (
      <span className="report-thumb report-thumb-image" aria-hidden="true">
        <img src={item.file_url} alt="" loading="lazy" />
      </span>
    );
  }
  if (thumb === "figure") {
    return (
      <span className="report-thumb report-thumb-figure" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </span>
    );
  }
  if (thumb === "window") {
    return (
      <span className="report-thumb report-thumb-window" aria-hidden="true">
        <span className="report-thumb-strip">
          <span />
          <span />
        </span>
        <span className="report-thumb-html">html</span>
      </span>
    );
  }
  return (
    <span className={cx("report-thumb", "report-thumb-text", item.kind === "page" && item.author.kind === "agent" && "report-thumb-agent")} aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

/** The label: a page's author in its colour (an agent in aurora, a person in --fg-2), the rest as given. */
function Label({ item }: { item: ReportItem }) {
  if (item.kind === "page" && (item.author.kind === "agent" || item.author.kind === "user")) {
    const name = item.author.kind === "agent" ? item.author.display_name : item.author.login;
    if (item.label.startsWith(`${name} · `)) {
      return (
        <span className="report-item-label">
          <span className={item.author.kind === "agent" ? "report-author-agent" : "report-author-person"}>{name}</span>
          {item.label.slice(name.length)}
        </span>
      );
    }
  }
  return <span className="report-item-label">{item.label}</span>;
}

function Title({ item }: { item: ReportItem }) {
  return <span className={cx("report-item-title", monoTitle(item) && "mono")}>{breakable(item.title)}</span>;
}

export function ReportsShelf({
  items,
  total,
  density,
  heading,
  limit,
  allHref,
  current,
  canAdd = false,
  addHref,
}: {
  /** Undefined while loading; null (it failed) or empty: the shelf is not drawn. */
  items: ReportItem[] | null | undefined;
  total?: number;
  density: "cards" | "list";
  /** `Made by this audit` or `Made by this run` (lib/reports `shelfHeading`). */
  heading: string;
  limit?: number;
  /** Where `All {n}` goes past `limit`: a study's Write-up tab, a run's Files tab. */
  allHref?: string;
  /** The route of the report being shown (the list density marks its row). */
  current?: string;
  /** Uploaders and admins of the project: `Add a page` after the list. */
  canAdd?: boolean;
  addHref?: string;
}) {
  const cut = useMemo(() => (items ? shelfCut(items, total ?? items.length, limit) : null), [items, total, limit]);
  if (items === null || (items && !items.length)) return null;
  return (
    <section className={cx("reports-shelf", density === "cards" ? "reports-shelf-cards" : "reports-shelf-list")}>
      <h2 className="reports-shelf-heading">{heading}</h2>
      {!cut ? (
        <Skeleton variant="rows" rows={3} />
      ) : (
        <div className="reports-shelf-items">
          {cut.shown.map((item) => {
            const here = current !== undefined && item.url === current;
            return (
              <ScopedLink key={item.page_id !== null ? `page:${item.page_id}` : `${item.run}:${item.path}`} to={item.url} className="report-item" aria-current={here ? "page" : undefined}>
                {density === "cards" ? (
                  <>
                    <Thumb item={item} />
                    <span className="report-item-text">
                      <Title item={item} />
                      <Label item={item} />
                    </span>
                  </>
                ) : (
                  <>
                    <Title item={item} />
                    <Label item={item} />
                  </>
                )}
              </ScopedLink>
            );
          })}
        </div>
      )}
      {cut?.more !== null && cut?.more !== undefined && allHref ? (
        <ScopedLink to={allHref} className="reports-shelf-all">
          All <span className="num">{cut.more}</span>
        </ScopedLink>
      ) : null}
      {density === "list" && canAdd && addHref ? (
        <ScopedLink to={addHref} className="reports-shelf-add">
          Add a page
        </ScopedLink>
      ) : null}
    </section>
  );
}
