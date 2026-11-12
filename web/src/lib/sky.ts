// The open sky (RULINGS, fourth round): the still stars and the twinkle show only while the root element carries
// data-sky="open", which an open layout sets while it is mounted (the focused and review shells, /setup, a page
// that is not found outside the app shell, a project's first run). Every other page of the app shell keeps the
// two glows only.
import { useEffect } from "react";

type Root = { dataset: DOMStringMap };

/** Counts who holds the sky open on `root`: `open()` returns its release, and the last release closes it. */
export function createOpenSky(root: () => Root | undefined) {
  let holders = 0;
  return {
    open(): () => void {
      holders += 1;
      const el = root();
      if (el) el.dataset.sky = "open";
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders -= 1;
        const now = root();
        if (holders === 0 && now) delete now.dataset.sky;
      };
    },
    holders: () => holders,
  };
}

const sky = createOpenSky(() => (typeof document === "undefined" ? undefined : document.documentElement));

/** Holds the sky open while the component is mounted and `on` is true (two holders never clear each other). */
export function useOpenSky(on = true): void {
  useEffect(() => (on ? sky.open() : undefined), [on]);
}
