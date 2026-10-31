import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { COLUMNS_QUERY, PHONE_QUERY } from "./media";
import { ICON_NAMES } from "./Icon";
import { PageHeader } from "./PageHeader";
import { SectionNav, sectionNavSelected, type SectionNavItem } from "./SectionNav";

/** The links SectionNav marks current at `path`: [href, class, aria-current] of each. */
function currentLinks(items: SectionNavItem[], path: string) {
  // the router's links use layout effects, which a server render warns about and skips: not this test's subject
  const warn = console.error;
  const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) warn(...args);
  });
  let html: string;
  try {
    html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(SectionNav, { items, label: "Settings" })));
  } finally {
    spy.mockRestore();
  }
  return [...html.matchAll(/<a ([^>]*)>/g)]
    .map((m) => m[1] ?? "")
    .map((attrs) => ({ href: attrs.match(/href="([^"]*)"/)?.[1], cls: attrs.match(/class="([^"]*)"/)?.[1] ?? "", current: attrs.match(/aria-current="([^"]*)"/)?.[1] ?? null }))
    .filter((a) => a.cls.includes("active") || a.current);
}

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

describe("SectionNav's links", () => {
  it("mark the one current item, as the select does, with aria-current, also through `also`", () => {
    const items: SectionNavItem[] = [
      { to: "/settings/notifications", label: "Notifications" },
      { to: "/settings/connected-apps", label: "Connected apps", also: ["/settings/agents"] },
    ];
    expect(currentLinks(items, "/settings/agents/connect")).toEqual([{ href: "/settings/connected-apps", cls: "active", current: "page" }]);
    expect(currentLinks(ADMIN, "/admin/feedback/12")).toEqual([{ href: "/admin/feedback", cls: "active", current: "page" }]);
    expect(currentLinks(ADMIN, "/admin")).toEqual([{ href: "/admin", cls: "active", current: "page" }]);
  });

  it("mark only the longest prefix when items nest", () => {
    const items: SectionNavItem[] = [
      { to: "/p/x/settings", label: "General" },
      { to: "/p/x/settings/health", label: "Health rules" },
    ];
    expect(currentLinks(items, "/p/x/settings/health/flags").map((a) => a.href)).toEqual(["/p/x/settings/health"]);
    expect(currentLinks(items, "/p/x/settings/general").map((a) => a.href)).toEqual(["/p/x/settings"]);
  });
});

describe("PageHeader", () => {
  const html = (compact = false) => renderToStaticMarkup(createElement(PageHeader, { title: "Runs", meta: ["12 total"], actions: createElement("button", null, "Export"), compact }));

  it("puts the meta line before the actions in the source (the reading and focus order)", () => {
    const out = html();
    expect(out.indexOf("page-header-meta")).toBeGreaterThan(out.indexOf("<h1"));
    expect(out.indexOf("head-actions")).toBeGreaterThan(out.indexOf("page-header-meta"));
  });

  it("marks a compact header", () => {
    expect(html(true)).toContain("page-header-compact");
    expect(html()).not.toContain("page-header-compact");
  });
});

describe("media queries", () => {
  it("meet the CSS breakpoints with no gap", () => {
    // the CSS has max-width: 720px and max-width: 1100px; the code's wide side is their exact complement
    expect(PHONE_QUERY).toBe("(max-width: 720px)");
    expect(COLUMNS_QUERY).toBe("(width > 1100px)");
  });
});

describe("Icon", () => {
  it("has the sign-out glyph and no duplicate names", () => {
    expect(ICON_NAMES).toContain("log-out");
    expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length);
  });
});
