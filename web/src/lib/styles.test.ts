// The style rules of the v2 UI refresh (docs/ui.md), read from the source with node's fs.
//
// Every rule holds in every file: a break anywhere fails the test, which names the file, the rule and how many
// places break it. The rules: colours only from tokens.css, each domain colour only where it means its thing,
// the type, radius and spacing scales, the three breakpoints, one disabled look, one ::backdrop, text rendered
// as text (no dangerouslySetInnerHTML, AGENTS.md) and inline styles only for values that come from data
// (INLINE_ALLOWED). The app ships only the runtime packages it names (RUNTIME), every version pinned. Motion (spec 19):
// durations and easings are tokens, only transform and opacity animate, every animation and @keyframes is in
// motion.css, loops run only without reduced motion, and nothing scrolls smoothly.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const STYLES = join(SRC, "styles");

/** The packages the app ships to browsers (web/package.json `dependencies`), by name: a new one is a decision, not
 * a side effect of a feature. Versions move freely (security and Dependabot bumps), and dev tooling is free. */
const RUNTIME = ["@tanstack/react-virtual", "@xyflow/react", "html-to-image", "react", "react-dom", "react-router-dom"];

/**
 * The inline styles that stay, per file: values that come from data or from a measurement at run time, which a
 * stylesheet cannot know. Bars' shares and widths, a project's hue, and three places where a library or the
 * page measures a position: React Flow's edge labels, the virtualized transcript's rows and the floating
 * Highlight button. Nothing else: a fixed value belongs in the file's stylesheet.
 */
const INLINE_ALLOWED: Record<string, number> = {
  "components/Health.tsx": 1, // the health bar's segments: flex-grow by count
  "components/Projects.tsx": 2, // the project avatar's --hue from its slug, the usage bar's width
  "pages/sample/BranchesTab.tsx": 2, // an edge label at the x, y React Flow computes; the flow's height from the branch count
  "pages/sample/TranscriptTab.tsx": 2, // the virtualizer's total height and each row's offset
  "pages/sample/Highlights.tsx": 1, // the Highlight button at the selection's measured position
  "pages/sample/AgentLanes.tsx": 4, // the agents timeline's axis: a turn tick, a failed step, a bar and a post at their times
  "pages/study/BudgetBar.tsx": 1, // the study's budget bar: its fill's width from the ledger
};

/** A tag's own hue (--tag-<hue>-*) belongs to that tag's rules (.tag-<hue>, .tag-dot-<hue>): elsewhere a colour
 * would gain a second meaning, as the @-mention bots' violet did beside the auditor's. */
/** The files besides ui/chip.css that may use the authorship colours. */
const AUTHOR_FILES = new Set(["ui/chip.css", "pages/transcript.css", "pages/diff.css", "pages/exposure.css", "pages/highlights.css", "pages/comments.css", "pages/sample.css", "pages/review.css", "pages/study.css", "pages/writeup.css", "pages/reports.css"]);
const BREAKPOINTS = new Set([480, 720, 1100]);

// CSS's named colours (transparent and currentColor are not literal colours)
const NAMED = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" "),
);
const COLOUR_FUNCTIONS = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;

type Rule = { prelude: string; body: string; media: string[]; parents: string[] };
type Decl = { prop: string; value: string; prelude: string };

function walk(dir: string, ext: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), ext) : e.name.endsWith(ext) ? [join(dir, e.name)] : []));
}

/** The innermost blocks of a stylesheet (style rules and keyframes), with the @media preludes around them. */
function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const stack: { prelude: string; start: number }[] = [];
  let mark = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") {
      stack.push({ prelude: text.slice(mark, i).trim(), start: i + 1 });
      mark = i + 1;
    } else if (c === "}") {
      const open = stack.pop();
      if (!open) continue;
      const body = text.slice(open.start, i);
      if (!body.includes("{")) {
        const parents = stack.map((s) => s.prelude);
        out.push({ prelude: open.prelude, body, media: parents.filter((p) => p.startsWith("@media")), parents });
      }
      mark = i + 1;
    } else if (c === ";") mark = i + 1;
  }
  return out;
}

function declarations(rule: Rule): Decl[] {
  return rule.body
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .flatMap((d) => {
      const at = d.indexOf(":");
      return at > 0 ? [{ prop: d.slice(0, at).trim().toLowerCase(), value: d.slice(at + 1).trim(), prelude: rule.prelude }] : [];
    });
}

