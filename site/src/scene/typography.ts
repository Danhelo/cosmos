/* The beat copy's type, shared by every unit's copy so headlines and sentences match. Tokens only. */

/** Beat headline: Instrument Serif, 40px at 390 up to 72px at 1440. */
export const TITLE =
  "text-balance font-serif text-[clamp(40px,5vw,72px)] leading-[0.98] tracking-[-0.015em] font-normal text-fg";

/** Beat sentence: Geist 17px phone, 20px desktop, fg-2. */
export const BODY = "mt-5 max-w-[30rem] text-pretty text-[17px] leading-[1.5] text-fg-2 sm:text-[20px] sm:leading-[1.45]";

/** A number or result inside a sentence: amber, tabular. */
export const FIGURE = "text-amber tabular-nums";

/** Anything that comes from a log: op names, branch ids, commands. */
export const MONO = "font-mono text-[12px] leading-[1.6] sm:text-[13px]";
