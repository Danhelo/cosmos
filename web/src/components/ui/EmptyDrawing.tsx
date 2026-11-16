// The drawings of empty places (spec 19 §2.5): a small, still constellation in a 40 x 40 box. Stars are circles
// (.ed-star, or .ed-star-bright), lines .ed-line, rings .ed-ring; ui/states.css colours them. Nothing moves.
import type { ReactNode } from "react";

export const EMPTY_DRAWINGS = ["clear", "first", "nomatch", "pair", "done", "away"] as const;
export type EmptyDrawingName = (typeof EMPTY_DRAWINGS)[number];

const star = (cx: number, cy: number, r: number, bright = false) => <circle key={`${cx},${cy}`} className={bright ? "ed-star-bright" : "ed-star"} cx={cx} cy={cy} r={r} />;
const line = (x1: number, y1: number, x2: number, y2: number, dashed = false) => (
  <line key={`${x1},${y1}-${x2},${y2}`} className="ed-line" x1={x1} y1={y1} x2={x2} y2={y2} strokeDasharray={dashed ? "2 2" : undefined} />
);

/** Each drawing's marks: lines first, so the stars sit on top of them. */
export const DRAWINGS: Record<EmptyDrawingName, ReactNode[]> = {
  // nothing is waiting for you, and that is fine
  clear: [star(9, 27, 1.5), star(20, 12, 2, true), star(31, 24, 1.5)],
  // nothing has been made or recorded yet
  first: [star(20, 20, 2, true), star(8, 31, 1.25), star(32, 9, 1.25)],
  // nothing matches the query or filters
  nomatch: [line(8, 26, 17, 14), line(17, 14, 27, 20), line(27, 20, 33, 9, true), star(8, 26, 1.5), star(17, 14, 1.5), star(27, 20, 1.5), star(33, 9, 1.25)],
  // nothing to compare
  pair: [star(12, 20, 2, true), star(28, 20, 2, true)],
  // you finished: a check made of stars
  done: [line(9, 21, 16, 28), line(16, 28, 31, 11), star(9, 21, 1.75, true), star(16, 28, 1.75, true), star(31, 11, 1.75, true)],
  // not here, gone, or not yours: the brand mark without its star
  away: [<circle key="ring" className="ed-ring" cx={20} cy={20} r={9} />],
};

/** One of the six empty-place drawings, decorative (the label beside it says what it means). */
export function EmptyDrawing({ name }: { name: EmptyDrawingName }) {
  return (
    <svg className="empty-drawing" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true" focusable="false">
      {DRAWINGS[name]}
    </svg>
  );
}
