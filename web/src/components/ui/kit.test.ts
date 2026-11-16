import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { CopyButton } from "../CopyButton";
import { Avatar } from "./Avatar";
import { nextArrival, type ArrivalState } from "./arrival";
import { ColumnHandle } from "./ColumnHandle";
import { EMPTY_DRAWINGS, EmptyDrawing } from "./EmptyDrawing";
import { EmptyState } from "./EmptyState";
import { COLUMNS_QUERY, PHONE_QUERY } from "./media";
import { ICON_NAMES } from "./Icon";
import { PageHeader } from "./PageHeader";
import { placeLeft, Popover, type PopoverPlacement } from "./Popover";
import { Satellite, satellitePhase } from "./Satellite";
import { SectionNav, sectionNavSelected, type SectionNavItem } from "./SectionNav";
import { Tabs } from "./Tabs";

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

// ------------------------------------------------------------------ Motion (spec 19)

describe("EmptyDrawing", () => {
  it("has exactly the six drawings, each with a star (away: the ring without its star)", () => {
    expect([...EMPTY_DRAWINGS].sort()).toEqual(["away", "clear", "done", "first", "nomatch", "pair"]);
    for (const name of EMPTY_DRAWINGS) {
      const svg = renderToStaticMarkup(createElement(EmptyDrawing, { name }));
      expect(svg).toMatch(/^<svg class="empty-drawing" viewBox="0 0 40 40"[^>]* aria-hidden="true"/);
      const marks = name === "away" ? /class="ed-ring"/g : /class="ed-star(-bright)?"/g;
      expect(svg.match(marks)?.length ?? 0, name).toBeGreaterThan(0);
    }
  });

  it("takes the icon's box in EmptyState, in place of the icon", () => {
    const html = renderToStaticMarkup(createElement(EmptyState, { drawing: "clear", icon: "search", title: "Clear sky" }));
    expect(html).toContain('<span class="empty-state-icon" aria-hidden="true"><svg class="empty-drawing"');
    expect(html).not.toContain("<svg class=\"icon");
  });
});

describe("nextArrival (M2)", () => {
  const run = (steps: [boolean, string?][]) => {
    let state: ArrivalState = { on: false };
    return steps.map(([ready, key]) => (state = nextArrival(state, ready, key)).on);
  };

  it("arrives from the first ready render and keeps it through renders that are not ready", () => {
    expect(run([[false, "a"], [true, "a"], [false, "a"], [true, "a"]])).toEqual([false, true, true, true]);
    expect(run([[true], [false], [true]])).toEqual([true, true, true]);
  });

  it("clears on a new key until that key is ready", () => {
    expect(run([[true, "a"], [false, "b"], [false, "b"], [true, "b"], [true, "b"]])).toEqual([true, false, false, true, true]);
    expect(run([[true, "a"], [true, "b"]])).toEqual([true, true]);
  });
});

describe("satellitePhase (M13)", () => {
  it("lands only from working to done", () => {
    expect(satellitePhase("working", "done")).toBe("landing");
    expect(satellitePhase("idle", "done")).toBe("done");
    expect(satellitePhase("away", "done")).toBe("done");
    expect(satellitePhase(undefined, "done")).toBe("done");
    expect(satellitePhase("working", "idle")).toBe("idle");
    expect(satellitePhase(undefined, "working")).toBe("working");
  });

  it("draws its ring, flare and dot around the avatar, decorative, sized by the avatar", () => {
    const html = renderToStaticMarkup(createElement(Satellite, { state: "working", avatarSize: 28, children: createElement("img", { alt: "" }) }));
    expect(html).toBe(
      '<span class="satellite" data-state="working" data-size="28" aria-hidden="true"><span class="satellite-ring"></span><span class="satellite-flare"></span><span class="satellite-orbit"><i class="satellite-dot"></i></span><img alt=""/></span>',
    );
  });
});

