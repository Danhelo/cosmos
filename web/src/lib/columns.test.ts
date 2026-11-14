import { describe, expect, it } from "vitest";
import { applyColumnWidths, BIG_STEP, clampWidth, COLUMNS, dragWidth, keyWidth, parseWidth, readColumnWidths, STEP } from "./columns";

const LIMITS = { min: 360, max: 688 };

describe("column widths", () => {
  it("clamps to whole pixels, and to the min when the max is under it", () => {
    expect(clampWidth(440.4, 360, 688)).toBe(440);
    expect(clampWidth(440.6, 360, 688)).toBe(441);
    expect(clampWidth(100, 360, 688)).toBe(360);
    expect(clampWidth(900, 360, 688)).toBe(688);
    expect(clampWidth(500, 400, 300)).toBe(400);
  });

  it("widens as the pointer moves left", () => {
    expect(dragWidth(440, 1000, 900)).toBe(540);
    expect(dragWidth(440, 1000, 1100)).toBe(340);
  });

  it("steps with the arrows, jumps with Home and End, and resets with Enter", () => {
    expect(STEP).toBe(16);
    expect(BIG_STEP).toBe(64);
    expect(keyWidth(440, "ArrowLeft", false, LIMITS)).toBe(456);
    expect(keyWidth(440, "ArrowRight", false, LIMITS)).toBe(424);
    expect(keyWidth(440, "ArrowLeft", true, LIMITS)).toBe(504);
    expect(keyWidth(440, "ArrowRight", true, LIMITS)).toBe(376);
    expect(keyWidth(440, "Home", false, LIMITS)).toBe(360);
    expect(keyWidth(440, "End", false, LIMITS)).toBe(688);
    expect(keyWidth(440, "Enter", false, LIMITS)).toBe("reset");
    expect(keyWidth(440, "a", false, LIMITS)).toBeNull();
    expect(keyWidth(680, "ArrowLeft", false, LIMITS)).toBe(688);
    expect(keyWidth(370, "ArrowRight", true, LIMITS)).toBe(360);
  });

  it("keeps only whole widths between 200 and 4000", () => {
    expect(parseWidth("440")).toBe(440);
    expect(parseWidth("200")).toBe(200);
    expect(parseWidth("4000")).toBe(4000);
    for (const junk of ["12.5", "abc", "100", "5000", "", " 440", "-440", "440px"]) expect(parseWidth(junk)).toBeNull();
    expect(parseWidth(null)).toBeNull();
  });

  it("reads each stored width, and nothing from a storage that throws", () => {
    const stored: Record<string, string> = { "cosmos.column.panel": "600", "cosmos.column.reports": "junk", "cosmos.column.notes": "420" };
    expect(readColumnWidths((key) => stored[key] ?? null)).toEqual({ panel: 600, notes: 420 });
    expect(
      readColumnWidths(() => {
        throw new Error("blocked");
      }),
    ).toEqual({});
  });

  it("sets the property of each kind with a width and removes the others", () => {
    const props = new Map<string, string>([["--col-notes", "300px"]]);
    const style = {
      setProperty: (name: string, value: string | null) => void props.set(name, value ?? ""),
      removeProperty: (name: string) => {
        props.delete(name);
        return "";
      },
    };
    applyColumnWidths(style, { panel: 600, reports: 480 });
    expect(Object.fromEntries(props)).toEqual({ "--col-panel": "600px", "--col-reports": "480px" });
    applyColumnWidths(style, {});
    expect(props.size).toBe(0);
  });

  it("names each column's property, key and label", () => {
    expect(COLUMNS.panel).toEqual({ cssVar: "--col-panel", storageKey: "cosmos.column.panel", label: "Side panel width" });
    expect(COLUMNS.reports.label).toBe("Reports width");
    expect(COLUMNS.notes.label).toBe("Notes and details width");
  });
});
