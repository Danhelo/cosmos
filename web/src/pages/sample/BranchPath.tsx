// The branch path over the transcript (docs/specs/18 §2.2 "Branch path"): the branches from the root to the one
// being read as nodes on a line, its first children after it, "All <n> branches" (a menu of every branch), the
// fork line (where it forked and the auditor's reason, in its words) and the branch's counts.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { BranchSummary } from "../../api";
import { branchStatusLabel } from "../../components/Badges";
import { ScopedLink, useInScope } from "../../components/ScopedLink";
import { Icon, Menu, Popover, type MenuEntry } from "../../components/ui";
import { ancestorPath, childrenTail, foldPath } from "../../lib/branchPath";
import type { MessageRange } from "../../lib/ranges";

/** The status after the current branch's key: `adopted` for the branch the run kept, else its status in words. */
function statusWord(status: BranchSummary["status"]): { text: string; adopted: boolean } {
  return status === "completed" ? { text: "adopted", adopted: true } : { text: branchStatusLabel(status), adopted: false };
}

/** The fork line: where the branch forked and the auditor's reason, then how it ended and the shared range, in one
 * paragraph clamped to two lines (phones: one) with more / less when it is longer. Keyed by the branch: the
 * observer measures it again whenever its width changes. */
function ForkLine({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!el.classList.contains("is-open")) setLong(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="branch-fork">
      <p ref={ref} className={`branch-fork-reason${open ? " is-open" : ""}`}>
        {children}
      </p>
      {long || open ? (
        <button type="button" className="link-button branch-fork-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "less" : "more"}
        </button>
      ) : null}
    </div>
  );
}

export interface BranchPathProps {
  branches: BranchSummary[];
  /** The branch being read. */
  branch: BranchSummary;
  /** Where a branch's link goes (the sample's `?branch=`, or the blind frame's own). */
  branchTo: (key: string) => string;
  /** The Branches tab, for "<n> more" children; none in a blind frame. */
  branchesHref?: string;
  /** The range a share link shows on this branch. */
  sharedRange: MessageRange | null;
  /** The branch's counts (`p.branch-facts`); left out on phones. */
  facts: ReactNode;
}

export function BranchPath({ branches, branch, branchTo, branchesHref, sharedRange, facts }: BranchPathProps) {
  const inScope = useInScope();
  const [expanded, setExpanded] = useState(false);
  const several = branches.length > 1;
  const path = ancestorPath(branches, branch.key);
  const items = foldPath(path, expanded);
  const tail = childrenTail(branches, branch.key);
  const parent = branch.parent ? branches.find((b) => b.key === branch.parent) : undefined;
  const status = statusWord(branch.status);

  const link = (key: string, children: ReactNode) =>
    inScope(branchTo(key)) ? (
      <ScopedLink to={branchTo(key)} className="branch-node-link">
        {children}
      </ScopedLink>
    ) : (
      <span className="branch-node-link">{children}</span>
    );
  const sorted = [...branches].sort((a, b) => a.index - b.index);
  const menu: MenuEntry[] = sorted.map((b) => ({
    label: (
      <span className="branch-menu-row">
        <span className="mono">{b.key}</span>
        <span className="branch-menu-status">{statusWord(b.status).text}</span>
        {b.fork_revision !== null ? <span className="mono branch-menu-rev">r{b.fork_revision}</span> : null}
      </span>
    ),
    icon: b.key === branch.key ? "check" : undefined,
    to: b.key !== branch.key && inScope(branchTo(b.key)) ? branchTo(b.key) : undefined,
    disabled: b.key !== branch.key && !inScope(branchTo(b.key)),
  }));

  const forkLine = parent || several || branch.reason || sharedRange;
  return (
    <section className="branch-path" aria-label="Branches of this sample">
      {several ? (
        <div className="branch-line">
          <ol className="branch-nodes">
            {items.map((item, i) => {
              if (item.type === "fold") {
                return (
                  <li key="fold" className="branch-node branch-node-fold">
                    <span className="branch-edge" aria-hidden="true" />
                    <button type="button" className="branch-fold" aria-label="Show every branch on the path" title="Show every branch on the path" onClick={() => setExpanded(true)}>
                      …
                    </button>
                  </li>
                );
              }
              const b = item.branch;
              const current = b.key === branch.key;
              return (
                <li key={b.key} className={`branch-node${current ? " branch-node-current" : ""}`} aria-current={current ? "true" : undefined}>
                  {i > 0 ? <span className="branch-edge" aria-hidden="true" /> : null}
                  {current ? (
                    <span className="branch-node-pill">
                      <span className="branch-dot" aria-hidden="true" />
                      <span className="mono branch-node-key">{b.key}</span>
                      <span className={`branch-node-status${status.adopted ? " is-adopted" : ""}`}>{status.text}</span>
                    </span>
                  ) : (
                    link(
                      b.key,
                      <>
                        <span className="branch-dot" aria-hidden="true" />
                        <span className="mono branch-node-key">{b.key}</span>
                      </>,
                    )
                  )}
                </li>
              );
            })}
            {tail.shown.map((child, i) => (
              <li key={child.key} className="branch-node branch-node-child">
                <span className={`branch-edge${i === 0 ? " branch-edge-short" : ""}`} aria-hidden="true" />
                {link(
                  child.key,
                  <>
                    <span className="branch-dot" aria-hidden="true" />
                    <span className="mono branch-node-key">{child.key}</span>
                    {child.fork_revision !== null ? <span className="mono branch-node-rev">r{child.fork_revision}</span> : null}
                  </>,
                )}
              </li>
            ))}
            {tail.more ? (
              <li className="branch-node branch-node-child branch-node-more">
                <Icon name="git-branch" size={14} />
                {branchesHref ? <ScopedLink to={branchesHref}>{tail.more} more</ScopedLink> : <span>{tail.more} more</span>}
              </li>
            ) : null}
          </ol>
          <Popover label={`All ${branches.length} branches`} className="branch-menu-toggle" panelClassName="branch-menu-panel" menu placement="down-start">
            {(close) => <Menu items={menu} onClose={close} label="Branches" className="branch-menu" />}
          </Popover>
        </div>
      ) : null}
      {forkLine ? (
        <ForkLine key={branch.key}>
          {parent ? (
            <>
              Forked from{" "}
              <ScopedLink to={branchTo(parent.key)} className="mono">
                {parent.key}
              </ScopedLink>{" "}
              at <span className="mono">r{branch.fork_revision ?? "?"}</span>
              {branch.fork_reason ? (
                <>
                  {" · the auditor: "}
                  <span className="branch-fork-words">“{branch.fork_reason}”</span>
                </>
              ) : null}
            </>
          ) : several ? (
            "Root branch"
          ) : null}
          {branch.reason ? (
            <>
              {parent || several ? " · " : ""}
              ended: {branch.reason}
            </>
          ) : null}
          {sharedRange ? (
            <>
              {" "}
              <span className="badge range-badge">
                shared #{sharedRange.from}–#{sharedRange.to}
              </span>
            </>
          ) : null}
        </ForkLine>
      ) : null}
      {facts ? <p className="branch-facts">{facts}</p> : null}
    </section>
  );
}
