import { describe, expect, it } from "vitest";
import { ICON_NAMES } from "./Icon";
import { sectionNavSelected, type SectionNavItem } from "./SectionNav";

// The site admin nav as B builds it: Overview is `end`, so it is current on /admin only.
const ADMIN: SectionNavItem[] = [
  { to: "/admin", label: "Overview", end: true },
  { to: "/admin/users", label: "Users" },
  { to: "/admin/projects", label: "Projects & requests", count: 2, alert: true },
  { to: "/admin/feedback", label: "Feedback" },
  { to: "/admin/server", label: "Server" },
];

describe("sectionNavSelected (the phone select's value)", () => {
  it("takes an exact match", () => {
    expect(sectionNavSelected(ADMIN, "/admin")).toBe("/admin");
    expect(sectionNavSelected(ADMIN, "/admin/users")).toBe("/admin/users");
  });

  it("leaves `end` items out of the prefix match, as the links do", () => {
    // a report under Feedback, not Overview (the first item that is a prefix)
    expect(sectionNavSelected(ADMIN, "/admin/feedback/12")).toBe("/admin/feedback");
    expect(sectionNavSelected(ADMIN, "/admin/elsewhere")).toBe("");
  });

  it("matches whole path segments only", () => {
    expect(sectionNavSelected([{ to: "/settings/token", label: "x" }], "/settings/tokens")).toBe("");
    expect(sectionNavSelected([{ to: "/settings/", label: "x" }], "/settings/tokens")).toBe("/settings/");
  });

  it("prefers the longest prefix", () => {
    const items: SectionNavItem[] = [
      { to: "/p/x/settings", label: "General" },
      { to: "/p/x/settings/health", label: "Health rules" },
    ];
    expect(sectionNavSelected(items, "/p/x/settings/health/flags")).toBe("/p/x/settings/health");
  });

  it("keeps a sub-page's parent item through `also`", () => {
    const items: SectionNavItem[] = [
      { to: "/settings/notifications", label: "Notifications" },
      { to: "/settings/connected-apps", label: "Connected apps", also: ["/settings/agents"] },
    ];
    expect(sectionNavSelected(items, "/settings/agents/connect")).toBe("/settings/connected-apps");
    expect(sectionNavSelected(items, undefined)).toBe("");
  });
});

describe("Icon", () => {
  it("has the sign-out glyph and no duplicate names", () => {
    expect(ICON_NAMES).toContain("log-out");
    expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length);
  });
});
