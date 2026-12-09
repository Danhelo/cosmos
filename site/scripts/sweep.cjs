// Viewport screenshots across the page at story-time offsets (needs Playwright, not a dependency). Usage:
//   PORT=<port> node scripts/sweep.cjs <outDir> <width> <height> <s-list comma separated | "hero"> [reduced]
// "hero" means plain scroll from the top to s = 1.0 in 0.05-viewport steps; "end" from s = 8.4 (the night) to the foot.
const { chromium } = require("playwright");
(async () => {
  const [out, w, h, list, reducedArg] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const page = await browser.newPage({ viewport: { width: +w, height: +h }, reducedMotion: reducedArg ? "reduce" : "no-preference" });
  const logs = [];
  page.on("console", (m) => logs.push(m.type() + ": " + m.text()));
  page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
  await page.goto(`http://localhost:${process.env.PORT || 4173}/`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  const geo = await page.evaluate(() => {
    const t = document.querySelector('section[aria-label="How Rover works"]');
    return { trackTop: t.getBoundingClientRect().top + scrollY, vh: innerHeight, max: document.documentElement.scrollHeight - innerHeight, sw: document.documentElement.scrollWidth };
  });
  const ys = [];
  if (list === "hero") {
    for (let y = 0; y <= geo.trackTop + geo.vh * 1.0 + 1; y += geo.vh * 0.05) ys.push(Math.round(y));
  } else if (list === "end") {
    for (let y = geo.trackTop + 8.4 * geo.vh; y <= geo.max + 1; y += geo.vh * 0.05) ys.push(Math.min(geo.max, Math.round(y)));
  } else {
    for (const s of list.split(",").map(Number)) ys.push(Math.min(geo.max, Math.round(geo.trackTop + s * geo.vh)));
  }
  let i = 0;
  for (const y of ys) {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), y);
    await page.waitForTimeout(+(process.env.WAIT || 900));
    const s = ((y - geo.trackTop) / geo.vh).toFixed(2);
    await page.screenshot({ path: `${out}/${String(i).padStart(3, "0")}_y${y}_s${s}.png` });
    i++;
  }
  const ctx = await page.evaluate(() => document.querySelectorAll("canvas").length);
  console.log(JSON.stringify({ geo, shots: ys.length, canvases: ctx }));
  if (logs.length) console.log(logs.slice(0, 20).join("\n"));
  await browser.close();
})();
