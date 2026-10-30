import { describe, expect, it } from "vitest";
import { ApiError, type ProjectDetail, type ProjectRequest, type SetupState } from "../api";
import { setupMode } from "./fixtures";
import { mockRequest } from "./server";

describe("mock projects from a GitHub App installation", () => {
  it("keeps the installation of a request and of a new project, as the server does", async () => {
    const request = await mockRequest<ProjectRequest>("POST", "/api/project-requests", {
      slug: "suite-three",
      name: "Suite three",
      repos: ["evals-lab/suite-03"],
      reason: "",
      installation_id: 5150,
    });
    expect(request.installation_id).toBe(5150);
    const listed = await mockRequest<{ items: ProjectRequest[] }>("GET", "/api/project-requests?status=pending");
    expect(listed.items.find((r) => r.id === request.id)?.installation_id).toBe(5150);

    const project = await mockRequest<ProjectDetail>("POST", "/api/projects", {
      slug: "suite-four",
      name: "Suite four",
      repos: ["evals-lab/suite-04"],
      installation_id: 5150,
    });
    expect(project.repos.map((r) => [r.full_name, r.app_installed])).toEqual([["evals-lab/suite-04", true]]);
  });

  it("refuses repos the installation does not cover", async () => {
    const body = { slug: "elsewhere", name: "Elsewhere", repos: ["someone/else"], reason: "", installation_id: 5150 };
    await expect(mockRequest("POST", "/api/project-requests", body)).rejects.toMatchObject({ status: 422 });
    await expect(mockRequest("POST", "/api/projects", { ...body, installation_id: 1 })).rejects.toBeInstanceOf(ApiError);
  });
});

describe("mock setup modes", () => {
  it("is claimed by its site admin unless the page asks for the first run", async () => {
    setupMode.value = undefined;
    const claimed = await mockRequest<SetupState>("GET", "/api/setup");
    expect(claimed).toMatchObject({ open: false, can_setup: true, user: { site_admin: true } });
    await expect(mockRequest("POST", "/api/setup/claim", { code: "ABCD" })).rejects.toMatchObject({ status: 409 });
  });

  it("shows the first run before and after the setup code, as the server does", async () => {
    setupMode.value = "open";
    const open = await mockRequest<SetupState>("GET", "/api/setup");
    expect(open).toMatchObject({ open: true, can_setup: false, user: null });
    expect(open.github_app).toBeUndefined();
    await expect(mockRequest("POST", "/api/setup/claim", { code: "wrong" })).rejects.toMatchObject({ status: 403 });
    const code = await mockRequest<SetupState>("POST", "/api/setup/claim", { code: "ABCD-EFGH" });
    expect(code).toMatchObject({ open: true, can_setup: true, user: null, projects: null });
    expect(code.github_app?.source).toBeNull();
    setupMode.value = undefined;
  });
});
