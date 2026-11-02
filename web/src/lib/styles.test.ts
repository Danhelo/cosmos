// The style rules of the v2 UI refresh (docs/ui.md), read from the source with node's fs.
//
// Every rule holds in every file: a break anywhere fails the test, which names the file, the rule and how many
// places break it. The rules: colours only from tokens.css, each domain colour only where it means its thing,
// the type, radius and spacing scales, the three breakpoints, one disabled look, one ::backdrop, text rendered
// as text (no dangerouslySetInnerHTML, AGENTS.md) and inline styles only for values that come from data
// (INLINE_ALLOWED). web/package.json's dependencies stay those of the refresh base (PACKAGES).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const STYLES = join(SRC, "styles");

/** web/package.json's dependencies at the refresh base (ee04e5f): the refresh adds none (docs/ui.md). */
const PACKAGES = {
  dependencies: {
    "@tanstack/react-virtual": "3.13.12",
    "@xyflow/react": "12.8.6",
    "html-to-image": "1.11.11",
    react: "18.3.1",
    "react-dom": "18.3.1",
    "react-router-dom": "6.30.6",
  },
  devDependencies: {
    "@types/node": "22.18.0",
    "@types/react": "18.3.31",
    "@types/react-dom": "18.3.7",
    "@vitejs/plugin-react": "4.7.0",
    typescript: "5.9.3",
    vite: "6.4.4",
    vitest: "3.2.4",
  },
};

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
};

/** A tag's own hue (--tag-<hue>-*) belongs to that tag's rules (.tag-<hue>, .tag-dot-<hue>): elsewhere a colour
 * would gain a second meaning, as the @-mention bots' violet did beside the auditor's. */
/** The files besides ui/chip.css that may use the authorship colours. */
const AUTHOR_FILES = new Set(["ui/chip.css", "pages/transcript.css", "pages/diff.css", "pages/exposure.css", "pages/highlights.css", "pages/comments.css", "pages/sample.css"]);
const BREAKPOINTS = new Set([480, 720, 1100]);

// CSS's named colours (transparent and currentColor are not literal colours)
const NAMED = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" "),
);
const COLOUR_FUNCTIONS = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;

type Rule = { prelude: string; body: string; media: string[] };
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
      if (!body.includes("{")) out.push({ prelude: open.prelude, body, media: stack.map((s) => s.prelude).filter((p) => p.startsWith("@media")) });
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
] as const;
type RuleName = (typeof RULES)[number];
type Counts = Map<RuleName, Map<string, number>>;
function bump(counts: Counts, rule: RuleName, file: string, by = 1) {
  if (!by) return;
  const perFile = counts.get(rule)!;
  perFile.set(file, (perFile.get(file) ?? 0) + by);
}

function scan() {
  const files = walk(STYLES, ".css").map((p) => ({ name: relative(STYLES, p).split("\\").join("/"), css: readFileSync(p, "utf8") }));
  const literal: Record<string, string[]> = {};
  const counts: Counts = new Map(RULES.map((r) => [r, new Map<string, number>()]));
  for (const { name, css } of files) {
    const tokens = name === "tokens.css";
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
        if (/^(padding|margin)(-[a-z]+)*$|^(row-|column-)?gap$/.test(d.prop) && !hanging && parts(value).some((p) => !isSpacingToken(p) && p !== "inherit")) bump(counts, "spacing not a --s-* token", name);
        if (d.prop === "filter" && value.includes("brightness(")) bump(counts, "filter: brightness", name);
        // a fade on a disabled control; `opacity: 1` undoes the browser's own (a disabled select's) and is fine
        if (d.prop === "opacity" && value !== "1" && /:disabled|\[disabled\]/.test(d.prelude)) bump(counts, "opacity on :disabled", name);
      }
      if (rule.prelude.includes("::backdrop")) bump(counts, "::backdrop rules (one allowed)", name);
    }
    for (const m of css.matchAll(/@media[^{]*/g)) {
      for (const w of m[0].matchAll(/(?:min-|max-)?width\s*(?::|<=|>=|<|>)\s*(\d+)px/g)) if (!BREAKPOINTS.has(Number(w[1]))) bump(counts, "breakpoint not 480, 720 or 1100", name);
    }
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

  it("adds no npm dependency", () => {
    const pkg = JSON.parse(readFileSync(join(SRC, "..", "package.json"), "utf8"));
    expect({ dependencies: pkg.dependencies, devDependencies: pkg.devDependencies }).toEqual(PACKAGES);
  });

  it("keeps every rule in every file", () => {
    const broken: string[] = [];
    for (const [rule, perFile] of counts) {
      for (const [file, n] of perFile) {
        // the one ::backdrop rule is the kit's (ui/overlay.css)
        const allowed = rule === "::backdrop rules (one allowed)" && file === "ui/overlay.css" ? 1 : 0;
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