/** The literal colours in one declaration value: hex, colour functions (with their arguments) and named colours. */
function colours(value: string): string[] {
  const v = value.replace(/"[^"]*"|'[^']*'/g, "");
  const found: string[] = [];
  for (const m of v.matchAll(/#[0-9a-f]{3,8}\b/gi)) found.push(m[0].toLowerCase());
  for (const m of v.matchAll(COLOUR_FUNCTIONS)) found.push(v.slice(m.index!, m.index! + m[0].length - 1) + balanced(v, m.index! + m[0].length - 1));
  const words = v.replace(/var\([^)]*\)/g, "").replace(COLOUR_FUNCTIONS, "(");
  for (const m of words.matchAll(/(?<![-\w])[a-z]+(?![-\w])/gi)) if (NAMED.has(m[0].toLowerCase())) found.push(m[0].toLowerCase());
  return found;
}

/**
 * The literal colours in the string literals of a piece of TSX (an inline style object): in TSX a colour is
 * always a string ("#f00", 'red', `rgb(...)`), so the strings' contents are what to scan (colours() drops
 * quoted text, which is right for CSS only). The static parts of template literals count; their ${} parts
 * and everything outside strings (names of variables) do not.
 */
function inlineColours(tsx: string): string[] {
  const strings = [...tsx.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)].map((m) => (m[1] ?? m[2] ?? m[3] ?? "").replace(/\$\{[^}]*\}/g, " "));
  return strings.flatMap((text) => colours(text));
}

