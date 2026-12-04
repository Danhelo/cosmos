import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  Position,
  ReactFlow,
  Controls,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "../../styles/vendor/xyflow.css";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ScopedLink, useInScope } from "../../components/ScopedLink";
import { useProjectTags } from "../../components/Highlights";
import { TargetTags, useTags } from "../../components/Tags";
import { useShare } from "../../hooks";
import { byTarget, targetKey } from "../../lib/tags";
import type { BranchSummary, SampleDetail } from "../../api";
import { BRANCH_STATUS_LABEL, BranchStatusBadge, branchStatusLabel } from "../../components/Badges";
import { Button, ButtonLink, cx, EmptyState, usePhone } from "../../components/ui";
import { branchHref } from "../../lib/links";
import { edgeLabel, layoutTree, TREE_GAP_X, TREE_NODE_W, treeFitsAcross } from "../../lib/tree";
import { Term } from "../../components/Term";

const NODE_W = TREE_NODE_W;
const NODE_H = 76;
const GAP_X = TREE_GAP_X;
const GAP_Y = 34;
const GAP_V = 90;

type BranchNodeData = { branch: BranchSummary; selected: boolean; vertical: boolean; onToggle: (key: string) => void };
type BranchNodeType = Node<BranchNodeData, "branch">;
type ForkEdgeType = Edge<{ short: string; full: string }, "fork">;

function BranchNode({ data }: NodeProps<BranchNodeType>) {
  const { branch, selected, vertical, onToggle } = data;
  const adopted = branch.status === "completed";
  return (
    <div className={cx("flow-node", `status-${branch.status ?? "unknown"}`, adopted && "flow-adopted", selected && "flow-selected")} title="Open this branch's transcript">
      <Handle type="target" position={vertical ? Position.Top : Position.Left} isConnectable={false} />
      <div className="flow-node-head">
        <span className="mono">{branch.key}</span>
        <label className="flow-select nodrag" onClick={(e) => e.stopPropagation()} title="Select for diff">
          <input type="checkbox" checked={selected} onChange={() => onToggle(branch.key)} aria-label={`Select ${branch.key} for diff`} />
        </label>
      </div>
      <div className="flow-node-body small">
        {/* the adopted branch reads as the branch path's current node does: a --fg dot and "adopted" */}
        <span className={cx("dot", adopted ? "flow-dot-adopted" : `status-dot-${branch.status ?? "unknown"}`)} aria-hidden="true" />
        <span className="flow-node-status">{adopted ? "adopted" : branchStatusLabel(branch.status)}</span>
        <span className="flow-node-rev">· {branch.revisions} rev</span>
      </div>
      <Handle type="source" position={vertical ? Position.Bottom : Position.Right} isConnectable={false} />
    </div>
  );
}

function ForkEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps<ForkEdgeType>) {
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 10 });
  return (
    <>
      <BaseEdge id={id} path={path} className="flow-edge" />
      {data ? (
        <EdgeLabelRenderer>
          <div className="flow-edge-label nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY - 14}px)` }} title={data.full}>
            {data.short}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const nodeTypes = { branch: BranchNode };
const edgeTypes = { fork: ForkEdge };

/** A branch's whole fork reason (the edge's tooltip has it too). On phones it folds to two lines, with a
 * button to open it when it is long enough to need one. */
function ForkReason({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span className={`fork-text${open ? " fork-open" : ""}`}>{text}</span>
      {text.length > FORK_FOLD ? (
        <button type="button" className="link-button show-sm fork-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </>
  );
}

/** About two lines of a phone's fork cell. */
const FORK_FOLD = 80;

export function BranchesTab({ sample }: { sample: SampleDetail }) {
  const navigate = useNavigate();
  // on a shared page, only what the link shows has an Open or a Diff
  const inScope = useInScope();
  // each branch's tags (the sample's in one request); a shared page shows none
  const share = useShare();
  const project = share ? undefined : sample.project;
  const tags = useTags(project ? { sample: sample.id } : null);
  const vocabulary = useProjectTags(project);
  const tagged = useMemo(() => byTarget(tags.data ?? []), [tags.data]);
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (key: string) => setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key].slice(-2)));

  const phone = usePhone();
  const branches = sample.branches;
  // the pane's width: a tree too deep to read across it (the side panel open beside it) is drawn top to bottom
  const paneRef = useRef<HTMLDivElement>(null);
  const [paneWidth, setPaneWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    setPaneWidth(pane.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setPaneWidth(pane.clientWidth));
    observer.observe(pane);
    return () => observer.disconnect();
  }, [sample.branches.length]);
  // DOM (and so Tab) order follows branch index, not the layout's post-order.
  const positions = useMemo(() => {
    const index = new Map(branches.map((b) => [b.key, b.index]));
    return [...layoutTree(branches)].sort((x, y) => (index.get(x.key) ?? 0) - (index.get(y.key) ?? 0));
  }, [branches]);
  const leaves = Math.max(1, ...positions.map((p) => p.slot + 1));
  const depth = Math.max(1, ...positions.map((p) => p.depth + 1));
  const vertical = phone || (paneWidth !== null && !treeFitsAcross(paneWidth, depth));
  const open = (key: string) => navigate(`/samples/${sample.id}?branch=${encodeURIComponent(key)}`);
  // React Flow focuses the node wrapper (which carries data-id), so Enter / Space are handled here.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement;
    if (!target.classList.contains("react-flow__node")) return;
    const key = target.getAttribute("data-id");
    if (!key) return;
    event.preventDefault();
    open(key);
  };
  const nodes: BranchNodeType[] = useMemo(
    () =>
      positions.map((p) => ({
        id: p.key,
        type: "branch",
        position: vertical ? { x: p.slot * (NODE_W + GAP_Y), y: p.depth * (NODE_H + GAP_V) } : { x: p.depth * (NODE_W + GAP_X), y: p.slot * (NODE_H + GAP_Y) },
        data: { branch: branches.find((b) => b.key === p.key)!, selected: selected.includes(p.key), vertical, onToggle: toggle },
        draggable: false,
        connectable: false,
      })),
    [positions, branches, selected, vertical],
  );
  const edges: ForkEdgeType[] = useMemo(
    () =>
      branches
        .filter((b) => b.parent && branches.some((p) => p.key === b.parent))
        .map((b) => ({ id: `${b.parent}->${b.key}`, source: b.parent!, target: b.key, type: "fork", data: edgeLabel(b, 28) })),
    [branches],
  );

  if (!branches.length) return <EmptyState drawing="first" title="No branches recorded" />;
  // the canvas fits the tree: from 160px (one row of branches) to 420px, beyond which fitView scales it down
  const height = Math.min(420, Math.max(160, vertical ? depth * (NODE_H + GAP_V) : leaves * (NODE_H + GAP_Y) + 48));
  const pair = [...selected].sort((a, b) => (branches.find((x) => x.key === a)?.index ?? 0) - (branches.find((x) => x.key === b)?.index ?? 0));
  const diffWith = (a: string, b: string) => `/samples/${sample.id}?tab=diff&a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`;
  // a branch against the one it forked from, where that is here and inside what the page may link
  const parentDiff = (b: BranchSummary) => (b.parent && branches.some((p) => p.key === b.parent) && inScope(diffWith(b.parent, b.key)) ? diffWith(b.parent, b.key) : null);
  const diffHref = pair.length === 2 ? `/samples/${sample.id}?tab=diff&a=${encodeURIComponent(pair[0]!)}&b=${encodeURIComponent(pair[1]!)}` : null;

  return (
    <div className="branches" ref={paneRef}>
      <div className="toolbar branches-bar">
        {selected.length ? (
          <>
            <span className="small branches-picked">
              <span className="muted">Selected</span> <span className="mono">{selected.join(", ")}</span>
            </span>
            <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
              Clear
            </Button>
          </>
        ) : null}
        <span className="push" />
        <Button variant="primary" size="sm" disabled={!diffHref} onClick={() => diffHref && navigate(diffHref)} title={pair.length === 2 ? `Diff ${pair[0]} with ${pair[1]}` : undefined}>
          Show diff
        </Button>
      </div>
      <div className="flow-wrap" style={{ height }} onKeyDown={onKeyDown}>
        <ReactFlow
          key={vertical ? "vertical" : "horizontal"}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.1, maxZoom: 1 }}
          minZoom={0.3}
          maxZoom={1.5}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          // the edges do nothing: out of the tab order (each was an invisible 0x0 stop)
          edgesFocusable={false}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_, node) => open(node.id)}
        >
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
      </div>
      <div className="flow-legend small" aria-label="Branch status colours">
        {(Object.keys(BRANCH_STATUS_LABEL) as (keyof typeof BRANCH_STATUS_LABEL)[]).map((s) => (
          <span key={s}>
            <span className={cx("dot", s === "completed" ? "flow-dot-adopted" : `status-dot-${s}`)} aria-hidden="true" /> {s === "completed" ? <Term id="adopted" /> : s === "error" ? BRANCH_STATUS_LABEL[s] : <Term id={s.replace(/_/g, "-")}>{BRANCH_STATUS_LABEL[s]}</Term>}
          </span>
        ))}
      </div>
      <div className="table-wrap">
        {/* on phones each row is a card: the branch, its status and Diff with parent on one line, the fork
            reason under them in two lines (Show all opens it) */}
        <table className="table branch-table">
          <caption className="sr-only">Branches</caption>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Select</span>
              </th>
              <th scope="col">Branch</th>
              <th scope="col">Status</th>
              <th scope="col" className="hide-sm">
                Parent
              </th>
              <th scope="col">Fork</th>
              <th scope="col" className="num hide-sm">
                Rev
              </th>
              <th scope="col" className="num hide-sm">
                Msgs
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {[...branches]
              .sort((a, b) => a.index - b.index)
              .map((b) => (
                <tr key={b.key} className={selected.includes(b.key) ? "row-selected" : ""}>
                  <td className="branch-check-cell">
                    <label className="branch-check">
                      <input type="checkbox" checked={selected.includes(b.key)} onChange={() => toggle(b.key)} aria-label={`Select ${b.key} for diff`} />
                    </label>
                  </td>
                  <td className="branch-cell-name">
                    <ScopedLink to={`/samples/${sample.id}?branch=${encodeURIComponent(b.key)}`} className="mono nowrap branch-name-link">
                      {b.key}
                    </ScopedLink>
                    {project ? (
                      <TargetTags
                        project={project}
                        targetType="branch"
                        targetId={`${sample.id}:${b.key}`}
                        tags={tagged.get(targetKey("branch", `${sample.id}:${b.key}`)) ?? []}
                        vocabulary={vocabulary.data}
                        label={b.key}
                        className="branch-tags"
                      />
                    ) : null}
                  </td>
                  <td className="branch-cell-status">
                    <BranchStatusBadge status={b.status} adopted />
                    {b.reason ? <div className="muted small">{b.reason}</div> : null}
                  </td>
                  <td className="mono small nowrap hide-sm">{b.parent ?? "–"}</td>
                  {/* the whole fork reason, as the edge's tooltip has it */}
                  <td className="small fork-cell">{b.parent ? <ForkReason text={edgeLabel(b).full} /> : <span className="muted">root</span>}</td>
                  <td className="num hide-sm">{b.revisions}</td>
                  <td className="num hide-sm">{b.messages}</td>
                  <td className="row-actions branch-actions">
                    {/* phones: the branch's name is its Open */}
                    {inScope(branchHref(sample.id, b.key)) ? (
                      <ButtonLink variant="ghost" size="sm" to={branchHref(sample.id, b.key)} aria-label={`Open ${b.key}`} className="branch-open">
                        Open
                      </ButtonLink>
                    ) : null}
                    {parentDiff(b) ? (
                      <ButtonLink variant="ghost" size="sm" to={parentDiff(b)!} title={`Diff ${b.key} with ${b.parent}`}>
                        Diff with parent
                      </ButtonLink>
                    ) : null}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
