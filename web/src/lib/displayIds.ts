// Instrument Serif draws "1" like a lowercase l and "0" like a capital O, so in serif display type V1 reads
// "Vl", r11 "rll" and C0 "CO". Display text is split here: a token with a digit and a letter (an id, a
// revision, a variant: V1, r11, exp-1, branch-2) is set in the mono face, a number without letters (17/20, 84%,
// #4) in the sans face, and the prose around them stays in the serif (docs/ui.md, "Authored text").

export type DisplayPart = { kind: "text" | "id" | "num"; text: string };

// a word: letters, digits and the joiners ids use inside them (exp-1, 17/20, 0.69, run:3)
const WORD = /[\p{L}\p{N}_#%][\p{L}\p{N}_#%\-./:]*/gu;
const TRAILING = /[-./:]+$/;

/** `text` cut into runs of prose, ids and numbers; joining the parts' text gives `text` back. */
export function splitDisplay(text: string): DisplayPart[] {
  const parts: DisplayPart[] = [];
  let at = 0;
  const push = (kind: DisplayPart["kind"], s: string) => {
    if (!s) return;
    const last = parts[parts.length - 1];
    if (last && last.kind === kind && kind === "text") last.text += s;
    else parts.push({ kind, text: s });
  };
  for (const m of text.matchAll(WORD)) {
    const word = m[0].replace(TRAILING, "");
    if (!/\p{N}/u.test(word)) continue;
    push("text", text.slice(at, m.index));
    push(/\p{L}/u.test(word) ? "id" : "num", word);
    at = m.index! + word.length;
  }
  push("text", text.slice(at));
  return parts;
}
