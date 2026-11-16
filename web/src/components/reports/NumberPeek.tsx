// A checked number inside a sentence, with its evidence peek: hover or focus it and its margin note shows as a
// card, `Matches the logs` or `Differs from the logs` with the logs' count and measure; a click opens its runs.
import type { ReportCheck } from "../../api";
import { numberNote } from "../../lib/writeup";
import { ScopedLink } from "../ScopedLink";
import { cx, usePeek } from "../ui";
import { MarginNote } from "./MarginNotes";

export function NumberPeekLink({ check, text }: { check: Extract<ReportCheck, { kind: "number" }>; text: string }) {
  const { trigger, layer } = usePeek(() => <MarginNote note={numberNote(check, "card")} />);
  return (
    <>
      <ScopedLink to={check.url} className={cx("num num-link", check.status === "differs" && "num-differs")} {...trigger}>
        {text}
      </ScopedLink>
      {layer}
    </>
  );
}