describe("Tabs (M9)", () => {
  it("ends the strip with its marker, as buttons and as links", () => {
    const warn = console.error;
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) warn(...args);
    });
    try {
      const items = [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ];
      const buttons = renderToStaticMarkup(createElement(Tabs, { items, value: "a", onChange: () => undefined, label: "Tabs" }));
      expect(buttons).toMatch(/<span class="tabs-marker" aria-hidden="true"><\/span><\/div>$/);
      const links = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Tabs, { items: items.map((t) => ({ ...t, to: `/${t.id}` })), label: "Tabs" })));
      expect(links).toMatch(/<span class="tabs-marker" aria-hidden="true"><\/span><\/nav>$/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("CopyButton (M19)", () => {
  it("holds both labels in one cell, Copied with its check hidden until a copy succeeds", () => {
    const html = renderToStaticMarkup(createElement(CopyButton, { text: "x", label: "Copy link" }));
    expect(html).toMatch(/<span class="copy-label copy-stack"><span>Copy link<\/span><span aria-hidden="true"><svg[^>]*class="icon icon-check"[^>]*>.*<\/svg>Copied<\/span><\/span>/);
  });
});

// ------------------------------------------------------------------ Shell kit (spec 14)

describe("placeLeft (Popover placement)", () => {
  // a 100px button at 400..500 on a 1000px screen, a 240px panel
  const anchor = { left: 400, right: 500 };

  it("lines the panel up with the button's right edge by default, its left edge for the -start placements", () => {
    expect(placeLeft(anchor, 240, 1000)).toBe(260);
    expect(placeLeft(anchor, 240, 1000, "down-end")).toBe(260);
    expect(placeLeft(anchor, 240, 1000, "down-start")).toBe(400);
    expect(placeLeft(anchor, 240, 1000, "up-start")).toBe(400);
  });

  it("keeps the 12px gutter on both sides, the left one winning on a screen too narrow", () => {
    expect(placeLeft({ left: 8, right: 48 }, 240, 1000, "down-end")).toBe(12);
    expect(placeLeft({ left: 8, right: 48 }, 240, 1000, "up-start")).toBe(12);
    expect(placeLeft({ left: 900, right: 990 }, 240, 1000, "down-start")).toBe(748);
    expect(placeLeft({ left: 900, right: 990 }, 240, 1000, "down-end")).toBe(748);
    expect(placeLeft(anchor, 400, 390, "down-start")).toBe(12);
  });

  it("opens above the button only for up-start", () => {
    // Popover places its panel in layout effects, which a server render warns about and skips
    const warn = console.error;
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) warn(...args);
    });
    try {
      const html = (placement?: PopoverPlacement) => renderToStaticMarkup(createElement(Popover, { label: "Open", placement, children: () => null }));
      expect(html("up-start")).toContain('class="popover-panel popover-up ');
      expect(html("down-start")).not.toContain("popover-up");
      expect(html()).not.toContain("popover-up");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Icon (the shell's icons)", () => {
  it("has the places' and the frame's icons", () => {
    for (const name of ["home", "flask", "grid", "orbit", "panel-right", "sidebar", "expand"] as const) expect(ICON_NAMES).toContain(name);
  });
});

describe("Icon (the study veil's lock)", () => {
  it("has the lock", () => {
    expect(ICON_NAMES).toContain("lock");
  });
});

describe("PageHeader aside", () => {
  it("puts the aside after the actions, in its own span, and leaves it out when not given", () => {
    const html = (aside?: string) =>
      renderToStaticMarkup(createElement(PageHeader, { title: "Run", actions: createElement("button", null, "Share"), aside: aside ? createElement("button", { className: "panel-toggle" }, aside) : undefined }));
    const out = html("Side panel");
    expect(out).toContain('<span class="head-aside"><button class="panel-toggle">Side panel</button></span>');
    expect(out.indexOf("head-aside")).toBeGreaterThan(out.indexOf("head-actions"));
    expect(out.slice(out.indexOf("head-actions"), out.indexOf("head-aside"))).not.toContain("panel-toggle");
    expect(html()).not.toContain("head-aside");
  });
});

describe("Avatar (the agent tile, spec 15 §2.17)", () => {
  it("draws an agent's initial from its handle in the aurora tile at 20, 28 and 40", () => {
    for (const size of [20, 28, 40] as const) {
      expect(renderToStaticMarkup(createElement(Avatar, { kind: "agent", handle: "vera", name: "Vera", size }))).toBe(`<span class="avatar-fallback avatar-agent avatar-${size}" aria-hidden="true">V</span>`);
    }
    expect(renderToStaticMarkup(createElement(Avatar, { kind: "agent", handle: "@triage" }))).toContain(">T</span>");
  });

  it("is dimmed while away, and keeps a picture in the tile's shape", () => {
    expect(renderToStaticMarkup(createElement(Avatar, { kind: "agent", handle: "buzz-scout", away: true, size: 28 }))).toBe('<span class="avatar-fallback avatar-agent avatar-28 is-away" aria-hidden="true">B</span>');
    expect(renderToStaticMarkup(createElement(Avatar, { kind: "agent", handle: "vera", src: "/a.png", size: 40 }))).toBe('<img class="avatar avatar-agent avatar-40" src="/a.png" alt="" width="40" height="40"/>');
  });

  it("keeps a person round", () => {
    expect(renderToStaticMarkup(createElement(Avatar, { kind: "user", login: "danhelo", size: 28 }))).toBe('<span class="avatar-fallback avatar-28" aria-hidden="true">D</span>');
  });
});

describe("ColumnHandle (resizable columns)", () => {
  it("is in the kit, a focusable vertical separator named for its column, with no measured value in its markup", async () => {
    const kit = await import("./index");
    expect(kit.ColumnHandle).toBe(ColumnHandle);
    const warn = console.error;
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) warn(...args);
    });
    let html: string;
    try {
      html = renderToStaticMarkup(createElement(ColumnHandle, { kind: "panel", controls: "side-panel-column" }));
    } finally {
      spy.mockRestore();
    }
    expect(html).toBe('<div class="column-handle" role="separator" aria-orientation="vertical" aria-label="Side panel width" aria-controls="side-panel-column" tabindex="0"></div>');
  });
});
