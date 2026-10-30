import { useEffect, useState } from "react";

/** The phone layout's media query: the kit switches to sheets and selects below this width. */
export const PHONE_QUERY = "(max-width: 720px)";

/** Whether a media query matches, kept up to date as the window changes. False where there is no window. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}
