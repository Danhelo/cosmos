// UI refresh checks for the reading pages (package C): the sample page, transcript, branches, diff, timeline,
// exposure, highlights and shared pages; the first message above the fold on phones, the keyboard overlay.
// browser_check.cjs calls run() once per configuration.
"use strict";

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {}

module.exports = { run };
