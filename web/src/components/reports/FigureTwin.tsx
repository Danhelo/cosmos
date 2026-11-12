// A figure with a twin (docs/specs/16 §2.3 "Figure block"): the comparison drawn from the logs beside the
// auditor's own image, one at a time. The drawing is one inline SVG whose geometry lib/figureTwin.ts computes;
// its bars and interval lines rise from the baseline once, the first time the figure is half in view (M17), and
// never again on a toggle. When cosmos cannot count the comparison, the auditor's image shows alone.
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { Block, FigureTwin as Twin } from "../../api";
import { plot, plotLabel } from "../../lib/figureTwin";
import { isAppPath } from "../../lib/writeup";
import { useAppHref, useInScope } from "../ScopedLink";
import { Segmented } from "../ui";

type Drawing = "logs" | "image";
type Phase = "waiting" | "drawing" | "drawn";

const reduced = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The auditor's image on its own paper (the figure brings its own light surface), or nothing to load. */
export function AuditorImage({ image, alt }: { image: NonNullable<Block["image"]> | null; alt: string }) {
  if (!image || !isAppPath(image.file_url)) return null;
  return <img className="figure-twin-image" src={image.file_url} alt={alt} width={image.width} height={image.height} loading="lazy" />;
}

/** The bars drawn from the logs, as SVG: every bar a link to its runs. */
function Drawn({ twin, phase, onDrawn }: { twin: Twin; phase: Phase; onDrawn: () => void }) {
  const p = plot(twin);
  const navigate = useNavigate();
  const appHref = useAppHref();
  const inScope = useInScope();
  const go = (url: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(url);
  };
  return (
    <>
      <div className="figure-twin-legend">
        <span className="figure-twin-key">
          <span className="figure-twin-swatch figure-side-a" aria-hidden="true" />
          {twin.a}
        </span>
        <span className="figure-twin-key">
          <span className="figure-twin-swatch figure-side-b" aria-hidden="true" />
          {twin.b}
        </span>
      </div>
      <div className="figure-twin-plot">
        <svg role="img" aria-label={plotLabel(p)} width={p.width} height={p.height} viewBox={`0 0 ${p.width} ${p.height}`}>
          <g
            className={phase === "drawing" ? "rise-from-baseline is-drawing" : "rise-from-baseline"}
            // not yet in view: the bars wait unseen, so they do not show whole and then rise
            visibility={phase === "waiting" ? "hidden" : undefined}
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget) onDrawn();
            }}
          >
            {p.bars.map((b) => {
              const shape = (
                <>
                  <path className={`figure-bar figure-side-${b.side}`} d={b.path} />
                  <line className="figure-interval" x1={b.line.x} x2={b.line.x} y1={b.line.y1} y2={b.line.y2} />
                </>
              );
              const linked = isAppPath(b.url) && inScope(b.url);
              return linked ? (
                <a key={`${b.target}-${b.side}`} className="figure-bar-link" href={appHref(b.url)} aria-label={b.aria} onClick={go(b.url)}>
                  {shape}
                </a>
              ) : (
                <g key={`${b.target}-${b.side}`}>{shape}</g>
              );
            })}
          </g>
          <line className="figure-baseline" x1={0} x2={p.width} y1={p.baseline + 0.5} y2={p.baseline + 0.5} />
          {p.bars.map((b) => (
            <text key={`l-${b.target}-${b.side}`} className="figure-label" x={b.label.x} y={b.label.y} textAnchor="middle">
              {b.label.text}
            </text>
          ))}
          {p.names.map((n) => (
            <text key={`n-${n.text}`} className="figure-name" x={n.x} y={n.y} textAnchor="middle">
              {n.text}
            </text>
          ))}
        </svg>
      </div>
      <p className="figure-twin-foot">Bars: share of runs (k/n) · lines: 95% Wilson interval</p>
    </>
  );
}

/**
 * The figure panel. `first`: which drawing shows first (the image view selects the auditor's image). The
 * auditor's image keeps the paper in both themes.
 */
export function FigureTwin({ twin, image, caption, first = "logs" }: { twin: Twin; image: NonNullable<Block["image"]> | null; caption: string; first?: Drawing }) {
  const drawable = twin.drawable && twin.targets.length > 0;
  const [drawing, setDrawing] = useState<Drawing>(drawable ? first : "image");
  // drawn at once without an observer or under reduced motion; otherwise once, at half in view
  const [phase, setPhase] = useState<Phase>(() => (typeof IntersectionObserver === "undefined" || reduced() ? "drawn" : "waiting"));
  const box = useRef<HTMLElement>(null);
  const showing = drawable ? drawing : "image";

  useEffect(() => {
    if (phase !== "waiting" || showing !== "logs" || !box.current) return;
    const el = box.current;
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          seen.disconnect();
          setPhase("drawing");
        }
      },
      { threshold: 0.5 },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [phase, showing]);

  return (
    <figure ref={box} className="figure-twin">
      <div className="figure-twin-head">
        <figcaption className="figure-twin-caption">{caption}</figcaption>
        {drawable ? (
          <Segmented<Drawing>
            label="Which drawing"
            value={drawing}
            onChange={(next) => {
              // a toggle is instant: a drawing not yet drawn shows whole
              if (phase !== "drawn") setPhase("drawn");
              setDrawing(next);
            }}
            options={[
              { value: "logs", label: "Drawn from the logs" },
              { value: "image", label: "The auditor's image" },
            ]}
          />
        ) : null}
      </div>
      {showing === "logs" ? <Drawn twin={twin} phase={phase} onDrawn={() => setPhase("drawn")} /> : <AuditorImage image={image} alt={caption} />}
    </figure>
  );
}
