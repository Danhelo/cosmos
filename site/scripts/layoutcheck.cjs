// Journey layout check. Sweeps story time and fails (exit 1) when:
// - the page scrolls sideways;
// - an article (or anything inside it) leaves the viewport;
// - two beats' copy show together (story.ts fades one out, then the next in: never both at once);
// - from the first copy's end (story.ts PROBLEM_IN[1], 0.42) to the example copy's exit (MOMENTS.example.out[0])
//   a frame has no copy at 0.5 opacity or more, except within FADE_OUT of a boundary between beats, where one
//   beat's words hand over to the next's, and in WORDLESS, where the picture speaks alone (the study's words leave
//   as its land falls away, MOMENTS.study.copyOut, and the example's come in after the beat's start);
// - on phone, an article's copy reaches below 36% of the height (42% on screens under 700px tall); the
//   example's words and toggle are fixed and longer, so it may reach 44% (56% under 700px tall; its constellation sits under it);
// - on phone, from the first copy's end to the night, a camp's name leaves the frame (12px in), runs under the
//   copy, or touches another camp's name (the stage's `?probe` boxes).
// Usage: node scripts/layoutcheck.cjs [port] [width] [height] [reduced]  (needs Playwright, not a dependency)
// STEP (story time, default 0.05) sets the sweep's step.
const { chromium } = require("playwright");
const COPY_WHOLE = 0.42; // story.ts PROBLEM_IN[1] (desktop; on phone the copy is whole sooner)
const NIGHT = 9.24; // story.ts MOMENTS.study.darken[0]: the camps leave the land
const COPY_END = 10.9; // story.ts MOMENTS.example.out[0]
const BOUNDARIES = [1.7, 2.7, 3.9, 5.3, 6.4, 7.16, 7.88, 9.5]; // story.ts COPY_BEATS (each screen's `to`, but the last)
const PACE = 0.86; // story.ts PACE: viewports of scroll per unit of story time after the first unit
const STORY_END = 11.8; // story.ts STORY_END
const scrollOf = (s) => (s <= 1 ? s : 1 + (s - 1) * PACE); // story.ts scrollOf
// story.ts: from the study copy's exit (MOMENTS.study.copyOut[0]) to the example copy's entry (9.5 + XFADE).
const WORDLESS = [[9.1, 9.55]];
const FADE_OUT = 0.07; // the hand-over around a boundary where no copy need be at 0.5
const XFADE = 0; // story.ts: no cross-fade, so no two beats' words may ever show at once
const EXAMPLE_SHARE_TALL = 0.44;
const EXAMPLE_SHARE_SHORT = 0.56;
(async () => {
  const [port = "4173", w = "390", h = "844", reduced] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const page = await browser.newPage({ viewport: { width: +w, height: +h }, reducedMotion: reduced ? "reduce" : "no-preference" });
  await page.goto(`http://localhost:${port}/?probe`, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const geo = await page.evaluate(() => {
    const t = document.querySelector('section[aria-label="How Rover works"]');
    return { top: t.getBoundingClientRect().top + scrollY, vh: innerHeight, end: 0 };
  });
  geo.end = STORY_END;
  const phone = +w < 720;
  const share = +h < 700 ? 0.42 : 0.36;
  const problems = [];
  const step = +(process.env.STEP || 0.05);
  for (let i = 0; i * step <= geo.end + 1e-6; i++) {
    const s = Math.min(geo.end, i * step);
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), Math.round(geo.top + scrollOf(s) * geo.vh));
    // Long enough for the damped story time to settle on the scroll position.
    await page.waitForTimeout(+(process.env.WAIT || 220));
    const r = await page.evaluate(
      ({ phone, share, exampleShare, crossFade, labels }) => {
        const W = innerWidth, H = innerHeight;
        const out = { sideways: document.documentElement.scrollWidth > W, shown: [], issues: [], best: 0 };
        for (const a of document.querySelectorAll("article")) {
          const o = +getComputedStyle(a).opacity;
          out.best = Math.max(out.best, o);
          if (o <= 0.05) continue;
          const b = a.getBoundingClientRect();
          const id = a.getAttribute("aria-labelledby");
          out.shown.push({ id, o, b: [b.left, b.top, b.right, b.bottom] });
          const most = id === "example-title" ? Math.max(share, exampleShare) : share;
          if (phone && b.bottom > H * most + 1)
            out.issues.push(`${id} copy reaches ${Math.round(b.bottom)}px (> ${Math.round(most * 100)}% = ${Math.round(H * most)})`);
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
            const [A, B] = [out.shown[i], out.shown[j]];
            const [a, b] = [A.b, B.b];
            const meet = a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
            if (meet && !crossFade) out.issues.push(`${A.id} and ${B.id} show at once`);
          }
        const p = window.__roverProbe;
        if (labels && p) {
          const q = p.quiet;
          const names = Object.entries(p.boxes).filter(([k]) => k.startsWith("name-"));
          const shownOf = (k) => (p.camps.find((c) => "name-" + c.id === k) || {}).shown || 0;
          const live = names.filter(([k]) => shownOf(k) > 0.5);
          for (const [k, b] of live) {
            if (b.x < 12 - 0.5 || b.x + b.w > W - 12 + 0.5 || b.y + b.h > H - 4) out.issues.push(`${k} leaves the frame`);
            if (b.y < q.y + q.h - 2) out.issues.push(`${k} runs under the copy`);
          }
          for (let i = 0; i < live.length; i++)
            for (let j = i + 1; j < live.length; j++) {
              const [a, b] = [live[i][1], live[j][1]];
              if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.issues.push(`${live[i][0]} and ${live[j][0]} collide`);
            }
        }
        return out;
      },
      {
        phone,
        share,
        exampleShare: +h < 700 ? EXAMPLE_SHARE_SHORT : EXAMPLE_SHARE_TALL,
        crossFade: XFADE > 0 && !reduced && BOUNDARIES.some((b) => Math.abs(s - b) <= XFADE + 1e-6),
        labels: phone && s >= COPY_WHOLE && s < NIGHT,
      },
    );
    if (r.sideways) problems.push(`s=${s.toFixed(2)}: sideways scroll`);
    const handover =
      BOUNDARIES.some((b) => Math.abs(s - b) < FADE_OUT + 1e-6) || WORDLESS.some(([a, b]) => s >= a - 1e-6 && s <= b + 1e-6);
    if (s >= COPY_WHOLE - 1e-6 && s < COPY_END && !handover && r.best < 0.495) problems.push(`s=${s.toFixed(2)}: no copy above 0.5 opacity (best ${r.best.toFixed(2)})`);
    if (reduced && r.shown.length > 1) problems.push(`s=${s.toFixed(2)}: two beats' copy at once under reduced motion`);
    for (const i of r.issues) problems.push(`s=${s.toFixed(2)}: ${i}`);
  }
  await browser.close();
  const key = (p) =>
    p
      .replace(/^s=[\d.]+: /, "")
      .replace(/ \(-?\d+,-?\d+,-?\d+,-?\d+\)/, "")
      .replace(/reaches \d+px/, "reaches")
      .replace(/\(best [\d.]+\)/, "");
  const uniq = [...new Set(problems.map(key))];
  for (const u of uniq) {
    const at = problems.filter((p) => key(p) === u).map((p) => p.split(":")[0].slice(2));
    console.log(`FAIL ${u}  [s ${at[0]}..${at[at.length - 1]}, ${at.length}x]`);
  }
  console.log(`${w}x${h}${reduced ? " reduced" : ""}: ${uniq.length ? uniq.length + " problem(s)" : "ok"}`);
  process.exit(uniq.length ? 1 : 0);
})();
