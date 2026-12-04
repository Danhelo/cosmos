import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles/index.css";
import { App } from "./App";
import { AppBoundary } from "./components/ErrorBoundary";
import { RouteMark } from "./components/RouteMark";
import { installPrintPrep } from "./components/Print";
import { ScrollMemory } from "./components/ScrollMemory";
import { Sky } from "./components/Sky";
import { applyColumnWidths, loadColumnWidths } from "./lib/columns";
import { installErrorCapture } from "./lib/feedback";
import { sharedToken } from "./lib/share";
import { SharedApp } from "./pages/SharedApp";

// A share link's pages run under /s/<token>: in-app links stay inside it, and nothing asks who is signed in.
const token = sharedToken(window.location.pathname);
// The last few errors go with a feedback report (shown before it is sent); a shared page sends none.
if (!token) installErrorCapture();
// The person's column widths (lib/columns.ts), before the first paint, so nothing moves when the page shows.
applyColumnWidths(document.documentElement.style, loadColumnWidths());
// Readies any print, the menu's or the browser's own, on every page and share link (components/Print.tsx).
installPrintPrep();

// The faces index.html preloads (vite.config.ts's PRELOADED_FONTS), drawn with the page's first frame: text drawn
// in a fallback face and swapped when the face lands rewraps (a row of filters that fits in Geist breaks in
// the fallback, and the page under it moves). The preloads are fetched beside this script, so the wait is
// usually none; past the browser's own block period (3 s) the app draws anyway and lets the faces swap in.
const FIRST_FACES = [
  "400 1em Geist",
  "500 1em Geist",
  "600 1em Geist",
  "400 1em 'IBM Plex Mono'",
  "500 1em 'IBM Plex Mono'",
  "400 1em 'Instrument Serif'",
];
const facesReady = Promise.race([
  Promise.all(FIRST_FACES.map((face) => document.fonts.load(face))).catch(() => undefined),
  new Promise((resolve) => window.setTimeout(resolve, 3000)),
]);

// Navigations render at once, not in a transition (react-router 7's default): ScrollMemory holds the old place
// and Esc clears a range on the same frame as the address changes, and a page whose code is still loading shows
// its loading rows (PageLoading) in place of the last page.
void facesReady.then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      {/* the last line: an error nothing closer caught shows a notice with Reload, never a blank page */}
      <AppBoundary>
        {token ? (
          <BrowserRouter basename={`/s/${token}`} useTransitions={false}>
            <RouteMark />
            <Sky />
            <ScrollMemory />
            <SharedApp token={token} />
          </BrowserRouter>
        ) : (
          <BrowserRouter useTransitions={false}>
            <RouteMark />
            <Sky />
            <ScrollMemory />
            <App />
          </BrowserRouter>
        )}
      </AppBoundary>
    </StrictMode>,
  ),
);
