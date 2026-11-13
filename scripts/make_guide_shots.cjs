// The screenshots of the in-app guide (`/guide`, `/guide/agents`): the mock app (`npm run build:mock`) at
// 1280x800 in the light and the dark theme, each view cropped to the part the guide talks about, saved as WebP
// under web/public/guide/<name>-<theme>.webp, with their sizes in web/src/lib/guide-shots.json (the page's
// width and height attributes). The app answers as https://cosmos.example.org (requests to it are served from
// the build), so the commands in the pictures name no local port. The welcome callout is dismissed first.
//
//   node scripts/make_guide_shots.cjs [--dist web/dist-mock] [--build] [--only NAME,...]
//
// --build runs `npm run build:mock` first (needs web/node_modules). Fails when the images pass BUDGET together.
"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { REPO, mockDist } = require("./browser_checks/mock.cjs");
const { followSystemTheme } = require("./browser_checks/theme.cjs");

const ORIGIN = "https://cosmos.example.org";
const OUT = path.join(REPO, "web", "public", "guide");
const SIZES = path.join(REPO, "web", "src", "lib", "guide-shots.json");
const VIEWPORT = { width: 1280, height: 800 };
const QUALITY = 0.78;
const BUDGET = 800 * 1024;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".json": "application/json", ".txt": "text/plain" };

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/** The union of the boxes of `selectors` (each its first visible match), grown by `pad` and kept on the page;
 * `max` caps the height, `from` starts it at another element's top. */
async function around(page, selectors, { pad = 12, maxHeight, x, width } = {}) {
  const boxes = [];
  for (const sel of selectors) {
    const box = await page.locator(sel).first().boundingBox();
    if (!box) throw new Error(`nothing to crop: ${sel}`);
    boxes.push(box);
  }
  const left = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const top = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const right = Math.max(...boxes.map((b) => b.x + b.width)) + pad;
  const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + pad;
  const clipX = x ?? left;
  const clipW = width ?? Math.min(right, VIEWPORT.width) - clipX;
  const clipH = Math.min(bottom - top, maxHeight ?? Infinity);
  return { x: Math.round(clipX), y: Math.round(top), width: Math.round(clipW), height: Math.round(clipH) };
}

const SHOTS = [
  {
    // the first-run panel of a project without runs: the upload commands and the CI option
    name: "upload",
    url: "/p/orbit-dev",
    ready: "main .first-run",
    clip: (page) => around(page, ["main .first-run"], { pad: 8 }),
  },
  {
    // the sidebar's switcher (spec 14), open over the top of the sidebar
    name: "switcher",
    url: "/p/ma-auto-evals",
    ready: "main .home-runs",
    steps: async (page) => {
      await page.locator("nav.app-nav .switcher > summary").click();
      await page.locator(".switcher-menu .switcher-list li").first().waitFor();
    },
    clip: async (page) => ({ ...(await around(page, ["nav.app-nav .switcher", ".switcher-menu"], { pad: 16 })), x: 0, y: 0 }),
  },
  {
    name: "runs",
    url: "/p/ma-auto-evals/runs",
    ready: "table.runs-table tbody tr",
    clip: (page) => around(page, ["main .page-split"], { pad: 0, maxHeight: 440 }),
  },
  {
    name: "run",
    url: "/runs/k7q2m4xa",
    ready: ".grid-table tbody tr",
    clip: (page) => around(page, ["main .page-head", "main .grid-table"], { pad: 12 }),
  },
  {
    name: "sample",
    url: "/samples/101",
    ready: "[id^=msg-]",
    clip: (page) => around(page, ["main .sample-head", "main .sample-tabs"], { pad: 12, maxHeight: 460, x: 0, width: VIEWPORT.width }).then((c) => ({ ...c, height: 460 })),
  },
  {
    name: "keys",
    url: "/samples/101",
    ready: "[id^=msg-]",
    steps: async (page) => {
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press("Shift+?");
      await page.locator("dialog.keys-dialog[open]").waitFor();
      await page.evaluate(() => document.activeElement?.blur());
    },
    clip: (page) => around(page, ["dialog.keys-dialog[open]"], { pad: 0, maxHeight: 640 }),
  },
  {
    name: "compare",
    url: "/runs/k7q2m4xa/compare",
    ready: ".verdict",
    clip: (page) => around(page, ["main .page-head", "main .verdict"], { pad: 12, maxHeight: 520 }).then((c) => ({ ...c, height: Math.min(520, VIEWPORT.height - c.y) })),
  },
  {
    // the side panel's Threads tab (spec 14, spec 18 §2.2) beside the transcript
    name: "comments",
    url: "/samples/101?panel=threads",
    ready: "aside.side-panel .threads-tab [class*=thread]",
    clip: (page) => around(page, ["aside.side-panel"], { pad: 8, maxHeight: 560 }),
  },
  {
    name: "share",
    url: "/samples/101",
    ready: "[id^=msg-]",
    steps: async (page) => {
      await page.locator("main .sample-head button:has-text('Share')").first().click();
      await page.locator("dialog[open]").waitFor();
      await page.evaluate(() => document.activeElement?.blur());
    },
    clip: (page) => around(page, ["dialog[open]"], { pad: 0, maxHeight: 640 }),
  },
  {
    name: "connect",
    url: "/settings/agents/connect",
    ready: ".client-guide .steps",
    clip: (page) => around(page, ["main .page-head", "main .client-guide"], { pad: 12, maxHeight: 560 }),
  },
  {
    name: "agents",
    url: "/p/ma-auto-evals/settings/agents",
    ready: ".agent-list .agent-card",
    clip: (page) => around(page, ["main .agents-page, main .shell-body"], { pad: 8, maxHeight: 560 }),
  },
];

