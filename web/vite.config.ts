/// <reference types="vitest/config" />
import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const backend = process.env.COSMOS_BACKEND ?? "http://localhost:8000";

/** The app version baked into the build and sent with feedback: VITE_COSMOS_VERSION, else the git commit. */
function appVersion(): string {
  const given = process.env.VITE_COSMOS_VERSION?.trim();
  if (given) return /^[0-9a-f]{40}$/.test(given) ? given.slice(0, 7) : given;
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return ""; // no git (a Docker build without the build arg): reports carry the server version only
  }
}

/** Vite copies all of public/ into the build; the mock's report and images (public/mock/) go only into the
 * mock build. */
function withoutMockFiles(): Plugin {
  let outDir = "";
  return {
    name: "cosmos-without-mock-files",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (process.env.VITE_MOCK !== "1") rmSync(resolve(outDir, "mock"), { recursive: true, force: true });
    },
  };
}

/** The faces nearly every page sets its text in (src/styles/base.css), preloaded from index.html. Fetched only once
 * a page first uses them, they could land after the page's data and swap in under text already drawn: a layout
 * shift as lines rewrap (the placeholder held the space of the text in the fallback face). src/main.tsx waits for
 * the same faces (FIRST_FACES, at most 3 s) before the first render, so the first frame is drawn in them too. */
const PRELOADED_FONTS = /^geist-sans-latin-(400|500|600)-normal|^ibm-plex-mono-latin-(400|500)-normal|^instrument-serif-latin-400-normal/;

function preloadFonts(): Plugin {
  let base = "/";
  return {
    name: "cosmos-preload-fonts",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const fonts = Object.values(ctx.bundle ?? {}).filter((f) => f.type === "asset" && f.fileName.endsWith(".woff2") && PRELOADED_FONTS.test(f.fileName.split("/").pop() ?? ""));
        return fonts.map((f) => ({ tag: "link", attrs: { rel: "preload", href: `${base}${f.fileName}`, as: "font", type: "font/woff2", crossorigin: "" }, injectTo: "head" as const }));
      },
    },
  };
}

/** React, React DOM and the router in a chunk of their own: they change far less often than the app, so a deploy
 * leaves that file cached. Everything else is split by route (src/pages/lazy.ts). */
function vendorChunk(id: string): string | undefined {
  return /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|cookie|set-cookie-parser)[\\/]/.test(id) ? "vendor" : undefined;
}

export default defineConfig({
  plugins: [react(), withoutMockFiles(), preloadFonts()],
  build: {
    rollupOptions: {
      output: { manualChunks: vendorChunk },
    },
  },
  define: {
    "import.meta.env.VITE_COSMOS_VERSION": JSON.stringify(appVersion()),
  },
  server: {
    proxy: {
      "/api": backend,
      "/auth": backend,
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
