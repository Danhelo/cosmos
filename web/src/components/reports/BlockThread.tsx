// The rail's last section (docs/specs/16 §2.7): the selected block's thread under `Thread on the figure` (or the
// table, this paragraph, …), drawn with spec 15's thread view. A block with no thread shows the reply box alone,
// whose first post starts it. On a share link the thread is read-only and shows only when it has comments.
import { useEffect, useRef } from "react";
import { api, type BlockKind, type Comment } from "../../api";
import { useAsync, useShare } from "../../hooks";
import { threadHeading } from "../../lib/writeup";
import { ThreadView } from "../threads/ThreadView";

/** A block's thread target: `{doc key}#{anchor}` (spec 16 §4.7). */
export function blockTarget(docKey: string, anchor: string): { target_type: "block"; target_id: string } {
  return { target_type: "block", target_id: `${docKey}#${anchor}` };
}

/**
 * `compose`: a number that changes each time `Comment` or `c` asks for the reply box; the box then takes focus
 * once it is drawn.
 */
export function BlockThread({ docKey, anchor, kind, compose = 0 }: { docKey: string; anchor: string; kind: BlockKind; compose?: number }) {
  const share = useShare();
  const target = { ...blockTarget(docKey, anchor), label: threadHeading(kind).replace(/^Thread on /, "") };
  const section = useRef<HTMLElement>(null);
  const shared = useAsync<{ items: Comment[]; resolved: boolean } | null>(async () => {
    if (!share) return null;
    const answer = await api.sharedComments(share.token, { target_type: target.target_type, target_id: target.target_id });
    const state = answer.threads.find((t) => t.target_type === target.target_type && t.target_id === target.target_id);
    return { items: answer.items, resolved: state?.status === "resolved" };
  }, [share?.token, target.target_id]);

  // the reply box takes focus when it is asked for: once it is drawn (the thread loads first)
  useEffect(() => {
    if (!compose) return;
    let frame = 0;
    const started = Date.now();
    const look = () => {
      const box = section.current?.querySelector<HTMLTextAreaElement>(".thread-compose textarea");
      if (box) box.focus();
      else if (Date.now() - started < 3000) frame = window.requestAnimationFrame(look);
    };
    look();
    return () => window.cancelAnimationFrame(frame);
  }, [compose]);

  if (share && !shared.data?.items.length) return null;
  const headingId = `block-thread-${anchor}`;
  return (
    <section ref={section} className="block-thread" aria-labelledby={headingId}>
      <h2 id={headingId} className="block-thread-heading">
        {threadHeading(kind)}
      </h2>
      {share ? (
        <ThreadView key={target.target_id} target={target} readOnly comments={shared.data!.items} resolved={shared.data!.resolved} />
      ) : (
        <ThreadView key={target.target_id} target={target} />
      )}
    </section>
  );
}
