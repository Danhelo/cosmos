import type { SetupState, StorageCheck } from "../api";

/** A setup step's badge: `waiting` steps need an earlier one first. */
export type StepStatus = "done" | "todo" | "waiting" | "optional";

export interface SetupSteps {
  claim: StepStatus;
  app: StepStatus;
  signIn: StepStatus;
  project: StepStatus;
  storage: StepStatus;
  contact: StepStatus;
}

/** Where each step of `/setup` stands. The GitHub App is optional on a local server with dev login. An OAuth
 * app in the environment (`source: "oauth"`) is no GitHub App: the step is done once one is registered here. */
export function setupStepStates(state: SetupState, check?: StorageCheck): SetupSteps {
  const canSignIn = state.sign_in.github || state.sign_in.dev;
  return {
    claim: state.can_setup || !state.open ? "done" : "todo",
    app: appRegistered(state) ? "done" : state.sign_in.dev ? "optional" : "todo",
    signIn: state.user?.site_admin ? "done" : canSignIn ? "todo" : "waiting",
    // The empty project the database migration made is still to do: the step offers to replace it.
    project: state.projects?.some((p) => !p.placeholder) ? "done" : state.projects ? "todo" : "waiting",
    storage: check?.ok ? "done" : "todo",
    contact: state.contact_email ? "done" : "optional",
  };
}

function appRegistered(state: SetupState): boolean {
  const app = state.github_app;
  return app?.source === "environment" || app?.source === "setup" || (app?.source === "oauth" && app.stored);
}
