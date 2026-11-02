import { useEffect, useState } from "react";

/** The phone layout's media query: the kit switches to sheets and selects below this width. */
export const PHONE_QUERY = "(max-width: 720px)";

/**
 * Wide enough for a side column beside the content: the exact complement of the CSS's `(max-width: 1100px)`,
 * where two columns become one, so a fractional width (browser zoom) between 1100 and 1101 matches one of them.
 */
export const COLUMNS_QUERY = "(width > 1100px)";

/** A screen without hover (touch): the kit raises small controls to `--h-touch-sm` there. */
export const TOUCH_QUERY = "(hover: none)";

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

/** Whether the screen has no hover (TOUCH_QUERY), so pointing at small targets is hard. */
export function useTouch(): boolean {
  return useMediaQuery(TOUCH_QUERY);
}
