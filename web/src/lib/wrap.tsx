import { Fragment, type ReactNode } from "react";

const LONG_WORD = 20;
const MARK = "\u0000";

/** `name` split after each run of `_`, `-` or `/`: the places an identifier like release_pressure may wrap. */
export function nameSegments(name: string): string[] {
  return name.match(/[^_\-/]*[_\-/]*/g)?.filter(Boolean) ?? [];
}

/**
 * `name` with a <wbr> after each `_`, `-` and `/`, so a narrow column wraps it between segments
 * ("release_" / "pressure") instead of mid-word; CSS `overflow-wrap` breaks a segment only when it
 * alone is too wide. In a name with spaces only words over LONG_WORD characters (a long branch name)
 * get them: the spaces are the better places to wrap, and mfa_rumor stays whole. Copying the text gives
 * the name unchanged.
 */
export function breakable(name: string): ReactNode {
  const spaced = /\s/.test(name);
  const words = name.split(/(\s+)/).map((word) => (spaced && word.length <= LONG_WORD ? word : nameSegments(word).join(MARK)));
  const parts = words.join("").split(MARK);
  if (parts.length < 2) return name;
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 ? <wbr /> : null}
    </Fragment>
  ));
}
