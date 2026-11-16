// The run page's aside (docs/specs/18 §2.1, "Aside"): the study door, Needs a look, the run's findings (spec 17's
// Veil in their place on a study's audit run while its viewer reviews it blind), the reports it made (spec 16's shelf) and the newest
// thread. On a share link, which has no side panel, it also holds the Details sections as closed disclosures
// (the link's comments go under the tab panel, RunPage's `SharedComments`). Wide screens draw it beside the tab
// panel; narrow ones above the tab row, its sections side by side when there is room; phones split it around the
// tab panel (`part`).
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type Finding, type RunDetail, type StudySummary, type ThreadSummary } from "../../api";
import { useBlindClick } from "../../components/BlindReview";
import { Details } from "../../components/panel/Details";
import { ReportsShelf, useReportsShelf } from "../../components/reports/ReportsShelf";
import { Avatar, cx, Satellite, usePhone } from "../../components/ui";
import { useAsync, useShare } from "../../hooks";
import { turnSatellite } from "../../lib/agents";
import { blindReviewPath } from "../../lib/blind";
import { formatDate, plural, timeAgo } from "../../lib/format";
import { toPlainText } from "../../lib/markdown";
import { shelfHeading } from "../../lib/reports";
import { pickThreadCard, studyDoor } from "../../lib/runAside";
import { openPanel, type DetailsSection, type PanelTab } from "../../lib/sidePanel";
import { threadKey } from "../../lib/threads";
import { asideFindings, FindingText } from "./RunDetails";
import { NeedsLook } from "./NeedsLook";

/** A share link's Details disclosure opened in place and scrolled to (there is no side panel there). */
export function revealDisclosure(id: string, inner?: string): void {
  const section = document.getElementById(id);
  if (section instanceof HTMLDetailsElement) section.open = true;
  (inner ? document.getElementById(inner) : section)?.scrollIntoView({ block: "start" });
}

/** Where a section id opens: the side panel's Details on a members' page, the disclosure in place on a share link. */
function useOpenDetails(): (tab: PanelTab, id: string) => void {
  const share = useShare();
  return (tab, id) => (share ? revealDisclosure(id) : openPanel(tab, id));
}

/** One line: the study's name and `Review them blind`, while the viewer may still review it blind (Principle 4);
 * the link starts blind review before it opens. */
function StudyDoor({ run }: { run: RunDetail }) {
  const study = run.study!;
  const start = useBlindClick(study.slug);
  return (
    <p className="run-study-door">
      <Link to={`/studies/${encodeURIComponent(study.slug)}`} className="run-study-name">
        {study.name}
      </Link>
      <Link to={blindReviewPath(study.slug)} className="run-study-blind" onClick={start}>
        Review them blind
      </Link>
    </p>
  );
}

/** A finding's body clamped to three lines on phones, with `more` and `less` when it is longer. */
function Clamped({ finding, id }: { finding: Finding; id: string }) {
  const phone = usePhone();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const body = ref.current?.querySelector<HTMLElement>(".finding-body");
    setLong(Boolean(phone && body && (open || body.scrollHeight > body.clientHeight + 1)));
  }, [phone, open, finding.body]);
  return (
    <div ref={ref} className={cx("finding-clamp", phone && !open && "is-clamped")}>
      <FindingText
        finding={finding}
        id={id}
        clamp={
          long ? (
            <button type="button" className="link-button finding-more" onClick={() => setOpen(!open)} aria-expanded={open}>
              {open ? "less" : "more"}
            </button>
          ) : null
        }
      />
    </div>
  );
}

