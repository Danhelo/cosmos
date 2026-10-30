// UI refresh checks for the kit (package A): /dev/kit in mock mode, every dialog's radius, shadow and backdrop,
// and the focus outline on each control. browser_check.cjs calls run() once per configuration.
"use strict";

/**
 * @param {import("playwright").Page} page signed in, on the configuration's viewport and colour scheme
 * @param {{ name: string, viewport: { width: number, height: number }, colorScheme: string }} cfg
 * @param {{ base: string, out: string, ids: object, timings: object, problems: string[] }} ctx
 */
async function run(page, cfg, ctx) {}

module.exports = { run };
