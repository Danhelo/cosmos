import { useEffect, useState } from "react";

/** The phone layout's media query: the kit switches to sheets and selects below this width. */
export const PHONE_QUERY = "(max-width: 720px)";

/** Wide enough for a side column beside the content (the 1100 breakpoint: two columns become one below it). */
export const COLUMNS_QUERY = "(min-width: 1101px)";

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

/** Whether the phone layout is on (PHONE_QUERY). Use it, not a literal query, so pages switch where the CSS does. */
export function usePhone(): boolean {
  return useMediaQuery(PHONE_QUERY);
}
