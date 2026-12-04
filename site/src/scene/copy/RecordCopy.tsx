/*
 * Unit "fork": the thirteen operation names in the record beat's reading order. Seen, they are the
 * map's key in its lower right (Ledger.tsx, desktop), where an operation lights as the rover tries it;
 * on the phone the sentence's "thirteen" carries the fact. Here they are for a screen reader, after the
 * sentence that names them.
 */
import { ops } from "@/lib/facts";

export function OpsList() {
  return (
    <ul aria-label="The thirteen operations" className="sr-only">
      {ops.map((op) => (
        <li key={op}>{op}</li>
      ))}
    </ul>
  );
}
