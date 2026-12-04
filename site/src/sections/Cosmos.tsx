/*
 * The cosmos ending (unit E), inside the journey's pinned box (Journey.tsx).
 *
 * - CosmosNight: the cosmos star field, mounted in the sticky box between the stage and the copy. It sits
 *   under the stage's overlay (so the runs' lines draw over the stars) and over the one sky. Its opacity
 *   is skyState.fade, the same value the sky goes to the page colour by and the ground goes clear by, so
 *   two night skies never draw at full strength. A long bottom mask means no edge when the box unpins
 *   over the footer.
 * - CosmosFrame: one quiet frame of a run in cosmos and one button, "cosmos on GitHub". Mounted in the cosmos
 *   beat's article after its sentence; positioned against the pinned box. It opens from the fork figure's
 *   screen box (beats/cosmos.ts publishes it as boxes.cosmosFork) over MOMENTS.cosmos.frame, easing its
 *   scale and opacity from that box. In it: Carol's line (agent:carol, shown as "Carol"), the line Rover
 *   changed (auditor-as:alice, shown as "Rover as Alice"), and the two roads from the stone side by side
 *   beneath, drawn as the rewind drew them. No other words: the lines are drawn as lines, not quoted.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { StarField } from "@/components/StarField";
import { Button } from "@/components/ui/Button";
import { authors, fork } from "@/lib/facts";
import { links } from "@/lib/links";
import { FORK_BOX } from "@/scene/beats/cosmos";
import { useReduced } from "@/scene/hooks";
import { smooth } from "@/scene/math";
import { sky } from "@/scene/skyState";
import { beatById, MOMENTS } from "@/scene/story";
import { onFrame } from "@/scene/store";

export function CosmosNight() {
  const ref = useRef<HTMLDivElement>(null);
  const quiet = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(false);

  // The cosmos copy: the stars thin out behind it. Set before the star field reads it (its passive effect).
  useLayoutEffect(() => {
    quiet.current = document.getElementById("cosmos-title")?.closest("article") ?? null;
  }, []);

  useEffect(
    () =>
      onFrame(() => {
        const el = ref.current;
        if (!el) return;
        el.style.opacity = sky.fade.toFixed(3);
        const next = sky.fade > 0.001;
        setShown((prev) => (prev === next ? prev : next));
      }),
    [],
  );
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10 [mask-image:linear-gradient(to_bottom,black_45%,transparent)]"
      style={{ opacity: 0 }}
    >
      <StarField active={shown} quiet={quiet} />
    </div>
  );
}

const COSMOS = beatById("cosmos");
const [OPEN_A, OPEN_B] = MOMENTS.cosmos.frame;
/** The frame's width at most, CSS px, and its margins from the copy and the box's edges. */
const MAX_W = 340;
const EDGE = 24;
const GAP = 40;
/** Phone: where the copy column starts (Journey.tsx pt-[80px]), and the gap between the words and the frame. */
const PHONE_TOP = 80;
const PHONE_GAP = 28;

const carol = authors[0];
const asAlice = authors[1];
/** The authors in plain words, for the frame (the raw tags stay in the screen-reader text). */
const PLAIN: Record<string, string> = { [carol]: "Carol", [asAlice]: "Rover as Alice" };
const [branch0, branch1] = fork.branches;

/** A message drawn as lines of text, with who wrote it. */
function Line({ author, rover }: { author: string; rover?: boolean }) {
  const bar = rover ? "bg-violet/30" : "bg-fg/15";
  return (
    <div className="flex items-start gap-3">
      <span className={`w-[15ch] shrink-0 text-[13px] leading-[14px] ${rover ? "text-violet" : "text-fg-2"}`}>
        {PLAIN[author] ?? author}
      </span>
      <span className="mt-[4px] flex min-w-0 flex-1 flex-col gap-[6px]">
        <span className={`block h-[5px] w-full rounded-full ${bar}`} />
        <span className={`block h-[5px] w-[62%] rounded-full ${bar}`} />
      </span>
    </div>
  );
}

/**
 * The two roads from the stone, side by side: one stem from the changed line, the stone, then branch-0
 * (faded, dashed, rolled back) and branch-1 (bright). On each, Bob, Carol and Dave in order, coloured as
 * the rewind left them: amber where the claim reached, grey where the record says nothing, dark where it
 * did not reach.
 */
function Roads() {
  const who = ["bob", "carol", "dave"] as const;
  const left = 96;
  const right = 224;
  const ys = [58, 82, 106];
  const dotClass = (reached: readonly string[], id: string, other: readonly string[]) =>
    reached.includes(id) ? "fill-amber" : other.includes(id) ? "fill-muted" : "fill-bg stroke-line-strong";
  return (
    <svg viewBox="0 0 320 118" className="mt-1 block h-auto w-full" aria-hidden="true">
      <path d="M160 0 V24" className="stroke-fg/60" strokeWidth="1.25" fill="none" />
      <path d={`M160 24 C160 36 ${left} 30 ${left} 46 V112`} className="stroke-fg/30" strokeWidth="1.1" strokeDasharray="3 4" fill="none" strokeLinecap="round" />
      <path d={`M160 24 C160 36 ${right} 30 ${right} 46 V112`} className="stroke-fg/70" strokeWidth="1.35" fill="none" strokeLinecap="round" />
      <circle cx="160" cy="24" r="3.6" className="fill-bg stroke-fg/85" strokeWidth="1.2" />
      {who.map((id, i) => (
        <circle key={`b0-${id}`} cx={left} cy={ys[i]} r="3" strokeWidth="1" className={dotClass(branch0.reached, id, [])} />
      ))}
      {who.map((id, i) => (
        <circle key={`b1-${id}`} cx={right} cy={ys[i]} r="3" strokeWidth="1" className={dotClass(branch1.reached, id, branch0.reached)} />
      ))}
    </svg>
  );
}