/** Smooth scrolls asked of the browser in script (`behavior: "smooth"`): nothing in cosmos glides. */
const smoothScrolls = (source: string) => (source.match(/behavior:\s*["']smooth["']/g) ?? []).length;

/** The inline style objects of a TSX file (`style={{ ... }}`), each with its braces. */
function inlineStyles(tsx: string): string[] {
  return [...tsx.matchAll(/style=\{\{/g)].map((m) => balanced(tsx, m.index! + 6));
}

/** The text of the bracketed expression that opens at `start` (a "{" or "("), brackets included. */
function balanced(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{" || text[i] === "(") depth++;
    else if ((text[i] === "}" || text[i] === ")") && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

// spacing: a --s-* token, 0, auto, a 1px hairline (a border's width), or calc(), min(), max() of those (and env())
const isSpacingToken = (part: string) =>
  /^(0|auto|-?1px|-?var\(--s-\d+\)|(calc|min|max)\((?=.*var\(--s-\d+\))[^;]*\))$/.test(part) &&
  !/\b(?!1px\b)\d+(\.\d+)?(px|rem|em|%)/.test(part.replace(/var\([^)]*\)/g, ""));
/** A value's space-separated parts, with each bracketed expression kept whole. */
function parts(value: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < value.length) {
    if (/\s/.test(value.charAt(i))) {
      i++;
      continue;
    }
    let j = i;
    while (j < value.length && !/\s/.test(value.charAt(j))) j = value.charAt(j) === "(" ? j + balanced(value, j).length : j + 1;
    out.push(value.slice(i, j));
    i = j;
  }
  return out;
}

// motion (spec 19 §6.2): the properties that take a time or an easing, what a transition may name, and the
// classes whose movement motion.css owns
const TIMED = /^(transition|transition-duration|transition-delay|animation|animation-duration|animation-delay)$/;
const EASED = /^(transition|animation|transition-timing-function|animation-timing-function)$/;
const TRANSITIONABLE = new Set(["opacity", "transform", "color", "background-color", "border-color", "fill", "stroke"]);
const MOTION_CLASSES = /\.(arrive|leave|star-selected|satellite|sky|check-draw|rise-from-baseline|brand-dot)(?![\w])/;
const withoutVars = (value: string) => value.replace(/var\([^)]*\)/g, "");
/** Literal times in a value other than 0s and 0ms: what a token should be (calc() of a token passes). */
const literalTimes = (value: string) => [...withoutVars(value).matchAll(/(?<![\w-])-?(?:\d+\.?\d*|\.\d+)m?s(?![\w-])/g)].map((m) => m[0]).filter((t) => !/^-?0+(\.0*)?m?s$/.test(t));
const literalEasings = (value: string) => [...withoutVars(value).matchAll(/cubic-bezier\(|steps\(|(?<![\w-])ease(?:-in-out|-in|-out)?(?![\w-])/g)].length;
/** The values of a comma-separated list, with bracketed expressions kept whole. */
function commaList(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) {
      out.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(value.slice(start).trim());
  return out;
}
/** The properties a transition names that may not ease (anything but opacity, transform and colours). */
function badTransitions(prop: string, value: string): number {
  if (value === "none") return 0;
  const names = commaList(value).map((item) => (prop === "transition" ? (parts(item)[0] ?? "") : item));
  // a transition without a property name (it starts with its duration) means all
  return names.filter((n) => !TRANSITIONABLE.has(n)).length;
}

/**
 * The sky's budget (spec 19 §2.3) in one dark block's --sky-glow or --sky-stars: every star at most 40 % alpha,
 * every glow at most 8 % and never in the aurora's hue, so text over the sky keeps the contrast measured on the
 * solid --bg.
 */
function skyProblems(skyImage: string, aurora: string): string[] {
  const hex = aurora.replace("#", "");
  const auroraRgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(" ");
  const problems: string[] = [];
  for (const layer of commaList(skyImage)) {
    const colour = layer.match(/rgb\((\d+) (\d+) (\d+) \/ (\d+(?:\.\d+)?)%\)/);
    if (!colour) {
      problems.push(`no rgb(… / a%) colour: ${layer}`);
      continue;
    }
    const alpha = Number(colour[4]);
    if (layer.includes("ellipse")) {
      if (alpha > 8) problems.push(`a glow over 8 %: ${layer}`);
      if (`${colour[1]} ${colour[2]} ${colour[3]}` === auroraRgb) problems.push(`a glow in the aurora's hue: ${layer}`);
    } else if (alpha > 40) problems.push(`a star over 40 %: ${layer}`);
  }
  return problems;
}

const RULES = [
  "literal colour",
  "--violet-* or --amber-*",
  "--author-* outside the authorship files",
  "--tag-<hue>-* outside that tag's rules",
  "font-size not a --text-* token",
  "font-weight not 400, 500 or 600",
  "border-radius not a --r-* token",
  "spacing not a --s-* token",
  "breakpoint not 480, 720 or 1100",
  "filter: brightness",
  "opacity on :disabled",
  "::backdrop rules (one allowed)",
  "dangerouslySetInnerHTML",
  "style={{ in TSX",
  "colour in an inline style",
  "duration not a --dur-* or --period-* token",
  "easing not a token",
  "transition of a property that moves layout",
  "animation outside motion.css",
  "@keyframes outside motion.css",
  "keyframes animate more than transform and opacity",
  "endless animation outside reduced-motion: no-preference",
  "motion class styled outside motion.css",
  "scroll-behavior: smooth",
  "smooth scroll in script",
] as const;
type RuleName = (typeof RULES)[number];
type Counts = Map<RuleName, Map<string, number>>;
function bump(counts: Counts, rule: RuleName, file: string, by = 1) {
  if (!by) return;
  const perFile = counts.get(rule)!;
  perFile.set(file, (perFile.get(file) ?? 0) + by);
}

/** Counts every CSS rule's breaks in one stylesheet into `counts` and its literal colours into `literal`. */
function scanCss(name: string, css: string, counts: Counts, literal: Record<string, string[]>) {
  const tokens = name === "tokens.css";
  const motion = name === "motion.css";
  if (!motion) bump(counts, "@keyframes outside motion.css", name, (css.replace(/\/\*[\s\S]*?\*\//g, "").match(/@keyframes\b/g) ?? []).length);
  for (const rule of rules(css)) {
    // a font face's descriptors (its weight range, its src) are not style declarations
    if (rule.prelude.startsWith("@font-face")) continue;
    const decls = declarations(rule);
    for (const d of decls) {
      const value = d.value.replace(/\s*!important$/, "");
      if (!tokens) {
        const found = colours(value);
        if (found.length) (literal[name] ??= []).push(...found);
        bump(counts, "literal colour", name, found.length);
        bump(counts, "--violet-* or --amber-*", name, (value.match(/var\(--(violet|amber)-/g) ?? []).length);
        if (!AUTHOR_FILES.has(name)) bump(counts, "--author-* outside the authorship files", name, (value.match(/var\(--author-/g) ?? []).length);
        const hues = [...value.matchAll(/var\(--tag-([a-z]+)-/g)].filter((m) => !new RegExp(`\\.tag-(dot-)?${m[1]}\\b`).test(d.prelude));
        bump(counts, "--tag-<hue>-* outside that tag's rules", name, hues.length);
      }
      if (d.prop === "font-size" && !/^(var\(--text-[a-z0-9]+\)|inherit)$/.test(value)) bump(counts, "font-size not a --text-* token", name);
      if (d.prop === "font" && /(^|\s)[\d.]+(px|rem|em|%)/.test(value)) bump(counts, "font-size not a --text-* token", name);
      const weight = d.prop === "font-weight" ? value : d.prop === "font" ? (value.match(/(?:^|\s)([1-9]00)\s/)?.[1] ?? "") : "";
      if (weight && !/^(400|500|600|normal|inherit)$/.test(weight)) bump(counts, "font-weight not 400, 500 or 600", name);
      if (/^border(-[a-z]+)*-radius$/.test(d.prop) && parts(value).some((p) => !/^(0|50%|var\(--r-[a-z0-9]+\)|inherit|\/)$/.test(p))) bump(counts, "border-radius not a --r-* token", name);
      // a hanging indent (a padding the rule's negative text-indent takes back) is a measure of the text, in em
      const hanging = d.prop === "padding-left" && decls.some((t) => t.prop === "text-indent" && t.value === `-${value}`);
      // a page box's margins are a measure of the paper, in mm (print.css): no custom property resolves there
      const pageBox = rule.prelude.startsWith("@page");
      if (/^(padding|margin)(-[a-z]+)*$|^(row-|column-)?gap$/.test(d.prop) && !hanging && !pageBox && parts(value).some((p) => !isSpacingToken(p) && p !== "inherit")) bump(counts, "spacing not a --s-* token", name);
      if (d.prop === "filter" && value.includes("brightness(")) bump(counts, "filter: brightness", name);
      // a fade on a disabled control; `opacity: 1` undoes the browser's own (a disabled select's) and is fine
      if (d.prop === "opacity" && value !== "1" && /:disabled|\[disabled\]/.test(d.prelude)) bump(counts, "opacity on :disabled", name);
      if (!tokens && TIMED.test(d.prop)) bump(counts, "duration not a --dur-* or --period-* token", name, literalTimes(value).length);
      if (!tokens && EASED.test(d.prop)) bump(counts, "easing not a token", name, literalEasings(value));
      if (d.prop === "transition" || d.prop === "transition-property") bump(counts, "transition of a property that moves layout", name, badTransitions(d.prop, value));
      if (!motion && (d.prop === "animation" || d.prop === "animation-name")) bump(counts, "animation outside motion.css", name);
      if ((d.prop === "animation" || d.prop === "animation-iteration-count") && /\binfinite\b/.test(value) && !rule.media.some((m) => /prefers-reduced-motion:\s*no-preference/.test(m))) bump(counts, "endless animation outside reduced-motion: no-preference", name);
      if (!motion && MOTION_CLASSES.test(d.prelude) && /^(animation(-[a-z]+)*|box-shadow|opacity|transform)$/.test(d.prop)) bump(counts, "motion class styled outside motion.css", name);
      if (d.prop === "scroll-behavior" && value === "smooth") bump(counts, "scroll-behavior: smooth", name);
    }
    if (rule.prelude.includes("::backdrop")) bump(counts, "::backdrop rules (one allowed)", name);
    const keyframes = rule.parents.find((p) => p.startsWith("@keyframes"));
    if (keyframes) {
      const drawCheck = /^@keyframes\s+draw-check$/.test(keyframes);
      for (const d of decls) if (d.prop !== "opacity" && d.prop !== "transform" && !(drawCheck && d.prop === "stroke-dashoffset")) bump(counts, "keyframes animate more than transform and opacity", name);
    }
  }
  for (const m of css.matchAll(/@media[^{]*/g)) {
    for (const w of m[0].matchAll(/(?:min-|max-)?width\s*(?::|<=|>=|<|>)\s*(\d+)px/g)) if (!BREAKPOINTS.has(Number(w[1]))) bump(counts, "breakpoint not 480, 720 or 1100", name);
  }
}

function scan() {
  const files = walk(STYLES, ".css").map((p) => ({ name: relative(STYLES, p).split("\\").join("/"), css: readFileSync(p, "utf8") }));
  const literal: Record<string, string[]> = {};
  const counts: Counts = new Map(RULES.map((r) => [r, new Map<string, number>()]));
  for (const { name, css } of files) scanCss(name, css, counts, literal);
  for (const path of [...walk(SRC, ".ts"), ...walk(SRC, ".tsx")].filter((p) => !p.endsWith(".test.ts"))) {
    const name = relative(SRC, path).split("\\").join("/");
    bump(counts, "smooth scroll in script", name, smoothScrolls(readFileSync(path, "utf8")));
  }
  for (const path of walk(SRC, ".tsx")) {
    const name = relative(SRC, path).split("\\").join("/");
    const tsx = readFileSync(path, "utf8");
    bump(counts, "dangerouslySetInnerHTML", name, (tsx.match(/dangerouslySetInnerHTML/g) ?? []).length);
    const inline = inlineStyles(tsx);
    bump(counts, "style={{ in TSX", name, Math.max(0, inline.length - (INLINE_ALLOWED[name] ?? 0)));
    bump(counts, "colour in an inline style", name, inline.filter((s) => inlineColours(s).length > 0).length);
  }
  return { files, literal, counts };
}

describe("style rules", () => {
  const { files, literal, counts } = scan();

  it("reads the stylesheets", () => {
    const names = files.map((f) => f.name);
    expect(names).toContain("tokens.css");
    expect(names).toContain("index.css");
    expect(names.filter((n) => n.startsWith("ui/")).length).toBeGreaterThan(5);
  });

  // Rows of separate links or chips that only a flex gap keeps apart: without their rule the links run
  // together as one string ("halt · branch-2 r19edit_generation …", the final review's Health block)
  it("spaces the link rows apart", () => {
    const css = files.map((f) => f.css.replace(/\/\*[\s\S]*?\*\//g, "")).join("\n");
    for (const cls of ["flag-links", "flag-samples", "project-card-meta", "error-box-actions"]) {
      const rule = new RegExp(`(^|[},\\s])\\.${cls}\\s*\\{[^}]*\\bdisplay:\\s*flex[^}]*\\bgap:`, "m");
      expect(rule.test(css), `.${cls} has no flex rule with a gap`).toBe(true);
    }
  });

  it("takes every colour from tokens.css", () => {
    const found = Object.entries(literal).flatMap(([file, list]) => list.map((colour) => `${file}: ${colour}`));
    expect(found, "use a token from tokens.css instead of a literal colour").toEqual([]);
  });

  it("ships only the runtime packages it names, each pinned to one version", () => {
    const pkg = JSON.parse(readFileSync(join(SRC, "..", "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies).sort()).toEqual([...RUNTIME].sort());
    const ranged = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).filter(([, v]) => !/^\d+\.\d+\.\d+$/.test(v));
    expect(ranged).toEqual([]);
  });

  it("keeps every rule in every file", () => {
    const broken: string[] = [];
    for (const [rule, perFile] of counts) {
      for (const [file, n] of perFile) {
        // the one ::backdrop rule is the kit's (ui/overlay.css); motion.css fades every backdrop in (M10)
        const allowed = rule === "::backdrop rules (one allowed)" && (file === "ui/overlay.css" || file === "motion.css") ? 1 : 0;
        if (n > allowed) broken.push(`${file}: ${rule} (${n - allowed})`);
      }
    }
    expect(broken, "the style rules hold in every file (docs/ui.md, \"Checks\")").toEqual([]);
  });

  it("finds a colour in an inline style", () => {
    const count = (tsx: string) => inlineStyles(tsx).filter((style) => inlineColours(style).length > 0).length;
    expect(count('<div style={{ color: "#f00" }} />')).toBe(1);
    expect(count("<div style={{ background: 'red', width: 2 }} />")).toBe(1);
    expect(count("<div style={{ boxShadow: `0 0 0 1px rgb(0 0 0 / 10%)` }} />")).toBe(1);
    expect(count('<div style={{ outline: "1px solid var(--x, #fff)" }} />')).toBe(1);
    expect(count("<div style={{ width: `${pct}%` }} />")).toBe(0);
    expect(count('<span style={{ ["--hue" as string]: hue(slug) }} />')).toBe(0);
    // the names of variables are not colours
    expect(count("<span style={{ flexGrow: red, width: tan }} />")).toBe(0);
  });

  it("finds the motion rules' breaks", () => {
    const found = (name: string, css: string) => {
      const counts: Counts = new Map(RULES.map((r) => [r, new Map<string, number>()]));
      scanCss(name, css, counts, {});
      return Object.fromEntries([...counts].flatMap(([rule, perFile]) => (perFile.get(name) ? [[rule, perFile.get(name)]] : [])));
    };
    const duration = "duration not a --dur-* or --period-* token";
    const easing = "easing not a token";
    const moves = "transition of a property that moves layout";
    const endless = "endless animation outside reduced-motion: no-preference";
    // durations and easings
    expect(found("ui/x.css", ".a { transition: opacity 0.15s var(--ease) }")).toEqual({ [duration]: 1 });
    expect(found("motion.css", ".a { animation: x var(--dur-140) var(--ease) -1.1s backwards }")).toEqual({ [duration]: 1 });
    expect(found("ui/x.css", ".a { transition: color var(--dur-120) cubic-bezier(0, 0, 1, 1) }")).toEqual({ [easing]: 1 });
    expect(found("ui/x.css", ".a { transition-timing-function: ease-out }")).toEqual({ [easing]: 1 });
    expect(found("ui/x.css", ".a { transition: transform var(--dur-120) var(--ease), color 0ms linear }")).toEqual({});
    expect(found("motion.css", ".a { animation: t calc(var(--period-sky) * 1.2) var(--ease-in-out) calc(var(--period-sky) * -0.12) infinite }")).toEqual({ [endless]: 1 });
    // what a transition may name
    expect(found("ui/x.css", ".a { transition: height var(--dur-120) var(--ease) }")).toEqual({ [moves]: 1 });
    expect(found("ui/x.css", ".a { transition: all var(--dur-120) var(--ease) }")).toEqual({ [moves]: 1 });
    expect(found("ui/x.css", ".a { transition: background 1s }")).toEqual({ [moves]: 1, [duration]: 1 });
    expect(found("ui/x.css", ".a { transition: none }")).toEqual({});
    // loops only without reduced motion
    expect(found("motion.css", ".a { animation: orbit var(--period-busy) linear infinite }")).toEqual({ [endless]: 1 });
    expect(found("motion.css", "@media (prefers-reduced-motion: no-preference) { .a { animation: orbit var(--period-busy) linear infinite } }")).toEqual({});
    // every animation and keyframe in motion.css, and the classes it owns styled only there
    expect(found("pages/x.css", "@keyframes k { from { opacity: 0 } } .a { animation: k var(--dur-140) var(--ease) }")).toEqual({
      "@keyframes outside motion.css": 1,
      "animation outside motion.css": 1,
    });
    expect(found("pages/x.css", ".star-selected { opacity: 0.5 } .hero-satellite { opacity: 0.5 }")).toEqual({ "motion class styled outside motion.css": 1 });
    expect(found("motion.css", ".star-selected::after { box-shadow: var(--glow-star) }")).toEqual({});
    // keyframes move transform and opacity; the drawn check its stroke
    expect(found("motion.css", "@keyframes draw-check { from { stroke-dashoffset: 1 } }")).toEqual({});
    expect(found("motion.css", "@keyframes x { from { stroke-dashoffset: 1; height: 0 } }")).toEqual({ "keyframes animate more than transform and opacity": 2 });
    expect(found("ui/x.css", "html { scroll-behavior: smooth }")).toEqual({ "scroll-behavior: smooth": 1 });
    expect(smoothScrolls('el.scrollIntoView({ behavior: "smooth", block: "center" })')).toBe(1);
    expect(smoothScrolls("window.scrollTo({ top: 0, behavior: 'smooth' })")).toBe(1);
    expect(smoothScrolls('el.scrollIntoView({ behavior: "auto" })')).toBe(0);
  });

  it("zeroes every motion token under reduced motion", () => {
    const all = rules(files.find((f) => f.name === "tokens.css")!.css);
    const motion = (name: string) => /^--(dur-\d+|stagger-step|travel-\d+)$/.test(name);
    const declared = all.filter((r) => r.prelude === ":root" && !r.media.length).flatMap(declarations).filter((d) => motion(d.prop)).map((d) => d.prop);
    const zeroed = all
      .filter((r) => r.media.some((m) => /prefers-reduced-motion:\s*reduce/.test(m)))
      .flatMap(declarations)
      .filter((d) => motion(d.prop) && /^0(ms|px)$/.test(d.value))
      .map((d) => d.prop);
    expect(declared.length).toBeGreaterThan(8);
    expect(new Set(zeroed)).toEqual(new Set(declared));
  });

  it("keeps the sky within its budget", () => {
    const blocks = rules(files.find((f) => f.name === "tokens.css")!.css).filter((r) => r.prelude.includes('[data-theme="dark"]') || r.prelude.includes(':not([data-theme="light"])'));
    expect(blocks.length).toBe(2);
    for (const block of blocks) {
      const decl = (prop: string) => declarations(block).find((d) => d.prop === prop)?.value ?? "";
      expect(decl("--sky-image")).toBe("");
      const glow = commaList(decl("--sky-glow"));
      const stars = commaList(decl("--sky-stars"));
      expect(glow.length).toBe(2);
      expect(glow.every((layer) => layer.startsWith("radial-gradient(ellipse")), block.prelude).toBe(true);
      expect(stars.length).toBe(12);
      expect(stars.every((layer) => layer.startsWith("radial-gradient(circle")), block.prelude).toBe(true);
      for (const token of ["--sky-glow", "--sky-stars"]) expect(skyProblems(decl(token), decl("--aurora")), `${block.prelude} ${token}`).toEqual([]);
    }
    const star = "radial-gradient(circle at 6% 38%, rgb(236 239 250 / 40%) 0 1px, transparent 1.6px)";
    expect(skyProblems(star, "#6fe7dd")).toEqual([]);
    expect(skyProblems("radial-gradient(circle at 6% 38%, rgb(236 239 250 / 45%) 0 1px, transparent 1.6px)", "#6fe7dd")).toHaveLength(1);
    expect(skyProblems("radial-gradient(ellipse 55% 45% at 92% 4%, rgb(111 231 221 / 7%), transparent 70%)", "#6fe7dd")).toHaveLength(1);
    expect(skyProblems("radial-gradient(ellipse 55% 45% at 92% 4%, rgb(199 214 255 / 9%), transparent 70%)", "#6fe7dd")).toHaveLength(1);
  });

  it("paints the sky's stars only in an open layout", () => {
    // RULINGS, fourth round: stars never sit behind text or data; the app shell keeps the two glows only
    const sheet = (name: string) => rules(files.find((f) => f.name === name)!.css);
    const using = (name: string, token: string) => sheet(name).filter((r) => declarations(r).some((d) => d.value.includes(`var(${token})`)));
    expect(using("base.css", "--sky-glow").map((r) => r.prelude)).toEqual(["body::before"]);
    expect(using("base.css", "--sky-stars").map((r) => r.prelude)).toEqual([':root[data-sky="open"] body::after']);
    // at 1100px and under a centred column reaches the margins, so no star there, still or twinkling
    expect(sheet("base.css").find((r) => r.prelude === ':root[data-sky="open"] body::after' && r.media.some((m) => m.includes("max-width: 1100px")))?.body).toMatch(/display:\s*none/);
    expect(sheet("motion.css").find((r) => r.prelude === ':root[data-sky="open"] .sky' && r.media.some((m) => m.includes("max-width: 1100px")))?.body).toMatch(/display:\s*none/);
    for (const { name } of files.filter((f) => f.name !== "base.css" && f.name !== "tokens.css")) expect(using(name, "--sky-stars"), name).toEqual([]);
    const twinkle = sheet("motion.css").filter((r) => /(^|[\s,])\.sky(?![\w-])/.test(r.prelude) && declarations(r).some((d) => d.prop === "display"));
    const shown = twinkle.filter((r) => declarations(r).some((d) => d.prop === "display" && d.value !== "none"));
    expect(shown.length).toBeGreaterThan(0);
    for (const r of shown) expect(r.prelude).toBe(':root[data-sky="open"] .sky');
    expect(twinkle.find((r) => r.prelude === ".sky" && !r.media.length)?.body).toMatch(/display:\s*none/);
  });

  it("keeps the sky's stars to the side margins", () => {
    // RULINGS, fourth round: x at most 16 % or at least 84 %, so a centred column never has one behind it;
    // none in the top 8 %, where headers sit, and no two on one side within 6 % of each other in height
    // (spec 19 §2.3), the twinkling four included
    const offCentre = (x: number, y: number) => (x <= 16 || x >= 84) && y >= 8;
    const motion = rules(files.find((f) => f.name === "motion.css")!.css);
    const twinkling = [1, 2, 3, 4].map((n) => {
      const placed = motion.filter((r) => r.prelude === `.sky-star-${n}` && !r.media.length);
      const value = (prop: string) => placed.flatMap(declarations).find((d) => d.prop === prop)?.value ?? "";
      expect(value("left"), `.sky-star-${n}`).toMatch(/^\d+(\.\d+)?%$/);
      expect(value("top"), `.sky-star-${n}`).toMatch(/^\d+(\.\d+)?%$/);
      return { at: `.sky-star-${n}`, x: parseFloat(value("left")), y: parseFloat(value("top")) };
    });
    const blocks = rules(files.find((f) => f.name === "tokens.css")!.css).filter((r) => r.prelude.includes('[data-theme="dark"]') || r.prelude.includes(':not([data-theme="light"])'));
    expect(blocks.length).toBe(2);
    for (const block of blocks) {
      const stars = commaList(declarations(block).find((d) => d.prop === "--sky-stars")?.value ?? "");
      expect(stars.length).toBe(12);
      const still = stars.map((layer) => {
        const at = layer.match(/circle at (\d+(?:\.\d+)?)% (\d+(?:\.\d+)?)%/);
        expect(at, layer).not.toBeNull();
        return { at: `${block.prelude} ${layer}`, x: Number(at![1]), y: Number(at![2]) };
      });
      const all = [...still, ...twinkling];
      for (const star of all) expect(offCentre(star.x, star.y), star.at).toBe(true);
      for (const left of [true, false]) {
        const heights = all.filter((star) => star.x < 50 === left).map((star) => star.y).sort((a, b) => a - b);
        heights.slice(1).forEach((y, i) => expect(y - heights[i]!, `${left ? "left" : "right"} ${heights.join(" ")}`).toBeGreaterThanOrEqual(6));
      }
    }
  });

  it("exempts only a page box's margins from the spacing scale", () => {
    const spacing = (css: string) => {
      const counts: Counts = new Map(RULES.map((r) => [r, new Map<string, number>()]));
      scanCss("print.css", css, counts, {});
      return counts.get("spacing not a --s-* token")!.get("print.css") ?? 0;
    };
    expect(spacing("@layer print { @page { size: auto; margin: 16mm 18mm; } }")).toBe(0);
    expect(spacing("@page { margin: 16mm }")).toBe(0);
    expect(spacing(".a { margin: 16mm }")).toBe(1);
    expect(spacing("@media print { .page { padding: 16mm } }")).toBe(1);
  });

  it("keeps the dark theme off paper", () => {
    // RULINGS, seventh round: paper is daylight whatever the theme, so both dark blocks are screen only, and the
    // motion tokens are at rest on paper as under reduced motion
    const all = rules(files.find((f) => f.name === "tokens.css")!.css);
    const dark = all.filter((r) => r.prelude === ':root[data-theme="dark"]' || r.prelude === ':root:not([data-theme="light"])');
    expect(dark.length).toBe(2);
    for (const block of dark) expect(block.media.some((m) => /^@media\s+screen\b/.test(m)), block.prelude).toBe(true);
    const reduce = all.filter((r) => r.media.some((m) => /prefers-reduced-motion:\s*reduce/.test(m)));
    expect(reduce.length).toBeGreaterThan(0);
    for (const block of reduce) expect(block.media.some((m) => /,\s*print\s*$/.test(m)), block.prelude).toBe(true);
  });

  it("keeps paper rules on paper", () => {
    const print = files.find((f) => f.name === "print.css");
    expect(print, "styles/print.css").toBeDefined();
    const sheet = rules(print!.css);
    expect(sheet.filter((r) => r.prelude.startsWith("@page")).length).toBe(1);
    for (const r of sheet.filter((r) => !r.prelude.startsWith("@page"))) expect(r.media.some((m) => /^@media\s+print\s*$/.test(m)), r.prelude).toBe(true);
    // what shows only on paper is hidden on screen, in every width
    const hidden = rules(files.find((f) => f.name === "base.css")!.css).filter((r) => r.prelude === ".print-only");
    expect(hidden.map((r) => [r.media, r.body.trim()])).toEqual([[[], "display: none;"]]);
    // the paper layer comes before motion, which keeps the last word
    const layers = files.find((f) => f.name === "index.css")!.css.match(/@layer ([^;{]+);/)?.[1]?.split(",").map((l) => l.trim());
    expect(layers?.slice(-2)).toEqual(["print", "motion"]);
  });

  it("writes the dark tokens the same twice", () => {
    const css = files.find((f) => f.name === "tokens.css")!.css.replace(/\/\*[\s\S]*?\*\//g, "");
    const block = (selector: string) => {
      const at = css.indexOf(selector);
      expect(at, selector).toBeGreaterThan(-1);
      const open = css.indexOf("{", at);
      return balanced(css, open).replace(/\s+/g, " ").trim();
    };
    const system = block(':root:not([data-theme="light"])');
    expect(system).toContain("--bg:");
    expect(block(':root[data-theme="dark"]'), "the [data-theme=dark] block differs from the prefers-color-scheme one").toBe(system);
  });
});
