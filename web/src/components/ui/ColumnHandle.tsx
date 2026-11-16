// The handle on a resizable column's left edge (a window splitter: role separator). Unseen at rest; a pointer
// drags it, and on focus the arrows step 16px (64 with Shift), Home and End go to the limits, and Enter or a
// double-click returns to the default. The width is the column's custom property (lib/columns.ts) on :root,
// written as the pointer moves and kept on release; the column's CSS clamps it, and the handle measures that
// clamp (probeLimits), so no limit is written twice. Everything runs on the element: no React state.
import { useLayoutEffect, useRef } from "react";
import { clampWidth, COLUMNS, dragWidth, keyWidth, saveColumnWidth, type ColumnKind, type ColumnLimits } from "../../lib/columns";

const KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End", "Enter"]);

/**
 * The column's narrowest and widest width as its CSS allows: the property set to 0 and to a huge width on
 * `scope` (:root by default), the column measured each time, then the property put back. Synchronous, so nothing
 * paints in between; it lays the page out twice, so call it on a press or a focus, never per move.
 */
export function probeLimits(column: HTMLElement, cssVar: string, scope: HTMLElement = document.documentElement): ColumnLimits {
  const style = scope.style;
  const previous = style.getPropertyValue(cssVar);
  style.setProperty(cssVar, "0px");
  const min = column.offsetWidth;
  style.setProperty(cssVar, "99999px");
  const max = column.offsetWidth;
  if (previous) style.setProperty(cssVar, previous);
  else style.removeProperty(cssVar);
  return { min, max: Math.max(min, max) };
}

/**
 * The first child of the column it resizes (`controls` is the column's id). `demo` (the kit's page) writes the
 * width on the column's parent instead of :root and keeps nothing.
 */
export function ColumnHandle({ kind, controls, demo = false }: { kind: ColumnKind; controls: string; demo?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const handle = ref.current;
    const column = handle?.parentElement;
    if (!handle || !column) return;
    const { cssVar } = COLUMNS[kind];
    const root = document.documentElement;
    const scope = demo ? (column.parentElement ?? root) : root;
    let limits: ColumnLimits = { min: 0, max: 0 };
    let drag: { id: number; w0: number; x0: number; x: number; w: number; previous: string } | null = null;
    let frame = 0;

    const width = () => column.offsetWidth;
    const setNow = (w: number) => {
      handle.setAttribute("aria-valuenow", String(w));
      handle.setAttribute("aria-valuetext", `${w} px`);
    };
    const measure = () => {
      limits = probeLimits(column, cssVar, scope);
      handle.setAttribute("aria-valuemin", String(limits.min));
      handle.setAttribute("aria-valuemax", String(limits.max));
      setNow(width());
    };
    const write = (w: number) => scope.style.setProperty(cssVar, `${w}px`);
    const save = (w: number | null) => {
      if (!demo) saveColumnWidth(kind, w);
    };

    const step = () => {
      frame = 0;
      if (!drag) return;
      drag.w = clampWidth(dragWidth(drag.w0, drag.x0, drag.x), limits.min, limits.max);
      write(drag.w);
      setNow(drag.w);
    };
    /** `settle` takes the pointer's last move first; without it the width last drawn is kept as it is. */
    const end = (keep: boolean, settle = true) => {
      if (!drag) return;
      const d = drag;
      if (frame) cancelAnimationFrame(frame);
      if (keep && settle) step();
      frame = 0;
      drag = null;
      window.removeEventListener("keydown", onDragKey, true);
      if (handle.hasPointerCapture(d.id)) handle.releasePointerCapture(d.id);
      delete handle.dataset.dragging;
      delete root.dataset.resizing;
      if (!keep) {
        if (d.previous) scope.style.setProperty(cssVar, d.previous);
        else scope.style.removeProperty(cssVar);
        setNow(width());
      } else if (d.w !== d.w0) save(d.w);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      // no text selection starts, and no focus moves to the handle (its focus line is for the keyboard)
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      window.addEventListener("keydown", onDragKey, true);
      measure();
      const w0 = width();
      drag = { id: e.pointerId, w0, x0: e.clientX, x: e.clientX, w: w0, previous: scope.style.getPropertyValue(cssVar) };
      handle.dataset.dragging = "";
      root.dataset.resizing = "";
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag.x = e.clientX;
      if (!frame) frame = requestAnimationFrame(step);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (drag && e.pointerId === drag.id) end(true);
    };
    // while a pointer drags, Esc cancels it and no other key reaches the page (a shortcut that hides the column)
    function onDragKey(e: KeyboardEvent) {
      if (!drag) return;
      if (e.key === "Escape") end(false);
      // the panel's own Esc and the page's shortcuts never see it
      e.preventDefault();
      e.stopPropagation();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      // Alt+Left and the like stay the browser's
      if (drag || !KEYS.has(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
      // a held key repeats on the limits its first press measured
      if (!e.repeat) measure();
      const next = keyWidth(width(), e.key, e.shiftKey, limits);
      if (next === null) return;
      if (next === "reset") reset();
      else {
        write(next);
        setNow(next);
        save(next);
      }
      // the panel's own Esc and the page's shortcuts never see it
      e.preventDefault();
      e.stopPropagation();
    };
    const reset = () => {
      scope.style.removeProperty(cssVar);
      save(null);
      setNow(width());
    };

    measure();
    // a column that changes under a drag (the window narrowed past the handle's breakpoint) ends it, keeping the
    // width the person last saw
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (!drag) setNow(width());
      else if (handle.getClientRects().length === 0 || width() !== drag.w) end(true, false);
    });
    observer?.observe(column);
    handle.addEventListener("pointerdown", onPointerDown);
    handle.addEventListener("pointermove", onPointerMove);
    handle.addEventListener("pointerup", onPointerUp);
    handle.addEventListener("pointercancel", onPointerUp);
    handle.addEventListener("lostpointercapture", onPointerUp);
    handle.addEventListener("keydown", onKeyDown);
    handle.addEventListener("dblclick", reset);
    handle.addEventListener("focus", measure);
    return () => {
      end(true);
      observer?.disconnect();
      handle.removeEventListener("pointerdown", onPointerDown);
      handle.removeEventListener("pointermove", onPointerMove);
      handle.removeEventListener("pointerup", onPointerUp);
      handle.removeEventListener("pointercancel", onPointerUp);
      handle.removeEventListener("lostpointercapture", onPointerUp);
      handle.removeEventListener("keydown", onKeyDown);
      handle.removeEventListener("dblclick", reset);
      handle.removeEventListener("focus", measure);
    };
  }, [kind, demo]);

  // aria-valuenow, -min, -max and -text are the effect's (measured), so a render never overwrites them
  return <div ref={ref} className="column-handle" role="separator" aria-orientation="vertical" aria-label={COLUMNS[kind].label} aria-controls={controls} tabIndex={0} />;
}