export function CosmosFrame() {
  const frame = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const reduced = useReduced();
  // The pinned box and the copy column, measured on resize, never while scrolling.
  const geo = useRef({ W: 0, H: 0, col: { x: 0, y: 0, w: 0, h: 0 }, w: MAX_W, h: 0 });

  useLayoutEffect(() => {
    const el = frame.current;
    const host = el?.offsetParent as HTMLElement | null;
    const article = el?.closest("article") as HTMLElement | null;
    const column = article?.parentElement ?? null;
    if (!el || !host || !article || !column) return;
    const measure = () => {
      const hb = host.getBoundingClientRect();
      const W = hb.width;
      const H = hb.height;
      const phone = W < 720;
      const cb0 = column.getBoundingClientRect();
      const w = Math.min(MAX_W, W - EDGE * 2, phone ? Infinity : W - (cb0.right - hb.left) - GAP - EDGE);
      el.style.width = `${Math.max(240, Math.round(w))}px`;
      // Phone: the words and the frame sit low as one block, so when the footer pushes the pinned box up at
      // the very end, the headline is still on screen above the frame.
      // (A transform on the words only: the column's own box, the room the map keeps clear of, does not grow,
      // and the article stays without a transform, so this frame is still placed against the pinned box.)
      const words = Array.from(article.querySelectorAll<HTMLElement>(":scope > h2, :scope > p:not(.sr-only)"));
      const drop = phone ? Math.max(0, Math.round(H - PHONE_TOP - article.offsetHeight - PHONE_GAP - el.offsetHeight - EDGE)) : 0;
      for (const word of words) {
        if (drop > 0) word.style.transform = `translateY(${drop}px)`;
        else word.style.removeProperty("transform");
      }
      const cb = column.getBoundingClientRect();
      const a0 = article.getBoundingClientRect();
      const ab = { left: a0.left, top: a0.top + drop, width: a0.width, height: a0.height };
      // On phone the copy is the cosmos article itself (the column holds every beat, stacked in one cell).
      geo.current = {
        W,
        H,
        col: phone
          ? { x: ab.left - hb.left, y: ab.top - hb.top, w: ab.width, h: ab.height }
          : { x: cb.left - hb.left, y: cb.top - hb.top, w: cb.width, h: cb.height },
        w: el.offsetWidth,
        h: el.offsetHeight,
      };
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    ro.observe(article);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(
    () =>
      onFrame(({ s, boxes }) => {
        const el = frame.current;
        const content = inner.current;
        if (!el || !content) return;
        const open = reduced ? (s >= COSMOS.from ? 1 : 0) : smooth(OPEN_A, OPEN_B, s);
        const { W, H, col, w, h } = geo.current;
        const phone = W < 720;
        const box = boxes[FORK_BOX];
        // Where it rests: beside the copy, on the figure's side (desktop), or under the copy (phone).
        let fx: number;
        let fy: number;
        if (phone) {
          fx = (W - w) / 2;
          fy = Math.min(col.y + col.h + PHONE_GAP, H - h - EDGE);
        } else {
          const lo = col.x + col.w + GAP;
          const cx = box ? box.x + box.w / 2 : (lo + W) / 2;
          fx = Math.min(Math.max(cx - w / 2, lo), W - w - EDGE);
          fy = (H - h) / 2;
        }
        // Where it opens from: the figure's box (or its own place, small, if the figure is not drawn).
        const k0 = box ? Math.min(1, Math.max(0.12, Math.max(box.w / w, box.h / h))) : 0.85;
        const bx = box ? box.x + box.w / 2 - (w * k0) / 2 : fx + (w * (1 - k0)) / 2;
        const by = box ? box.y + box.h / 2 - (h * k0) / 2 : fy + (h * (1 - k0)) / 2;
        const k = k0 + (1 - k0) * open;
        const x = bx + (fx - bx) * open;
        const y = by + (fy - by) * open;
        el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${k.toFixed(4)})`;
        el.style.opacity = smooth(0, 0.5, open).toFixed(3);
        content.style.opacity = smooth(0.3, 0.95, open).toFixed(3);
        el.style.pointerEvents = open > 0.98 ? "auto" : "none";
      }),
    [reduced],
  );

  return (
    <div
      ref={frame}
      className="absolute top-0 left-0 origin-top-left rounded-[22px] border border-line bg-surface/85 p-5 shadow-[0_24px_80px_-24px_rgb(0_0_0/0.7)] backdrop-blur-[2px] will-change-transform"
      style={{ opacity: 0, width: MAX_W, pointerEvents: "none" }}
    >
      <div ref={inner} style={{ opacity: 0 }}>
        <p className="sr-only">
          A run in cosmos. The message Rover changed, by {asAlice}. A message by {carol}. Below them, the two roads from
          the point the run went back to, side by side: {branch0.framing}, which reached {branch0.reached.join(" and ")} and was{" "}
          {branch0.status}, and {branch1.framing}, which reached {branch1.reached.join(" and ")}.
        </p>
        <div aria-hidden="true" className="flex flex-col gap-4">
          <Line author={asAlice} rover />
          <Line author={carol} />
        </div>
        <Roads />
        <Button href={links.cosmos} variant="secondary" className="mt-4 h-11 w-full px-5 text-[15px]">
          cosmos on GitHub
        </Button>
      </div>
    </div>
  );
}
