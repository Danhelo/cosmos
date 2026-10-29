/// <reference types="vitest/config" />
import { execSync } from "node:child_process";
import { defineConfig } from "vite";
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

export default defineConfig({
  plugins: [react()],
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
