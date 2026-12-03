import { afterEach, describe, expect, it, vi } from "vitest";

import {
  _setRecipeCatalogSourcesForTests,
  loadRecipeCatalog,
  resolveShadcnUiRecipes,
  type RecipeCatalogSources,
} from "./shadcn-ui-recipes";
import { fixtureRecipeCatalogSources } from "./shadcn-recipe-catalog-fixtures";
import type { InferredCapabilities } from "../capability-inference";

function caps(overrides: Partial<InferredCapabilities> = {}): InferredCapabilities {
  return {
    needsMotion: false,
    needs3D: false,
    needsPhysics: false,
    needsParallax: false,
    needsPayments: false,
    needsCharts: false,
    needsDatabase: false,
    needsAuth: false,
    needsAppShell: false,
    needsDataUI: false,
    needsForms: false,
    needsGame: false,
    needsEcommerce: false,
    needsCarousel: false,
    needsPremiumVisuals: false,
    needsCalendar: false,
    needsCommandSearch: false,
    needsThemeToggle: false,
    ...overrides,
  };
}

const offline: RecipeCatalogSources = {
  officialIndex: vi.fn(async () => null),
  registryIndex: vi.fn(async () => null),
};

function registryOf(name: string): string | null {
  return name.startsWith("@") ? name.split("/")[0]! : null;
}

afterEach(() => {
  _setRecipeCatalogSourcesForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("loadRecipeCatalog (fixture indexes, the default under NODE_ENV=test)", () => {
  it("offers the whole published shadcnblocks index when the key is set", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const catalog = await loadRecipeCatalog();
    const names = catalog.items.map(({ name }) => name);
    // hero2/hero4/pricing4 exist only in the index, not in the seed.
    expect(names).toEqual(expect.arrayContaining([
      "@shadcnblocks/hero2", "@shadcnblocks/hero4", "@shadcnblocks/pricing4", "@shadcnblocks/blog1",
    ]));
    expect(names).not.toContain("@shadcnblocks/hero-utils");
    expect(catalog.origins).toMatchObject({ "@shadcn": "index", "@shadcnblocks": "index", "@tailark-oss": "seed", "@sajtmaskin": "in-process" });
    const pricing = catalog.items.find(({ name }) => name === "@shadcnblocks/pricing4");
    expect(pricing).toMatchObject({ groups: ["pricing"], description: expect.stringContaining("Plan comparison") });
    const testimonial = catalog.items.find(({ name }) => name === "@shadcnblocks/testimonial1");
    expect(testimonial?.groups).toEqual(["testimonials"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps only publicly readable blocks without the key", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "");
    const names = (await loadRecipeCatalog()).items
      .filter(({ name }) => name.startsWith("@shadcnblocks/"))
      .map(({ name }) => name)
      .sort();
    expect(names).toEqual([
      "@shadcnblocks/faq1", "@shadcnblocks/feature1", "@shadcnblocks/gallery6",
      "@shadcnblocks/hero1", "@shadcnblocks/hero3",
    ]);
  });

  it("falls back to the local catalog (toolkit, seeds, in-process) when indexes fail", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    _setRecipeCatalogSourcesForTests(offline);
    const catalog = await loadRecipeCatalog();
    expect(catalog.origins).toMatchObject({ "@shadcn": "offline", "@shadcnblocks": "seed", "@sajtmaskin": "in-process" });
    const names = catalog.items.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining([
      "table", "@sajtmaskin/pricing-section", "@tailark-oss/mist-pricing-1", "@shadcnblocks/pricing1",
    ]));
    expect(names).not.toContain("@shadcnblocks/hero2");
  });
});

describe("resolveShadcnUiRecipes — one catalog, one ranker", () => {
  it("serves a follow-up section request from the full index, capped per registry", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const recipes = await resolveShadcnUiRecipes({
      capabilities: caps(), prompt: "Lägg till en prislista och vanliga frågor", maxRecipes: 5,
    });
    expect(recipes.length).toBeGreaterThan(0);
    expect(recipes.every(({ files, selection }) => files.length === 0 && selection)).toBe(true);
    expect(new Set(recipes.map(({ selection }) => selection?.section))).toEqual(new Set(["pricing", "faq"]));
    const counts = new Map<string, number>();
    for (const { name } of recipes) {
      const registry = registryOf(name);
      if (registry) counts.set(registry, (counts.get(registry) ?? 0) + 1);
    }
    expect(counts.get("@shadcnblocks") ?? 0).toBeLessThanOrEqual(3);
    expect(counts.get("@tailark-oss") ?? 0).toBeLessThanOrEqual(2);
    expect(counts.get("@sajtmaskin") ?? 0).toBeLessThanOrEqual(1);
  });

  it("is deterministic and still answers from the local catalog offline", async () => {
    _setRecipeCatalogSourcesForTests(offline);
    const run = () => resolveShadcnUiRecipes({ capabilities: caps(), prompt: "Lägg till en prislista" });
    const first = await run();
    expect(first.length).toBeGreaterThan(0);
    expect(first.every(({ selection }) => selection?.section === "pricing")).toBe(true);
    expect(await run()).toEqual(first);
  });

  it("finds an official auth block from the index for a login follow-up", async () => {
    _setRecipeCatalogSourcesForTests(fixtureRecipeCatalogSources);
    const recipes = await resolveShadcnUiRecipes({
      capabilities: caps({ needsAuth: true }), prompt: "lägg till inloggning",
    });
    expect(recipes[0]?.name).toMatch(/^login-/);
    expect(recipes[0]?.source).toBe("official");
  });

  it("keeps a modal request on the local dialog primitive", async () => {
    _setRecipeCatalogSourcesForTests(offline);
    const recipes = await resolveShadcnUiRecipes({ capabilities: caps(), prompt: "Add a modal" });
    expect(recipes.map(({ name, selection }) => [name, selection?.toolkit])).toEqual([["dialog", true]]);
  });

  it("returns nothing and reads no index when nothing is requested", async () => {
    const sources: RecipeCatalogSources = {
      officialIndex: vi.fn(async () => null),
      registryIndex: vi.fn(async () => null),
    };
    _setRecipeCatalogSourcesForTests(sources);
    expect(await resolveShadcnUiRecipes({ capabilities: caps(), prompt: "gör något fint" })).toEqual([]);
    expect(await resolveShadcnUiRecipes({ capabilities: caps(), prompt: "hero", maxRecipes: 0 })).toEqual([]);
    expect(sources.officialIndex).not.toHaveBeenCalled();
    expect(sources.registryIndex).not.toHaveBeenCalled();
  });
});
