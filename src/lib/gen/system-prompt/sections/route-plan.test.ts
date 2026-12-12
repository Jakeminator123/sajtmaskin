import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/config";
import type { RoutePlan } from "../../route-plan";

const renderRecurringFailuresBlockLinesMock = vi.hoisted(() => vi.fn());

vi.mock("../recurring-failures", () => ({
  renderRecurringFailuresBlockLines: renderRecurringFailuresBlockLinesMock,
}));

import {
  NEW_PAGE_MENU_LINK_RULE,
  PLANNED_PAGE_MENU_LINK_RULE,
  renderExistingRoutePagesBlock,
  renderRequiredImportsChecklistBlock,
  renderRoutePlanBlock,
} from "./routing-and-tooling";

function makeRoutePlan(): RoutePlan {
  return {
    provenance: { primarySource: "prompt", sources: ["prompt"] },
    siteType: "brochure",
    reason: "fixture",
    routes: [{ path: "/", name: "Home", intent: "Landing", required: true }],
  };
}

type MutableRecurringFlags = {
  recurringPatternsInMainPrompt: boolean;
};

describe("renderRoutePlanBlock recurring-pattern gating", () => {
  const mutableFlags = FEATURES as unknown as MutableRecurringFlags;
  const originalMain = mutableFlags.recurringPatternsInMainPrompt;

  beforeEach(() => {
    renderRecurringFailuresBlockLinesMock.mockReset();
  });

  afterEach(() => {
    mutableFlags.recurringPatternsInMainPrompt = originalMain;
  });

  it("includes recurring patterns on follow-up when main flag is enabled", () => {
    mutableFlags.recurringPatternsInMainPrompt = true;
    renderRecurringFailuresBlockLinesMock.mockReturnValue([
      "### Recurring failures on this site",
      "- `missing-h1` ×3",
    ]);

    const lines = renderRoutePlanBlock({
      routePlan: makeRoutePlan(),
      buildSpec: null,
      isFollowUp: true,
      chatId: "chat_123",
      userPrompt: "fix styles",
      resolvedScaffold: null,
    });

    expect(lines.join("\n")).toContain("### Recurring failures on this site");
    expect(renderRecurringFailuresBlockLinesMock).toHaveBeenCalledWith("chat_123");
  });

  it("does not include recurring patterns on create (init has no history)", () => {
    mutableFlags.recurringPatternsInMainPrompt = true;
    renderRecurringFailuresBlockLinesMock.mockReturnValue([
      "### Recurring failures on this site",
    ]);

    const lines = renderRoutePlanBlock({
      routePlan: makeRoutePlan(),
      buildSpec: null,
      isFollowUp: false,
      chatId: "chat_789",
      userPrompt: "create page",
      resolvedScaffold: null,
    });

    expect(lines.join("\n")).not.toContain("### Recurring failures on this site");
    expect(renderRecurringFailuresBlockLinesMock).not.toHaveBeenCalled();
  });

  it("renders compact route plan mode for follow-up deltas", () => {
    mutableFlags.recurringPatternsInMainPrompt = false;

    const lines = renderRoutePlanBlock({
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "brochure",
        reason: "fixture",
        routes: [
          { path: "/", name: "Home", intent: "Landing", required: true },
          { path: "/kontakt", name: "Kontakt", intent: "Contact", required: true },
        ],
      },
      buildSpec: null,
      isFollowUp: true,
      compactMode: true,
      chatId: "chat_compact",
      userPrompt: "Byt rubrik",
      resolvedScaffold: null,
    });

    const output = lines.join("\n");
    expect(output).toContain("## Route Plan");
    expect(output).toContain("**Routes in scope:**");
    expect(output).not.toContain("**Planning source:**");
    expect(output).toContain("### Canonical route paths (use these EXACTLY)");
  });

  it("keeps capability-critical checklist rows in compact mode", () => {
    const lines = renderRequiredImportsChecklistBlock({
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "app-shell",
        reason: "fixture",
        routes: [{ path: "/dashboard", name: "Dashboard", intent: "Data", required: true }],
      },
      capabilityHints: "- forms requested\n- app shell requested",
      compactMode: true,
    });

    const output = lines.join("\n");
    expect(output).toContain("Sidebar");
    expect(output).toContain("Form");
  });

  it("keeps baseline checklist rows in compact mode even with many contextual groups", () => {
    const lines = renderRequiredImportsChecklistBlock({
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "app-shell",
        reason: "fixture",
        routes: [
          { path: "/dashboard", name: "Dashboard", intent: "Data", required: true },
          { path: "/kontakt", name: "Kontakt", intent: "Contact", required: true },
          { path: "/search", name: "Search", intent: "Search", required: true },
        ],
      },
      capabilityHints: [
        "- forms requested",
        "- app shell requested",
        "- search/command palette requested",
        "- calendar/date selection requested",
        "- e-commerce requested",
      ].join("\n"),
      compactMode: true,
    });

    const output = lines.join("\n");
    expect(output).toContain("Button");
    expect(output).toContain("Card");
    expect(output).toContain("Badge");
  });
});

