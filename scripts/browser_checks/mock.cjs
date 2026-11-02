// A mock-mode build (`npm run build:mock`: the app with its API answered in the browser) served on a free
// loopback port, for the checks that can run without a server: kit.cjs's /dev/kit and contrast.cjs's command
// line. Not a check itself; browser_check.cjs does not load it.
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const REPO = path.resolve(__dirname, "..", "..");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};

/** The mock build to use: `dir`, else KIT_DIST, else web/dist-mock; null when it has no index.html. */
function mockDist(dir) {
  const found = path.resolve(dir || process.env.KIT_DIST || path.join(REPO, "web", "dist-mock"));
  return fs.existsSync(path.join(found, "index.html")) ? found : null;
}

/** Serves `dist` on a free loopback port, every unknown path answered with index.html (the SPA). */
function serve(dist) {
  const server = http.createServer((req, res) => {
    let file = path.join(dist, decodeURIComponent(req.url.split("?")[0]));
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dist, "index.html");
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

module.exports = { REPO, mockDist, serve };
