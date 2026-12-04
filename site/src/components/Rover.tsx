// The traveller for "Along path" by motion.dev, https://21st.dev/@motiondotdev/components/motion-along-path (drawing written here).
import { cn } from "@/lib/utils";

type RoverProps = {
  /** Width in px. The drawing is 40 by 60 and faces up. */
  width?: number;
  className?: string;
};

/** A top-down line drawing of the rover: body, six wheels and a mast light. Its lines keep their weight at any size. */
export function Rover({ width = 40, className }: RoverProps) {
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={width * 1.5}
      viewBox="0 0 40 60"
      fill="none"
      className={cn("block overflow-visible", className)}
    >
      <g className="stroke-fg-2" strokeWidth="1.25" strokeLinecap="round">
        <path vectorEffect="non-scaling-stroke" d="M7.5 13.5H10M7.5 30H10M7.5 46.5H10M30 13.5H32.5M30 30H32.5M30 46.5H32.5" />
      </g>
      <g className="fill-bg stroke-fg-2" strokeWidth="1.25">
        <rect vectorEffect="non-scaling-stroke" x="1.5" y="7.5" width="6" height="12" rx="2.5" />
        <rect vectorEffect="non-scaling-stroke" x="1.5" y="24" width="6" height="12" rx="2.5" />
        <rect vectorEffect="non-scaling-stroke" x="1.5" y="40.5" width="6" height="12" rx="2.5" />
        <rect vectorEffect="non-scaling-stroke" x="32.5" y="7.5" width="6" height="12" rx="2.5" />
        <rect vectorEffect="non-scaling-stroke" x="32.5" y="24" width="6" height="12" rx="2.5" />
        <rect vectorEffect="non-scaling-stroke" x="32.5" y="40.5" width="6" height="12" rx="2.5" />
      </g>

      <rect vectorEffect="non-scaling-stroke" x="10" y="6" width="20" height="48" rx="8" className="fill-bg stroke-fg-2" strokeWidth="1.25" />
      <rect vectorEffect="non-scaling-stroke" x="14" y="26" width="12" height="20" rx="2.5" className="stroke-muted" strokeWidth="1" />
      <path vectorEffect="non-scaling-stroke" d="M14 32.5H26M14 39.5H26" className="stroke-muted" strokeWidth="1" />

      <circle cx="20" cy="16" r="2.5" className="fill-amber" />
    </svg>
  );
}
