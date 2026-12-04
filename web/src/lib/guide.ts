// The in-app guide (docs/SPEC.md "v2: Projects › Frontend routes", Guide): Getting started (`/guide`) and
// Connect an agent (`/guide/agents`). The commands and URLs they show, the MCP tools they list, their
// screenshots, and whether the welcome callout was dismissed. Pure, except the two storage helpers (try/catch).
import shots from "./guide-shots.json";
import { PRESETS, type Preset } from "./agents";
import { mcpUrl } from "./connect";

export const GUIDE_PATH = "/guide";
export const GUIDE_AGENTS_PATH = "/guide/agents";
export const GUIDE_GLOSSARY_PATH = "/guide/glossary";

/** The guide shell's sections (a section nav at the left, a select on phones). */
export const GUIDE_SECTIONS = [
  { to: GUIDE_PATH, label: "Getting started", end: true },
  { to: GUIDE_AGENTS_PATH, label: "Connect an agent" },
  { to: GUIDE_GLOSSARY_PATH, label: "Glossary" },
];

/** The first crumb of both guide pages. */
export const GUIDE_CRUMB = { label: "Guide", to: GUIDE_PATH };

/** The project in a command when none is known. Placeholders are capitals, never `<...>`, so a command pasted
 * before it is edited fails on the word instead of redirecting the shell. */
export const PROJECT_PLACEHOLDER = "PROJECT";

/** The project to name in commands: the one in view or opened last, else a placeholder. */
export function projectArg(slug: string | undefined | null): string {
  return slug || PROJECT_PLACEHOLDER;
}

/** The commands of "Upload a run", for the cosmos at `origin`. */
export function uploadCommands(origin: string, project: string | undefined | null) {
  const base = origin.replace(/\/+$/, "");
  const slug = projectArg(project);
  return {
    /** Asks for the API token (hidden) and keeps it, the URL and the project in ~/.config/cosmos/config.json. */
    login: `cosmos login --url ${base} --project ${slug}`,
    doctor: "cosmos doctor",
    /** Any Inspect eval: Inspect writes its logs to ./logs unless told otherwise. */
    inspectRun: "inspect eval TASK.py --model PROVIDER/MODEL",
    dryRun: "cosmos upload ./logs --dry-run",
    upload: "cosmos upload ./logs",
    /** One framework's runner, as an example: ma-auto-evals' offline audit (no model key, no cost). */
    frameworkRun: "uv run python -m orbit_audit.l1.run --mock --pr PR",
    frameworkUpload: "cosmos upload logs/live/RUN",
  };
}

/** Where the CI job writes its logs, and the upload action reads them. */
export const CI_RUN_DIR = "logs/ci";

/** A GitHub Actions job's last two steps (docs/ci-upload.md): run the eval into a known folder, then upload it. */
export function actionStep(origin: string, project: string | undefined | null): string {
  return [
    `- run: inspect eval TASK.py --model PROVIDER/MODEL --log-dir ${CI_RUN_DIR}`,
    "- uses: Danhelo/cosmos/action@v2",
    "  with:",
    `    run-dir: ${CI_RUN_DIR}`,
    `    url: ${origin.replace(/\/+$/, "")}`,
    `    project: ${projectArg(project)}`,
    "    token: ${{ secrets.COSMOS_TOKEN }}",
  ].join("\n");
}

/** The MCP endpoint (the site's own origin). */
export function guideMcpUrl(origin: string): string {
  return mcpUrl(origin);
}

/** What an app connected over MCP can do, by group (the server's tool registry, `cosmos.mcp.registry`;
 * `tests/test_guide.py` keeps the two lists the same). */
export const MCP_TOOLS: { label: string; tools: string[] }[] = [
  {
    label: "Find runs",
    tools: ["list_projects", "list_runs", "get_run", "list_samples", "get_health", "compare_runs", "list_reports", "get_report"],
  },
  {
    label: "Read transcripts",
    tools: ["get_sample", "get_messages", "get_message", "get_branch_tree", "get_branch_diff", "compare_samples", "get_timeline", "search"],
  },
  { label: "Interventions and notes", tools: ["list_interventions", "list_comments", "list_highlights", "list_tags"] },
  { label: "Results and chance checks", tools: ["get_results", "compare_cells", "get_judge_audit"] },
  { label: "L2 studies and claims", tools: ["list_studies", "get_study", "list_claims", "get_claim", "get_writeup"] },
  { label: "Write, if you allow it", tools: ["post_comment", "add_highlight", "tag", "untag", "add_page", "update_page"] },
];

/** The `cosmos agent run` presets that start on this server: with MCP off the bridge refuses every preset but
 * `--exec` (bridge.py `needs_mcp`), since the agent CLIs read runs over MCP. */
export function bridgePresets(mcp: boolean): Preset[] {
  return mcp ? PRESETS : PRESETS.filter((p) => p.id === "exec");
}

/** The tools only an agent's own token gets: its inbox of @-mentions and its answers. */
export const AGENT_TOOLS = ["inbox", "progress", "step", "reply", "ack", "fail", "whoami"];

export type GuideShot = keyof typeof shots;

/** A screenshot's size (written with the images by scripts/make_guide_shots.cjs). */
export function shotSize(name: GuideShot): { width: number; height: number } {
  return shots[name];
}

/** The screenshot's file for a theme, served by the app itself (its CSP keeps images same-origin). */
export function shotSrc(name: GuideShot, theme: "light" | "dark"): string {
  return `${GUIDE_PATH}/${name}-${theme}.webp`;
}

export const SHOT_NAMES = Object.keys(shots) as GuideShot[];

/** localStorage: "1" once the welcome callout was dismissed (or the guide opened from it). */
export const WELCOME_KEY = "cosmos.guideDismissed";

export function loadWelcomeDismissed(): boolean {
  try {
    return window.localStorage.getItem(WELCOME_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveWelcomeDismissed(): void {
  try {
    window.localStorage.setItem(WELCOME_KEY, "1");
  } catch {
    // storage blocked: the callout shows again on the next page load, and Dismiss hides it for this one
  }
}