/** Serve the build as ORIGIN: every request to it is answered from `dist` (unknown paths: the SPA). */
async function routeDist(context, dist) {
  await context.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    let file = path.join(dist, decodeURIComponent(url.pathname));
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, "index.html");
    await route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] ?? "application/octet-stream", body: fs.readFileSync(file) });
  });
}

/** A PNG as WebP, encoded by the browser itself (no image tool needed). */
async function toWebp(encoder, png) {
  const data = await encoder.evaluate(
    async ({ b64, quality }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d").drawImage(img, 0, 0);
      return { url: canvas.toDataURL("image/webp", quality), width: canvas.width, height: canvas.height };
    },
    { b64: png.toString("base64"), quality: QUALITY },
  );
  if (!data.url.startsWith("data:image/webp")) throw new Error("this browser cannot encode WebP");
  return { bytes: Buffer.from(data.url.split(",")[1], "base64"), width: data.width, height: data.height };
}

(async () => {
  if (process.argv.includes("--build")) execFileSync("npm", ["run", "build:mock"], { cwd: path.join(REPO, "web"), stdio: "inherit" });
  const dist = mockDist(arg("dist"));
  if (!dist) throw new Error("no mock build: run `npm run build:mock` in web/ (or pass --build)");
  const only = arg("only")?.split(",");
  fs.mkdirSync(OUT, { recursive: true });
  const sizes = fs.existsSync(SIZES) ? JSON.parse(fs.readFileSync(SIZES, "utf8")) : {};
  const browser = await chromium.launch();
  const encoder = await (await browser.newContext()).newPage();
  const problems = [];
  for (const theme of ["light", "dark"]) {
    const context = await followSystemTheme(await browser.newContext({ viewport: VIEWPORT, colorScheme: theme, deviceScaleFactor: 1, reducedMotion: "reduce" }));
    await routeDist(context, dist);
    await context.addInitScript(() => {
      try {
        localStorage.setItem("cosmos.guideDismissed", "1");
      } catch {
        // no storage: the callout would show, and the crops leave it out anyway
      }
    });
    for (const shot of SHOTS.filter((s) => !only || only.includes(s.name))) {
      const page = await context.newPage();
      page.on("pageerror", (err) => problems.push(`${shot.name}-${theme}: ${err.message}`));
      try {
        await page.goto(`${ORIGIN}${shot.url}`);
        await page.locator(shot.ready).first().waitFor({ timeout: 15000 });
        await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
        await page.evaluate(() => document.fonts.ready);
        if (shot.steps) await shot.steps(page);
        await page.waitForTimeout(250);
        const clip = await shot.clip(page);
        const png = await page.screenshot({ clip, animations: "disabled", caret: "hide" });
        const webp = await toWebp(encoder, png);
        fs.writeFileSync(path.join(OUT, `${shot.name}-${theme}.webp`), webp.bytes);
        const prev = sizes[shot.name];
        if (theme === "dark" && prev && (prev.width !== webp.width || prev.height !== webp.height)) {
          problems.push(`${shot.name}: the dark crop is ${webp.width}x${webp.height}, the light one ${prev.width}x${prev.height}`);
        }
        sizes[shot.name] = { width: webp.width, height: webp.height };
        console.log(`${shot.name}-${theme}.webp ${webp.width}x${webp.height} ${(webp.bytes.length / 1024).toFixed(1)} KB`);
      } catch (err) {
        problems.push(`${shot.name}-${theme}: ${err.message.split("\n")[0]}`);
      } finally {
        await page.close();
      }
    }
    await context.close();
  }
  await browser.close();
  const ordered = Object.fromEntries(SHOTS.map((s) => s.name).filter((n) => sizes[n]).map((n) => [n, sizes[n]]));
  fs.writeFileSync(SIZES, `${JSON.stringify(ordered, null, 2)}\n`);
  const total = fs.readdirSync(OUT).filter((f) => f.endsWith(".webp")).reduce((sum, f) => sum + fs.statSync(path.join(OUT, f)).size, 0);
  console.log(`total ${(total / 1024).toFixed(0)} KB in ${OUT} (budget ${BUDGET / 1024} KB)`);
  if (total > BUDGET) problems.push(`the screenshots take ${(total / 1024).toFixed(0)} KB, over ${BUDGET / 1024} KB`);
  for (const p of problems) console.log("PROBLEM", p);
  process.exit(problems.length ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
