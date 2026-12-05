/* The beat copy's type, shared by every unit's copy so headlines and sentences match. Tokens only. */

/**
 * Beat headline: Instrument Serif. Phone 32px (30px under 380px wide, 28px on screens under 700px tall), so the
 * copy keeps to the top of the screen and the map has the rest; 40px at 720 wide up to 72px at 1440.
 */
export const TITLE =
  "text-balance max-[379px]:text-[30px] font-serif text-[32px] leading-[1.02] tracking-[-0.01em] font-normal text-fg max-[719px]:[@media(max-height:699px)]:text-[28px] max-[719px]:[@media(max-height:699px)]:leading-[1] min-[720px]:text-[clamp(40px,5vw,72px)] min-[720px]:leading-[0.98] min-[720px]:tracking-[-0.015em]";

/** Beat sentence: Geist 15px phone (14px under 380px wide, 14.5px under 700px tall), 20px desktop, fg-2. */
export const BODY =
  "mt-3 max-w-[30rem] text-pretty text-[15px] leading-[1.45] text-fg-2 max-[379px]:mt-2.5 max-[379px]:text-[14px] max-[379px]:leading-[1.4] max-[719px]:[@media(max-height:699px)]:mt-2.5 max-[719px]:[@media(max-height:699px)]:text-[14.5px] max-[719px]:[@media(max-height:699px)]:leading-[1.4] min-[720px]:mt-5 min-[720px]:text-[20px] min-[720px]:leading-[1.45]";
