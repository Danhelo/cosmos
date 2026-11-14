import type { ReactNode, SVGProps } from "react";

/**
 * Every icon of the app: drawn on a 16px grid with a 1.5px stroke in currentColor, shown at 14 or 16px.
 * Decorative unless given a `title` (then it is an image with that name). `chevron-down` turns half a turn
 * when its disclosure is open (the CSS does that, from the `icon-chevron-down` class).
 */
export type IconName =
  | "chevron-down"
  | "chevron-right"
  | "x"
  | "check"
  | "plus"
  | "more"
  | "search"
  | "bell"
  | "help"
  | "gear"
  | "external"
  | "link"
  | "copy"
  | "comment"
  | "highlighter"
  | "share"
  | "terminal"
  | "columns"
  | "swap"
  | "filter"
  | "pin"
  | "star"
  | "bug"
  | "bulb"
  | "question"
  | "circle-check"
  | "triangle"
  | "octagon-x"
  | "circle-dot"
  | "git-branch"
  | "git-pr"
  | "user"
  | "sun"
  | "moon"
  | "monitor"
  | "arrow-up"
  | "arrow-down"
  | "menu"
  | "trash"
  | "clock"
  | "info"
  | "log-out"
  | "home"
  | "flask"
  | "grid"
  | "orbit"
  | "panel-right"
  | "sidebar"
  | "expand"
  | "lock"
  | "reading";

/** A filled dot (for the dots of "more", "help" and the like): no stroke. */
const Dot = ({ x, y, r = 1 }: { x: number; y: number; r?: number }) => <circle cx={x} cy={y} r={r} fill="currentColor" stroke="none" />;

