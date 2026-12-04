import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INSTALL_CLI } from "./agents";
import { actionStep, AGENT_TOOLS, bridgePresets, CI_RUN_DIR, GUIDE_SECTIONS, guideMcpUrl, MCP_TOOLS, projectArg, SHOT_NAMES, shotSize, shotSrc, uploadCommands } from "./guide";

const PUBLIC = join(__dirname, "..", "..", "public");

describe("guide", () => {
  it("names the project in commands, or a placeholder in capitals", () => {
    expect(projectArg("ma-auto-evals")).toBe("ma-auto-evals");
    expect(projectArg(undefined)).toBe("PROJECT");
    const cmd = uploadCommands("https://cosmos.example.org/", "playground");
    expect(cmd.login).toBe("cosmos login --url https://cosmos.example.org --project playground");
    // plain Inspect first: its logs folder is the run; a framework's runner comes after, as an example
    expect(cmd.inspectRun).toBe("inspect eval TASK.py --model PROVIDER/MODEL");
    expect(cmd.upload).toBe("cosmos upload ./logs");
    expect(cmd.frameworkUpload).toBe("cosmos upload logs/live/RUN");
    // pasted before it is edited, a command never redirects the shell
    for (const text of [...Object.values(uploadCommands("https://x.org", null)), actionStep("https://x.org", null)]) expect(text).not.toMatch(/[<>]/);
  });

  it("writes the upload action's step with the server and the project", () => {
    const step = actionStep("https://cosmos.example.org", "playground");
    const lines = step.split("\n");
    expect(lines[1]).toBe("- uses: Danhelo/cosmos/action@v2");
    // the job writes its logs where the action reads them
    expect(lines[0]).toBe(`- run: inspect eval TASK.py --model PROVIDER/MODEL --log-dir ${CI_RUN_DIR}`);
    expect(step).toContain(`    run-dir: ${CI_RUN_DIR}\n`);
    expect(step).toContain("    url: https://cosmos.example.org\n    project: playground\n");
    expect(step).toContain("token: ${{ secrets.COSMOS_TOKEN }}");
  });

  it("installs the CLI from PyPI", () => {
    expect(INSTALL_CLI).toBe("uv tool install cosmos-evals");
  });

  it("points apps at the site's own MCP endpoint", () => {
    expect(guideMcpUrl("https://cosmos.example.org")).toBe("https://cosmos.example.org/mcp");
  });

  it("offers only --exec to the bridge when the server has MCP off", () => {
    expect(bridgePresets(true).map((p) => p.id)).toEqual(["claude", "codex", "gemini", "acp", "exec"]);
    expect(bridgePresets(false).map((p) => p.id)).toEqual(["exec"]);
  });

  it("lists each MCP tool once", () => {
    const all = [...MCP_TOOLS.flatMap((g) => g.tools), ...AGENT_TOOLS];
    expect(new Set(all).size).toBe(all.length);
  });

  it("has three pages in its shell", () => {
    expect(GUIDE_SECTIONS.map((s) => s.to)).toEqual(["/guide", "/guide/agents", "/guide/glossary"]);
  });

  it("has every screenshot in both themes, small, at the size the page says", () => {
    expect(SHOT_NAMES.length).toBeGreaterThanOrEqual(10);
    const files = readdirSync(join(PUBLIC, "guide"));
    let total = 0;
    for (const name of SHOT_NAMES) {
      for (const theme of ["light", "dark"] as const) {
        const file = join(PUBLIC, shotSrc(name, theme));
        const bytes = readFileSync(file);
        // RIFF....WEBPVP8X: the width and height minus one, 24 bits each, at offset 24
        expect(bytes.subarray(8, 12).toString("latin1"), file).toBe("WEBP");
        if (bytes.subarray(12, 16).toString("latin1") === "VP8X") {
          expect([bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1], file).toEqual([shotSize(name).width, shotSize(name).height]);
        }
        total += statSync(file).size;
      }
    }
    // nothing left over from a screenshot the page no longer shows
    expect(files.sort()).toEqual(SHOT_NAMES.flatMap((n) => [`${n}-dark.webp`, `${n}-light.webp`]).sort());
    expect(total).toBeLessThan(800 * 1024);
  });
});
