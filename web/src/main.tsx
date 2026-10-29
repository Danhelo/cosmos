import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles.css";
import { App } from "./App";
import { sharedToken } from "./lib/share";
import { SharedApp } from "./pages/SharedApp";

// A share link's pages run under /s/<token>: in-app links stay inside it, and nothing asks who is signed in.
const token = sharedToken(window.location.pathname);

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
