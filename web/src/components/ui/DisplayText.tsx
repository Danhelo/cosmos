import { Fragment } from "react";
import { splitDisplay } from "../../lib/displayIds";

/**
 * Text for serif display (a claim, a finding, an agent answer's lead, a write-up heading) with its ids in the
 * mono face and its numbers in the sans face, so V1, r11 and C0 never read as "Vl", "rll" and "CO".
 */
export function DisplayText({ text }: { text: string }) {
  return (
    <>
      {splitDisplay(text).map((p, i) =>
        p.kind === "text" ? (
          <Fragment key={i}>{p.text}</Fragment>
        ) : (
          <span key={i} className={p.kind === "id" ? "display-id" : "display-num"}>
            {p.text}
          </span>
        ),
      )}
    </>
  );
}
