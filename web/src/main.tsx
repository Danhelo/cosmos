import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles/index.css";
import { App } from "./App";
import { installErrorCapture } from "./lib/feedback";
import { sharedToken } from "./lib/share";
import { SharedApp } from "./pages/SharedApp";

// A share link's pages run under /s/<token>: in-app links stay inside it, and nothing asks who is signed in.
const token = sharedToken(window.location.pathname);
// The last few errors go with a feedback report (shown before it is sent); a shared page sends none.
if (!token) installErrorCapture();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {token ? (
      <BrowserRouter basename={`/s/${token}`}>
        <SharedApp token={token} />
      </BrowserRouter>
    ) : (
      <BrowserRouter>
        <App />
      </BrowserRouter>
    )}
  </StrictMode>,
);
