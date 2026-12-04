// The app's link preview image and home screen icon, drawn from the brand mark in the dark theme's colours
// (web/src/styles/tokens.css) with the app's own Geist face: web/public/og.png (1200x630, what a pasted link
// shows; the server names it in og:image) and web/public/apple-touch-icon.png (180x180).
//
//   node scripts/make_brand_images.cjs
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const REPO = path.resolve(__dirname, "..");
const PUBLIC = path.join(REPO, "web", "public");
const FONTS = path.join(REPO, "web", "src", "assets", "fonts");
// The dark theme's tokens (tests/test_page_style.py checks the server pages' copy of them against tokens.css).
const C = { bg: "#070a14", border: "#1e2742", fg: "#eceffa", fg2: "#b7bfd9", muted: "#8d97b7", ring: "#c7d6ff", dot: "#ffffff" };

function font(weight) {
  const data = fs.readFileSync(path.join(FONTS, `geist-sans-latin-${weight}-normal.woff2`)).toString("base64");
  return `@font-face { font-family: Geist; font-weight: ${weight}; src: url(data:font/woff2;base64,${data}) format("woff2"); }`;
}

function mark(size) {
  return `<svg viewBox="0 0 16 16" width="${size}" height="${size}"><circle cx="8" cy="8" r="7.45" fill="none" stroke="${C.ring}" stroke-width="1.1"/><circle cx="8" cy="8" r="1.8" fill="${C.dot}"/></svg>`;
}

const STYLE = `${font(400)}${font(600)}
* { margin: 0; box-sizing: border-box; }
body { background: ${C.bg}; color: ${C.fg}; font-family: Geist, sans-serif; -webkit-font-smoothing: antialiased; }`;

const OG = `<!doctype html><style>${STYLE}
.card { width: 1200px; height: 630px; padding: 88px 96px; display: flex; flex-direction: column; justify-content: space-between;
  background: ${C.bg}; }
.brand { display: flex; align-items: center; gap: 28px; font-size: 88px; font-weight: 600; letter-spacing: -0.02em; }
.line { font-size: 44px; line-height: 1.3; color: ${C.fg2}; max-width: 900px; }
.foot { font-size: 28px; color: ${C.muted}; border-top: 2px solid ${C.border}; padding-top: 28px; }
</style><div class="card"><div class="brand">${mark(96)}<span>cosmos</span></div>
<p class="line">Share and read Inspect eval logs with your team: every run, sample and transcript.</p>
<p class="foot">Upload a folder of logs · compare runs · comment on any message</p></div>`;

const ICON = `<!doctype html><style>${STYLE}
.icon { width: 180px; height: 180px; display: grid; place-items: center; background: ${C.bg}; }
</style><div class="icon">${mark(120)}</div>`;

(async () => {
  const browser = await chromium.launch();
  for (const [html, file, width, height] of [
    [OG, "og.png", 1200, 630],
    [ICON, "apple-touch-icon.png", 180, 180],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(PUBLIC, file), clip: { x: 0, y: 0, width, height } });
    await page.close();
    console.log(`web/public/${file} (${width}x${height}, ${fs.statSync(path.join(PUBLIC, file)).size} bytes)`);
  }
  await browser.close();
})();
