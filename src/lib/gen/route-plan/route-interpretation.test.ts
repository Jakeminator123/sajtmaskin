import { describe, expect, it, vi } from "vitest";
import { getScaffoldById } from "../scaffolds/registry";
import { planRoutes } from "./route-interpretation";

// "boka" and "kontakt" are page words in route-patterns.ts.
const PROMPT = "Hemsida för frisören Klipp & Fön. Kunder ringer för att boka; kontakt via telefon.";
const BASE = {
  prompt: PROMPT,
  originalCustomerPrompt: PROMPT,
  buildIntent: "website" as const,
  resolvedScaffold: getScaffoldById("landing-page") ?? null,
  generationMode: "init" as const,
  brief: { pages: [{ path: "/", name: "Start" }, { path: "/tjanster", name: "Tjänster" }] },
};

const paths = (plan: { routes: { path: string }[] }) => plan.routes.map(({ path }) => path).sort();

describe("planRoutes under matching.routePlan (tolkningsplanen PR-8)", () => {
  it("keeps today's page words on the default path", () => {
    const plan = planRoutes(BASE, { mode: () => "keyword" });
    expect(paths(plan)).toEqual(expect.arrayContaining(["/", "/booking", "/tjanster"]));
  });

  it("plans the first build from the brief, Byggval and literal paths in interpretation", () => {
    const plan = planRoutes(BASE, { mode: () => "interpretation" });
    expect(paths(plan)).not.toContain("/booking");
    expect(paths(plan)).not.toContain("/contact");
    expect(paths(plan)).toEqual(expect.arrayContaining(["/", "/tjanster"]));

    const literal = planRoutes({ ...BASE, originalCustomerPrompt: `${PROMPT} Lägg till /integritet.` }, {
      mode: () => "interpretation",
    });
    expect(paths(literal)).toContain("/integritet");
  });

  it("falls back to the home page and scaffold defaults without brief pages", () => {
    const plan = planRoutes({ ...BASE, brief: null }, { mode: () => "interpretation" });
    expect(paths(plan)).toContain("/");
    expect(paths(plan)).not.toContain("/booking");
  });

  it("keeps today's plan in shadow and logs route ids, never order text", () => {
    const log = vi.fn();
    const today = planRoutes(BASE, { mode: () => "keyword" });
    const shadow = planRoutes(BASE, { mode: () => "shadow", log });
    // Shadow delivers exactly what keyword delivers: the whole plan, not only its paths.
    expect(shadow).toEqual(today);
    expect(log).toHaveBeenCalledOnce();
    const [message, diff] = log.mock.calls[0]!;
    expect(message).toBe("[interpretation] diff");
    expect(diff).toMatchObject({ point: "routePlan", source: "brief" });
    expect(diff.keywordOnly).toContain("route:/booking");
    expect(JSON.stringify(diff)).not.toMatch(/Klipp|frisör/);
  });

  it("does not interpret follow-ups (turn.pages belongs to PR-6)", () => {
    const mode = vi.fn(() => "interpretation" as const);
    planRoutes({ ...BASE, generationMode: "followUp", existingRoutePaths: ["/"] }, { mode });
    expect(mode).not.toHaveBeenCalled();
  });
});
