import { describe, expect, it } from "vitest";
import { ApiError, type ProjectDetail, type ProjectRequest } from "../api";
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
