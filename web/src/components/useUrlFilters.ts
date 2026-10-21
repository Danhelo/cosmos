import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { applyFilters, readFilters, type Filters } from "../lib/filters";

/** URL-backed filter state: `filters` reads from the query string, `set` patches it. */
export function useUrlFilters<K extends string>(keys: readonly K[]) {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => readFilters(params, keys), [params, keys]);
  const set = useCallback(
    (patch: Partial<Record<K, string | undefined>>, replace = false) => setParams((prev) => applyFilters(prev, patch), { replace }),
    [setParams],
  );
  return [filters, set] as [Filters<K>, typeof set];
}
