import { describe, expect, it } from "vitest";
import type { SetupState, StorageCheck } from "../api";
import { setupStepStates } from "./setup";

const fresh: SetupState = { open: true, can_setup: false, user: null, sign_in: { github: false, dev: false } };

const storage = { backend: "disk", location: "/data/blobs", disk: null, warn_pct: 70, refuse_pct: 90 } as const;

describe("setupStepStates", () => {
  it("starts with the code; signing in waits for a way to sign in", () => {
    expect(setupStepStates(fresh)).toEqual({ claim: "todo", app: "todo", signIn: "waiting", project: "waiting", storage: "todo", contact: "optional" });
  });

  it("after the code the App comes next, and dev login makes it optional", () => {
    const granted: SetupState = { ...fresh, can_setup: true, github_app: { source: null } as SetupState["github_app"], projects: null };
    expect(setupStepStates(granted)).toMatchObject({ claim: "done", app: "todo", signIn: "waiting", project: "waiting" });
    expect(setupStepStates({ ...granted, sign_in: { github: false, dev: true } })).toMatchObject({ app: "optional", signIn: "todo" });
  });

  it("an OAuth app in the environment leaves the App to do until one is registered here", () => {
    const oauth: SetupState = { ...fresh, can_setup: true, sign_in: { github: true, dev: false }, github_app: { source: "oauth", stored: false } as SetupState["github_app"] };
    expect(setupStepStates(oauth).app).toBe("todo");
    expect(setupStepStates({ ...oauth, github_app: { source: "oauth", stored: true } as SetupState["github_app"] }).app).toBe("done");
    expect(setupStepStates({ ...oauth, github_app: { source: "environment", stored: false } as SetupState["github_app"] }).app).toBe("done");
  });

  it("a site admin with an App, a project, a checked store and an email is done", () => {
    const admin: SetupState = {
      open: false,
      can_setup: true,
      user: { login: "ada", site_admin: true },
      sign_in: { github: true, dev: false },
      github_app: { source: "setup" } as SetupState["github_app"],
      projects: [{ slug: "evals", name: "Evals", runs: 0, url: "http://localhost:8000/p/evals", placeholder: false }],
      contact_email: "ops@example.org",
    };
    const ok: StorageCheck = { ...storage, ok: true, detail: null, checked_at: "2026-10-29T12:00:00Z" };
    expect(setupStepStates(admin, ok)).toEqual({ claim: "done", app: "done", signIn: "done", project: "done", storage: "done", contact: "done" });
    expect(setupStepStates(admin, { ...ok, ok: false, detail: "PermissionError" }).storage).toBe("todo");
    expect(setupStepStates({ ...admin, projects: [] }).project).toBe("todo");
  });

  it("the empty project the migration made is not the first project yet", () => {
    const placeholder = { slug: "default", name: "default", runs: 0, url: "http://localhost:8000/p/default", placeholder: true };
    const admin: SetupState = { ...fresh, open: false, can_setup: true, user: { login: "ada", site_admin: true }, projects: [placeholder] };
    expect(setupStepStates(admin).project).toBe("todo");
    const evals = { ...placeholder, slug: "evals", name: "Evals", placeholder: false };
    expect(setupStepStates({ ...admin, projects: [placeholder, evals] }).project).toBe("done");
  });
});
