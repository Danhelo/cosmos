import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { INSTALL_CLI } from "../lib/agents";
import { GUIDE_PATH } from "../lib/guide";
import { projectPath } from "../lib/projects";
import { useOpenSky } from "../lib/sky";
import { Command } from "./Command";
import { Icon } from "./ui";

/**
 * A project with no run yet: how to get the first one in (docs/specs/14 §2.8). It has no label of its own: each
 * page puts its own above it ("No runs yet") and names it with `labelledBy`. `children` follow inside the block
 * (Home's welcome note). The page holds almost no text, so the sky is open.
 */
export function FirstRun({ project, canUpload, labelledBy, children }: { project: string; canUpload: boolean; labelledBy?: string; children?: ReactNode }) {
  useOpenSky();
  const origin = window.location.origin;
  return (
    <section className="panel first-run" aria-labelledby={labelledBy}>
      <p className="muted first-run-lead">{canUpload ? "Three ways to get the first run into this project:" : "An uploader of this project adds runs. Once there is one, it shows here."}</p>
      {canUpload ? (
        <ol className="first-run-steps">
          <li>
            <span className="step-title">Install the CLI and sign in</span>
            <Command text={INSTALL_CLI} />
            <Command text={`cosmos login --url ${origin}`} />
          </li>
          <li>
            <span className="step-title">Upload a run folder or an Inspect log</span>
            <Command text={`cosmos upload path/to/run --project ${project}`} />
          </li>
          <li>
            <span className="step-title">Or upload from GitHub Actions</span>
            <span className="small muted">
              Link the repository in <Link to={projectPath(project, "/settings/repos")}>Repositories &amp; CI</Link>, and every workflow run uploads its results here.
            </span>
          </li>
        </ol>
      ) : null}
      <p className="small muted first-run-apps">
        <Icon name="bulb" size={14} />
        <span>
          New to cosmos? <Link to={GUIDE_PATH}>Getting started</Link> walks through uploading, reading and sharing a run.
        </span>
      </p>
      <p className="small muted first-run-apps">
        <Icon name="link" size={14} />
        <span>
          To read runs from Claude, ChatGPT or Codex, <Link to="/settings/agents/connect">connect an app</Link>.
        </span>
      </p>
      {children}
    </section>
  );
}
