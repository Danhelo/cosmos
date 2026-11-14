// The controls that lead to blind review (RULINGS, sixth round): `useStartBlind` starts it and then opens the
// review page, `useBlindClick` does the same for a link's plain click (the link keeps its `href`, so a new tab
// still works: the review page starts blind review itself). A failed start shows the kit's error toast, or calls
// `onFailed` where the place already has an inline alert.
import { useCallback, useRef, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { plainClick, START_FAILED, startBlindReview } from "../lib/blind";
import { useToast } from "./ui";

export function useStartBlind(onFailed?: () => void): (slug: string, claim?: number | null) => Promise<boolean> {
  const navigate = useNavigate();
  const toast = useToast();
  const busy = useRef(false);
  return useCallback(
    async (slug: string, claim?: number | null) => {
      if (busy.current) return false;
      busy.current = true;
      try {
        return await startBlindReview(slug, claim, {
          start: api.startBlind,
          open: (path) => navigate(path),
          failed: onFailed ?? (() => toast({ tone: "danger", message: START_FAILED })),
        });
      } finally {
        busy.current = false;
      }
    },
    [navigate, toast, onFailed],
  );
}

/** A link's `onClick` that starts blind review of `slug` (at `claim`) before it opens. */
export function useBlindClick(slug: string, claim?: number | null, onFailed?: () => void): (e: MouseEvent<HTMLAnchorElement>) => void {
  const start = useStartBlind(onFailed);
  return useCallback(
    (e: MouseEvent<HTMLAnchorElement>) => {
      if (!plainClick(e)) return;
      e.preventDefault();
      void start(slug, claim);
    },
    [start, slug, claim],
  );
}
