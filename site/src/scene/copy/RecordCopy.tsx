/*
 * Unit "fork": the thirteen operation names, quiet, under the record beat's sentence on desktop
 * (hidden on phone, where the sentence says "thirteen"). An operation turns fg once its record is
 * on the ledger (beneath this column on a tall desktop), so the list and the ledger read as one thing.
 */
import { ops } from "@/lib/facts";
import { cn } from "@/lib/utils";

import { useControls } from "../hooks";
import { ledgerMask, ledgerOps } from "./Ledger";

export function OpsList() {
  const mask = useControls((c) => ledgerMask(c.s, c.forkShown));
  const onLedger = ledgerOps(mask);
  return (
    <ul
      aria-label="The thirteen operations"
      className="mt-7 hidden list-none columns-2 gap-x-8 p-0 font-mono text-[12px] leading-[1.7] lg:block"
    >
      {ops.map((op) => (
        <li
          key={op}
          className={cn(
            "transition-colors duration-300 ease-out-soft motion-reduce:transition-none",
            onLedger.includes(op) ? "text-fg" : "text-muted",
          )}
        >
          {op}
        </li>
      ))}
    </ul>
  );
}