describe("renderExistingRoutePagesBlock", () => {
  it("renders existing route map and anti-duplicate rules on follow-up", () => {
    const lines = renderExistingRoutePagesBlock({
      isFollowUp: true,
      previousFilePaths: [
        "app/page.tsx",
        "app/priser/page.tsx",
        "app/terms/page.tsx",
        "components/site-nav.tsx",
        "lib/utils.ts",
      ],
    });

    const output = lines.join("\n");
    expect(output).toContain("## Existing Route Pages (do not duplicate)");
    expect(output).toContain("- `/`");
    expect(output).toContain("- `/priser`");
    expect(output).toContain("- `/terms`");
    // Non-page files must not leak into the route map.
    expect(output).not.toContain("site-nav");
    expect(output).toContain(
      "Only create NEW pages the user explicitly asked for in this request.",
    );
    expect(output).toContain(
      "Never create a route that semantically duplicates an existing or requested page in another language",
    );
    expect(output).toContain(
      "Do not remove or rename existing routes unless the user explicitly asked for it.",
    );
  });

  it("normalizes src/app paths, route groups and dynamic segments", () => {
    const lines = renderExistingRoutePagesBlock({
      isFollowUp: true,
      previousFilePaths: [
        "src/app/(marketing)/om-oss/page.tsx",
        "src/app/blogg/[slug]/page.tsx",
      ],
    });

    const output = lines.join("\n");
    expect(output).toContain("- `/om-oss`");
    expect(output).toContain("- `/blogg/[slug]`");
  });

  it("renders nothing on init", () => {
    expect(
      renderExistingRoutePagesBlock({
        isFollowUp: false,
        previousFilePaths: ["app/page.tsx", "app/priser/page.tsx"],
      }),
    ).toEqual([]);
  });

  it("renders nothing when the previous version has no route pages", () => {
    expect(
      renderExistingRoutePagesBlock({
        isFollowUp: true,
        previousFilePaths: ["components/site-nav.tsx"],
      }),
    ).toEqual([]);
    expect(
      renderExistingRoutePagesBlock({ isFollowUp: true, previousFilePaths: null }),
    ).toEqual([]);
  });
});

