import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GLOSSARY, GLOSSARY_GROUPS, glossaryEntry, glossaryHref } from "./glossary";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("glossary", () => {
  it("has one entry per id, each in a known group, each defined in a sentence or two", () => {
    const ids = GLOSSARY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const groups = new Set(GLOSSARY_GROUPS.map((g) => g.id));
    for (const e of GLOSSARY) {
      expect(groups.has(e.group), e.id).toBe(true);
      expect(e.definition.length, e.id).toBeLessThan(320);
      expect(e.definition.endsWith("."), e.id).toBe(true);
    }
  });

  it("links an entry to its anchor on the Glossary page and refuses an unknown id", () => {
    expect(glossaryHref("off-seat")).toBe("/guide/glossary#off-seat");
    expect(() => glossaryEntry("no-such-word")).toThrow();
  });

  it("knows every word the app marks with <Term id>", () => {
    const used = sources(join(__dirname, "..")).flatMap((file) => [...readFileSync(file, "utf8").matchAll(/<Term id="([^"]+)"/g)].map((m) => m[1]!));
    expect(used.length).toBeGreaterThan(5);
    for (const id of used) expect(() => glossaryEntry(id), id).not.toThrow();
  });

  it("defines the health levels by their on-screen names, with the API's words as other spellings", () => {
    expect(glossaryEntry("unflagged").aka).toContain("clean");
    expect(glossaryEntry("warning").aka).toContain("notice");
    expect(glossaryEntry("problem").aka).toContain("dirty");
  });
});