/** The run's findings, with their byline: from the run's files. `veil` takes their place while veiled. */
function RunFindings({ run, veil }: { run: RunDetail; veil: ReactNode | null }) {
  const openDetails = useOpenDetails();
  const findings = run.findings ?? [];
  const shown = asideFindings(findings);
  if (!veil && !findings.length) return null;
  const more = findings.length - shown.length;
  return (
    <section className="run-findings" aria-labelledby="run-findings-title">
      <h2 id="run-findings-title" className="aside-title">
        {veil ? "Findings · from the run's files" : findings.length === 1 ? "Finding · from the run's files" : `Findings · ${findings.length} · from the run's files`}
      </h2>
      {veil ?? (
        <>
          {shown.map((i) => (
            <Clamped key={i} finding={findings[i]!} id={`finding-${i}`} />
          ))}
          {more > 0 ? (
            <button type="button" className="link-button run-findings-more" onClick={() => openDetails("details", "run-findings")}>
              +{more} more in Details
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Spec 16's shelf of what the run made: three cards, then `All <n>` to the Files tab. */
function RunShelf({ run }: { run: RunDetail }) {
  const shelf = useReportsShelf({ run: run.slug }, 3);
  return <ReportsShelf density="cards" heading={shelfHeading("run")} limit={3} items={shelf?.items} total={shelf?.total} allHref="?tab=files" />;
}

function authorOf(t: ThreadSummary): { name: string; avatar: ReactNode } {
  const a = t.first.author;
  if (a.kind === "agent") return { name: a.display_name, avatar: <Avatar kind="agent" handle={a.handle} name={a.display_name} src={a.avatar_url} size={20} /> };
  return { name: a.login, avatar: <Avatar kind="user" login={a.login} src={a.avatar_url} size={20} /> };
}

/** The newest open thread (the one that mentions the viewer first), as a card that opens it in the panel. */
function ThreadCard({ slug }: { slug: string }) {
  const [params] = useSearchParams();
  const list = useAsync(() => api.threads({ run: slug, status: "open" }), [slug]);
  const thread = list.data ? pickThreadCard(list.data.items) : null;
  if (!thread) return null;
  const key = threadKey(thread);
  const href = new URLSearchParams(params);
  href.set("panel", "threads");
  href.set("thread", key);
  const open = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    openPanel("threads", key);
  };
  const { name, avatar } = authorOf(thread);
  const live = thread.live[0];
  const replies = Math.max(0, thread.comments - 1);
  return (
    <a className="run-thread-card" href={`?${href.toString()}`} onClick={open}>
      <span className="thread-card-by">
        {avatar}
        <span className="thread-card-name">{name}</span>
        <span className="muted" title={formatDate(thread.first.created_at)}>
          · {timeAgo(thread.first.created_at)}
        </span>
      </span>
      <span className="thread-card-on muted">on {thread.label}</span>
      <span className="thread-card-excerpt">{toPlainText(thread.first.body)}</span>
      <span className="thread-card-open">
        {live ? (
          <Satellite state={turnSatellite(live.status)} avatarSize={20}>
            <Avatar kind="agent" handle={live.handle} name={live.display_name} size={20} />
          </Satellite>
        ) : null}
        <span>
          Open the thread · {plural(replies, "reply", "replies")} · {timeAgo(thread.last_at)}
        </span>
      </span>
    </a>
  );
}

export interface RunAsideProps {
  run: RunDetail;
  /** `all` (wide and narrow), or on phones `look` (Needs a look, before the tab row) and `rest` (after the panel). */
  part: "all" | "look" | "rest";
  /** The project's studies list (a study's audit run, members): undefined while it loads. */
  studies: StudySummary[] | null | undefined;
  /** The Findings section's state (`lib/runAside.ts` findingsState) and the veil that takes its place. */
  findings: "open" | "wait" | "veiled";
  veil: ReactNode | null;
  rulesHref: string | null;
  /** A share link's Details sections, shown inline as closed disclosures. */
  details?: DetailsSection[];
  /** The narrow layout: the sections in a wrapping flow above the tab row. */
  flow?: boolean;
}

export function RunAside({ run, part, studies, findings, veil, rulesHref, details, flow = false }: RunAsideProps) {
  const share = useShare();
  const openDetails = useOpenDetails();
  const ready = run.status === "ready";
  const look = part !== "rest";
  const rest = part !== "look";
  const door = !share && studyDoor(run, studies);
  const sections = [
    look && door ? <StudyDoor key="door" run={run} /> : null,
    look ? <NeedsLook key="look" run={run} rulesHref={rulesHref} onWarnings={openDetails} /> : null,
    rest && findings !== "wait" ? <RunFindings key="findings" run={run} veil={findings === "veiled" ? veil : null} /> : null,
    rest && ready && (!share || share.info.include_files) ? <RunShelf key="shelf" run={run} /> : null,
    rest && !share ? <ThreadCard key="thread" slug={run.slug} /> : null,
    rest && details?.length ? (
      <div key="details" className="details-run">
        <Details sections={details} />
      </div>
    ) : null,
  ].filter(Boolean);
  if (!sections.length) return null;
  return (
    <aside className={cx("run-aside", flow && "is-flow", part !== "all" && `run-aside-${part}`)} aria-label="About this run">
      {sections}
    </aside>
  );
}
