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

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* the last line: an error nothing closer caught shows a notice with Reload, never a blank page */}
    <AppBoundary>
      {token ? (
        <BrowserRouter basename={`/s/${token}`}>
          <RouteMark />
          <Sky />
          <ScrollMemory />
          <SharedApp token={token} />
        </BrowserRouter>
      ) : (
        <BrowserRouter>
          <RouteMark />
          <Sky />
          <ScrollMemory />
          <App />
        </BrowserRouter>
      )}
    </AppBoundary>
  </StrictMode>,
);
