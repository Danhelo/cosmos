// The Ledger tab's budget bar (spec 17 §2.6): what was spent against the budget, capped at the whole bar. Its
// width comes from the ledger, the one inline style of the study page.
import { spendLine } from "../../lib/studies";

export function BudgetBar({ spent, budget }: { spent: number; budget: number }) {
  const share = budget > 0 ? Math.min(1, Math.max(0, spent / budget)) : 1;
  return (
    <div className="budget-bar" role="img" aria-label={`${spendLine(spent, budget)} spent`}>
      <span className="budget-bar-fill" style={{ width: `${(share * 100).toFixed(2)}%` }} />
    </div>
  );
}