// F14 (dokument 05): beställda sidor ska nås från menyn redan i bygget.
describe("menu link rule for planned pages (F14)", () => {
  const multiPagePlan: RoutePlan = {
    provenance: { primarySource: "prompt", sources: ["prompt"] },
    siteType: "brochure",
    reason: "fixture",
    routes: [
      { path: "/", name: "Hem", intent: "Start", required: true },
      { path: "/om-oss", name: "Om oss", intent: "About", required: true },
    ],
  };

  it("tells the first build to link every planned page from the main menu in a plain form", () => {
    const output = renderRoutePlanBlock({
      routePlan: multiPagePlan,
      buildSpec: null,
      isFollowUp: false,
      chatId: "chat_menu",
      userPrompt: "Bygg startsida och Om oss",
      resolvedScaffold: null,
    }).join("\n");

    expect(output).toContain(PLANNED_PAGE_MENU_LINK_RULE);
    expect(PLANNED_PAGE_MENU_LINK_RULE).toMatch(/must be reachable from the main menu or the footer/);
    expect(PLANNED_PAGE_MENU_LINK_RULE).toMatch(/the most important ones from the main menu/);
    expect(PLANNED_PAGE_MENU_LINK_RULE).toMatch(/`label` and `href` are plain strings/);
    expect(PLANNED_PAGE_MENU_LINK_RULE).toMatch(/no `as const` with derived types/);
    expect(PLANNED_PAGE_MENU_LINK_RULE).toMatch(/never stands in for a built page/);
    expect(PLANNED_PAGE_MENU_LINK_RULE).toMatch(
      /Thank-you, legal, login\/account, cart\/checkout, search and admin pages stay out of the main menu/,
    );
    // The user's wish wins both ways: a link left out, or a technical page asked for.
    expect(PLANNED_PAGE_MENU_LINK_RULE).toMatch(/The user's explicit wishes about the menu win\.$/);
  });

  // A redesign follow-up carries every existing page in its route plan; the
  // rule must not write back a menu link the user removed.
  it("leaves the planned-page rule out of a redesign follow-up (full route plan block)", () => {
    const output = renderRoutePlanBlock({
      routePlan: multiPagePlan,
      buildSpec: null,
      isFollowUp: true,
      compactMode: false,
      chatId: "chat_redesign",
      userPrompt: "Gör om designen",
      resolvedScaffold: null,
    }).join("\n");

    expect(output).toContain("Hard rules for navigation expressions:");
    expect(output).not.toContain(PLANNED_PAGE_MENU_LINK_RULE);
  });

  it("leaves the planned-page rule out of a compact follow-up", () => {
    const output = renderRoutePlanBlock({
      routePlan: multiPagePlan,
      buildSpec: null,
      isFollowUp: true,
      compactMode: true,
      chatId: "chat_compact_menu",
      userPrompt: "Byt rubrik",
      resolvedScaffold: null,
    }).join("\n");

    expect(output).toContain("## Route Plan");
    expect(output).not.toContain(PLANNED_PAGE_MENU_LINK_RULE);
  });

  it("tells a follow-up to link a new page unless the user asked otherwise", () => {
    const output = renderExistingRoutePagesBlock({
      isFollowUp: true,
      previousFilePaths: ["app/page.tsx", "app/om-oss/page.tsx"],
    }).join("\n");

    expect(output).toContain(NEW_PAGE_MENU_LINK_RULE);
    expect(NEW_PAGE_MENU_LINK_RULE).toMatch(/main menu or footer, unless the user asked otherwise/);
  });

  it("stays short", () => {
    expect(PLANNED_PAGE_MENU_LINK_RULE.length).toBeLessThanOrEqual(550);
    expect(NEW_PAGE_MENU_LINK_RULE.length).toBeLessThanOrEqual(120);
  });
});

// Ägarbeslut 2026-12-10: en vald sida plus de sidor funktionen kräver.
describe("renderRoutePlanBlock — one chosen page plus function pages", () => {
  it("puts the content on / and builds the required route as a function page", () => {
    const lines = renderRoutePlanBlock({
      routePlan: {
        provenance: { primarySource: "brief", sources: ["brief", "scaffold"] },
        siteType: "brochure",
        reason: "fixture",
        explicitPageCount: 1,
        routes: [
          { path: "/", name: "Hem", intent: "Start", required: true },
          { path: "/login", name: "Logga in", intent: "Login", required: true },
        ],
      },
      buildSpec: null,
      isFollowUp: false,
      chatId: "chat_one_page",
      userPrompt: "create page",
      resolvedScaffold: null,
    });

    const output = lines.join("\n");
    expect(output).toContain("**One page plus function pages:**");
    expect(output).not.toContain("Do not collapse this into a single long landing page");
  });
});
