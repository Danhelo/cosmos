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
import { useMemo, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ScopedLink } from "../../components/ScopedLink";
import type { BranchSummary, SampleDetail } from "../../api";
import { BRANCH_STATUS_LABEL, BranchStatusBadge } from "../../components/Badges";
import { Empty } from "../../components/States";
import { useMediaQuery } from "../../hooks";
import { edgeLabel, layoutTree } from "../../lib/tree";

const NODE_W = 210;
const NODE_H = 76;
const GAP_X = 210;
const GAP_Y = 34;
const GAP_V = 90;

type BranchNodeData = { branch: BranchSummary; selected: boolean; vertical: boolean; onToggle: (key: string) => void };
type BranchNodeType = Node<BranchNodeData, "branch">;
type ForkEdgeType = Edge<{ short: string; full: string }, "fork">;

function BranchNode({ data }: NodeProps<BranchNodeType>) {
  const { branch, selected, vertical, onToggle } = data;
  return (
    <div className={`flow-node status-${branch.status ?? "unknown"}${selected ? " flow-selected" : ""}`} title="Open this branch's transcript">
      <Handle type="target" position={vertical ? Position.Top : Position.Left} isConnectable={false} />
      <div className="flow-node-head">
        <span className="mono">{branch.key}</span>
        <label className="flow-select nodrag" onClick={(e) => e.stopPropagation()} title="Select for diff">
          <input type="checkbox" checked={selected} onChange={() => onToggle(branch.key)} aria-label={`Select ${branch.key} for diff`} />
        </label>
      </div>
      <div className="flow-node-body small">
        <span className={`dot status-dot-${branch.status ?? "unknown"}`} aria-hidden="true" />
        {branch.status ? BRANCH_STATUS_LABEL[branch.status] : "running"}
        <span className="muted"> · {branch.revisions} rev</span>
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

export function BranchesTab({ sample }: { sample: SampleDetail }) {
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (key: string) => setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key].slice(-2)));

  const vertical = useMediaQuery("(max-width: 720px)");
  const branches = sample.branches;
  // DOM (and so Tab) order follows branch index, not the layout's post-order.
  const positions = useMemo(() => {
    const index = new Map(branches.map((b) => [b.key, b.index]));
    return [...layoutTree(branches)].sort((x, y) => (index.get(x.key) ?? 0) - (index.get(y.key) ?? 0));
  }, [branches]);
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

  if (!branches.length) return <Empty title="No branches recorded for this sample." />;
  const leaves = Math.max(1, ...positions.map((p) => p.slot + 1));
  const depth = Math.max(1, ...positions.map((p) => p.depth + 1));
  const height = vertical ? Math.min(640, Math.max(240, depth * (NODE_H + GAP_V))) : Math.min(560, Math.max(240, leaves * (NODE_H + GAP_Y) + 80));
  const pair = [...selected].sort((a, b) => (branches.find((x) => x.key === a)?.index ?? 0) - (branches.find((x) => x.key === b)?.index ?? 0));
  const diffHref = pair.length === 2 ? `/samples/${sample.id}?tab=diff&a=${encodeURIComponent(pair[0]!)}&b=${encodeURIComponent(pair[1]!)}` : null;

  return (
    <div className="branches">
      <div className="toolbar">
        <span className="small muted">Click a branch (or focus it and press Enter) to open its transcript. Tick two to compare them.</span>
        <span className="push" />
        <span className="small">{selected.length ? `Selected: ${selected.join(", ")}` : null}</span>
        {selected.length ? (
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setSelected([])}>
            Clear
          </button>
        ) : null}
        <button type="button" className="btn btn-primary btn-small" disabled={!diffHref} onClick={() => diffHref && navigate(diffHref)}>
          Diff{pair.length === 2 ? ` ${pair[0]} ↔ ${pair[1]}` : ""}
        </button>
      </div>
      <div className="flow-wrap" style={{ height }} onKeyDown={onKeyDown}>
        <ReactFlow
          key={vertical ? "vertical" : "horizontal"}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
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
            <span className={`dot status-dot-${s}`} aria-hidden="true" /> {BRANCH_STATUS_LABEL[s]}
          </span>
        ))}
      </div>
      <div className="table-wrap">
        <table className="table">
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
              <th scope="col" className="num">
                Rev
              </th>
              <th scope="col" className="num hide-sm">
                Msgs
              </th>
            </tr>
          </thead>
          <tbody>
            {[...branches]
              .sort((a, b) => a.index - b.index)
              .map((b) => (
                <tr key={b.key} className={selected.includes(b.key) ? "row-selected" : ""}>
                  <td>
                    <input type="checkbox" checked={selected.includes(b.key)} onChange={() => toggle(b.key)} aria-label={`Select ${b.key} for diff`} />
                  </td>
                  <td>
                    <ScopedLink to={`/samples/${sample.id}?branch=${encodeURIComponent(b.key)}`} className="mono nowrap">
                      {b.key}
                    </ScopedLink>
                  </td>
                  <td>
                    <BranchStatusBadge status={b.status} />
                    {b.reason ? <div className="muted small">{b.reason}</div> : null}
                  </td>
                  <td className="mono small hide-sm">{b.parent ?? "–"}</td>
                  <td className="small fork-cell">{b.parent ? edgeLabel(b, 400).full : <span className="muted">root</span>}</td>
                  <td className="num">{b.revisions}</td>
                  <td className="num hide-sm">{b.messages}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
