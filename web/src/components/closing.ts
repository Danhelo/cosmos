import { useEffect, useRef, useState } from "react";

/**
 * For a dialog that is mounted only while it shows: `close` first closes the kit's Dialog (which then gives
 * focus back to what opened it; it cannot once removed from the page), and calls `then` on the next render,
 * where the caller unmounts it.
 */
export function useCloseThen<T = void>(then: (value: T) => void): { open: boolean; close: (value: T) => void } {
  const [closed, setClosed] = useState<{ value: T } | null>(null);
  const latest = useRef(then);
  latest.current = then;
  useEffect(() => {
    if (closed) latest.current(closed.value);
  }, [closed]);
  return { open: closed === null, close: (value: T) => setClosed((c) => c ?? { value }) };
}