const PATHS: Record<IconName, ReactNode> = {
  "chevron-down": <path d="M4 6l4 4 4-4" />,
  "chevron-right": <path d="M6 4l4 4-4 4" />,
  x: <path d="M4 4l8 8M12 4l-8 8" />,
  check: <path d="M3 8.5l3 3 7-7" />,
  plus: <path d="M8 3v10M3 8h10" />,
  more: (
    <>
      <Dot x={3.5} y={8} r={1.15} />
      <Dot x={8} y={8} r={1.15} />
      <Dot x={12.5} y={8} r={1.15} />
    </>
  ),
  search: <path d="M11.25 11.25L13.75 13.75M7 11.25a4.25 4.25 0 1 0 0-8.5 4.25 4.25 0 0 0 0 8.5z" />,
  bell: <path d="M4 11.25V7a4 4 0 0 1 8 0v4.25l1.25 1.25H2.75L4 11.25zM6.5 14a1.5 1.5 0 0 0 3 0" />,
  help: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M6.25 6.4a1.75 1.75 0 1 1 2.6 1.53c-.5.28-.85.62-.85 1.22v.35" />
      <Dot x={8} y={11.5} r={0.9} />
    </>
  ),
  gear: (
    <>
      <path d="M6.5 3.65L6.81 1.86H9.19L9.5 3.65A4.6 4.6 0 0 1 11.02 4.53L12.72 3.9L13.91 5.97L12.52 7.12A4.6 4.6 0 0 1 12.52 8.88L13.91 10.03L12.72 12.1L11.02 11.47A4.6 4.6 0 0 1 9.5 12.35L9.19 14.14H6.81L6.5 12.35A4.6 4.6 0 0 1 4.98 11.47L3.28 12.1L2.09 10.03L3.48 8.88A4.6 4.6 0 0 1 3.48 7.12L2.09 5.97L3.28 3.9L4.98 4.53A4.6 4.6 0 0 1 6.5 3.65Z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  external: <path d="M9.5 2.5h4v4M13.5 2.5l-6 6M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />,
  link: <path d="M6.75 9.25l2.5-2.5M7.25 4.75l1-1a2.47 2.47 0 0 1 3.5 3.5l-1 1M8.75 11.25l-1 1a2.47 2.47 0 0 1-3.5-3.5l1-1" />,
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 3.5V3a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" />
    </>
  ),
  comment: <path d="M3 3.25h10a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75H7.5l-2.75 2.25v-2.25H3a.75.75 0 0 1-.75-.75V4A.75.75 0 0 1 3 3.25z" />,
  highlighter: <path d="M9.75 2.75l3.5 3.5-5.5 5.5H4.25v-3.5l5.5-5.5zM2.5 13.75h11" />,
  share: <path d="M8 10.5v-8M5 5.5l3-3 3 3M3.5 9v3.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V9" />,
  terminal: (
    <>
      <rect x="2" y="2.75" width="12" height="10.5" rx="1.5" />
      <path d="M5 6.5l2 1.75-2 1.75M8.75 10.25H11" />
    </>
  ),
  columns: (
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.5" />
      <path d="M8 2.75v10.5" />
    </>
  ),
  swap: <path d="M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13" />,
  filter: <path d="M2.5 3.25h11L9.25 8.5v4.25l-2.5 1V8.5L2.5 3.25z" />,
  pin: <path d="M9.75 2.25l4 4-1.75.75-2.5 2.5-.5 2.75-5-5 2.75-.5 2.5-2.5.5-2zM5.25 10.75l-3 3" />,
  star: <path d="M8 2.4l1.56 3.86 4.15.29-3.19 2.67 1.01 4.03L8 11.05l-3.53 2.2 1.01-4.03-3.19-2.67 4.15-.29L8 2.4z" />,
  bug: (
    <>
      <path d="M5.5 7a2.5 2.5 0 0 1 5 0v3a2.5 2.5 0 0 1-5 0V7zM8 7.5v5" />
      <path d="M2.5 8.5h3M10.5 8.5h3M3 5.25l2.6 1.4M13 5.25l-2.6 1.4M3 12.25l2.6-1.4M13 12.25l-2.6-1.4M6.25 4.75L5.25 3M9.75 4.75l1-1.75" />
    </>
  ),
  bulb: <path d="M6 13.5h4M5.6 9.9a4.25 4.25 0 1 1 4.8 0c-.45.33-.65.75-.65 1.25v.35h-3.5v-.35c0-.5-.2-.92-.65-1.25z" />,
  question: (
    <>
      <path d="M5.75 5.75a2.25 2.25 0 1 1 3.4 1.95c-.65.38-1.15.85-1.15 1.6v.45" />
      <Dot x={8} y={12.5} r={0.95} />
    </>
  ),
  "circle-check": (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M5.25 8.25L7 10l3.75-3.75" />
    </>
  ),
  triangle: (
    <>
      <path d="M8 2.25l6.25 11H1.75L8 2.25z" />
      <path d="M8 6.5v3" />
      <Dot x={8} y={11.4} r={0.85} />
    </>
  ),
  "octagon-x": (
    <>
      <path d="M13.91 10.45L10.45 13.91H5.55L2.09 10.45V5.55L5.55 2.09H10.45L13.91 5.55V10.45Z" />
      <path d="M6 6l4 4M10 6l-4 4" />
    </>
  ),
  "circle-dot": (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <Dot x={8} y={8} r={2} />
    </>
  ),
  "git-branch": (
    <>
      <circle cx="4.5" cy="3.75" r="1.5" />
      <circle cx="4.5" cy="12.25" r="1.5" />
      <circle cx="11.5" cy="5" r="1.5" />
      <path d="M4.5 5.25v5.5M11.5 6.5v.25a3 3 0 0 1-3 3H7a2.5 2.5 0 0 0-2.5 1" />
    </>
  ),
  "git-pr": (
    <>
      <circle cx="4.5" cy="3.75" r="1.5" />
      <circle cx="4.5" cy="12.25" r="1.5" />
      <circle cx="11.5" cy="12.25" r="1.5" />
      <path d="M4.5 5.25v5.5M11.5 10.75V6.25a2 2 0 0 0-2-2H7.5M9 2.75L7.5 4.25 9 5.75" />
    </>
  ),
  user: (
    <>
      <circle cx="8" cy="5.5" r="2.75" />
      <path d="M2.75 13.5a5.25 5.25 0 0 1 10.5 0" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.75v1.25M8 13v1.25M1.75 8H3M13 8h1.25M3.58 3.58l.88.88M11.54 11.54l.88.88M3.58 12.42l.88-.88M11.54 4.46l.88-.88" />
    </>
  ),
  moon: <path d="M13.25 9.6A5.5 5.5 0 1 1 6.4 2.75a4.5 4.5 0 0 0 6.85 6.85z" />,
  monitor: (
    <>
      <rect x="2" y="2.75" width="12" height="8.5" rx="1.25" />
      <path d="M5.75 13.75h4.5M8 11.25v2.5" />
    </>
  ),
  "arrow-up": <path d="M8 13V3M4 7l4-4 4 4" />,
  "arrow-down": <path d="M8 3v10M4 9l4 4 4-4" />,
  menu: <path d="M2.5 4.25h11M2.5 8h11M2.5 11.75h11" />,
  trash: <path d="M2.5 4.25h11M6.25 4.25v-1.5a.5.5 0 0 1 .5-.5h2.5a.5.5 0 0 1 .5.5v1.5M4 4.25l.6 8.35a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.35M6.75 7v3.75M9.25 7v3.75" />,
  clock: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.75V8l2.25 1.5" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 7.25v3.75" />
      <Dot x={8} y={5} r={0.95} />
    </>
  ),
  "log-out": <path d="M6.25 13.25h-2.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1h2.5M10.25 10.75L13 8l-2.75-2.75M13 8H6.5" />,
  // the shell's places and frame (spec 14): home, flask, grid and orbit are the board's paths
  home: <path d="M2.5 7.5L8 3l5.5 4.5V13H9.5v-3h-3v3H2.5z" />,
  flask: <path d="M6 2.5h4M6.5 2.5v4L3 12.5a1 1 0 0 0 .9 1.5h8.2a1 1 0 0 0 .9-1.5L9.5 6.5v-4" />,
  grid: <path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z" />,
  orbit: <path d="M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM2 8c0-2.2 2.7-4 6-4s6 1.8 6 4-2.7 4-6 4-6-1.8-6-4z" />,
  "panel-right": (
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.5" />
      <path d="M9.75 2.75v10.5" />
    </>
  ),
  sidebar: (
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.5" />
      <path d="M6.25 2.75v10.5" />
    </>
  ),
  expand: <path d="M9.5 2.5h4v4M13.5 2.5L9.25 6.75M6.5 13.5h-4v-4M2.5 13.5l4.25-4.25" />,
  // the study veil's padlock (spec 17)
  lock: (
    <>
      <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.25" />
      <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.5 0v2.25" />
    </>
  ),
  // reading mode's toggle: an open book
  reading: <path d="M8 4.5C6.75 3.5 4.75 3 2.5 3v9.5c2.25 0 4.25.5 5.5 1.5 1.25-1 3.25-1.5 5.5-1.5V3c-2.25 0-4.25.5-5.5 1.5zM8 4.5V14" />,
};

export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  name: IconName;
  /** 16 (default) or 14. */
  size?: 14 | 16;
  /** Makes the icon an image with this name; without it the icon is decorative (aria-hidden). */
  title?: string;
};

/**
 * The chevron of a disclosure (a `<summary>`, or a button with `aria-expanded`): it points right while closed
 * and turns down while open, and a summary that holds it has no native marker (ui/icon.css).
 */
export function DisclosureIcon() {
  return <Icon name="chevron-right" size={14} className="disclosure-icon" />;
}

export function Icon({ name, size = 16, title, className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={["icon", `icon-${name}`, className].filter(Boolean).join(" ")}
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}
      focusable="false"
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {PATHS[name]}
    </svg>
  );
}
