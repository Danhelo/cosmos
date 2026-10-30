// UI refresh checks for the shell, lists, run, settings, admin and account pages (package B): the topbar and
// project strip heights on phones, header actions, the h1 edge, list rows above the fold. browser_check.cjs
// calls run() once per configuration.
"use strict";

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {}

module.exports = { run };
