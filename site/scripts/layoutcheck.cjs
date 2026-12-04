// Journey layout check. Fails (exit 1) when two beat articles with opacity > 0.05 intersect at once, when an
// article (or anything inside it) leaves the viewport, when the page scrolls sideways, or, on phone, when an
// article's own copy reaches below 42% of the viewport's height.
// Usage: node scripts/layoutcheck.cjs [port] [width] [height] [reduced]  (needs Playwright, not a dependency)
const { chromium } = require("playwright");
(async () => {
  const [port = "4173", w = "390", h = "844", reduced] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const page = await browser.newPage({ viewport: { width: +w, height: +h }, reducedMotion: reduced ? "reduce" : "no-preference" });
  await page.goto(`http://localhost:${port}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const geo = await page.evaluate(() => {
    const t = document.querySelector('section[aria-label="How Rover works"]');
    return { top: t.getBoundingClientRect().top + scrollY, vh: innerHeight, end: t.offsetHeight / innerHeight - 1 };
  });
  const problems = [];
  const step = +(process.env.STEP || 0.03);
  for (let s = 0; s <= geo.end + 1e-6; s += step) {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), Math.round(geo.top + s * geo.vh));
    await page.waitForTimeout(60);
    const r = await page.evaluate((phone) => {
      const W = innerWidth, H = innerHeight;
      const out = { sideways: document.documentElement.scrollWidth > W, shown: [], issues: [] };
      for (const a of document.querySelectorAll("article")) {
        const o = +getComputedStyle(a).opacity;
        if (o <= 0.05) continue;
        const b = a.getBoundingClientRect();
        const id = a.getAttribute("aria-labelledby");
        out.shown.push({ id, b: [b.left, b.top, b.right, b.bottom] });
        if (phone && b.bottom > H * 0.42 + 1) out.issues.push(`${id} copy reaches ${Math.round(b.bottom)}px (> 42% = ${Math.round(H * 0.42)})`);
        for (const el of [a, ...a.querySelectorAll("*")]) {
          const e = el.getBoundingClientRect();
          if (!e.width || !e.height || el.closest(".sr-only") || getComputedStyle(el).position === "fixed") continue;
          if (e.left < -0.5 || e.right > W + 0.5 || e.top < -0.5 || e.bottom > H + 0.5) {
            out.issues.push(`${id}: <${el.tagName.toLowerCase()}${el.className ? " ." + String(el.className).split(" ")[0] : ""}> leaves the viewport (${Math.round(e.left)},${Math.round(e.top)},${Math.round(e.right)},${Math.round(e.bottom)})`);
            break;
          }
        }
      }
      for (let i = 0; i < out.shown.length; i++)
        for (let j = i + 1; j < out.shown.length; j++) {
          const [a, b] = [out.shown[i].b, out.shown[j].b];
          if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) out.issues.push(`${out.shown[i].id} and ${out.shown[j].id} overlap`);
        }
      return out;
    }, +w < 720);
    if (r.sideways) problems.push(`s=${s.toFixed(2)}: sideways scroll`);
    for (const i of r.issues) problems.push(`s=${s.toFixed(2)}: ${i}`);
  }
  await browser.close();
  const key = (p) => p.replace(/^s=[\d.]+: /, "").replace(/ \(-?\d+,-?\d+,-?\d+,-?\d+\)/, "").replace(/reaches \d+px/, "reaches");
  const uniq = [...new Set(problems.map(key))];
  for (const u of uniq) {
    const at = problems.filter((p) => key(p) === u).map((p) => p.split(":")[0].slice(2));
    console.log(`FAIL ${u}  [s ${at[0]}..${at[at.length - 1]}, ${at.length}x]`);
  }
  console.log(`${w}x${h}${reduced ? " reduced" : ""}: ${uniq.length ? uniq.length + " problem(s)" : "ok"}`);
  process.exit(uniq.length ? 1 : 0);
})();
