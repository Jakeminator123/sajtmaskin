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

describe("small-business sections (P0-1) on the committed catalog", () => {
  it("gives hyphenated index families their section group, not their letter prefix", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const catalog = await loadRecipeCatalog();
    const groupsOf = (name: string) => catalog.items.find((item) => item.name === name)?.groups;

    expect(catalog.origins["@shadcnblocks"]).toBe("index");
    expect(groupsOf("@shadcnblocks/cookie-banner1")).toEqual(["cookie-banner"]);
    expect(groupsOf("@shadcnblocks/shopping-cart1")).toEqual(["cart"]);
    expect(groupsOf("@shadcnblocks/book-a-call1")).toEqual(["book-a-call"]);
    expect(groupsOf("@shadcnblocks/product-card1")).toEqual(["products"]);
    // Same sections as features and testimonials: one word, one need.
    expect(groupsOf("@shadcnblocks/services1")).toEqual(["features"]);
    expect(groupsOf("@shadcnblocks/reviews1")).toEqual(["testimonials"]);
    expect(groupsOf("@shadcnblocks/timeline1")).toEqual(["timeline"]);
    expect(groupsOf("@shadcnblocks/compare1")).toEqual(["compare"]);
    expect(groupsOf("@shadcnblocks/compare11")).toEqual(["compare", "before-after"]);
  });

  it("keeps verified section seeds available offline subject to registry access", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    _setRecipeCatalogSourcesForTests(offline);
    const catalog = await loadRecipeCatalog();
    const groupsOf = (name: string) => catalog.items.find((item) => item.name === name)?.groups;
    expect(catalog.origins["@shadcnblocks"]).toBe("seed");
    expect(groupsOf("@shadcnblocks/timeline1")).toContain("timeline");
    expect(groupsOf("@shadcnblocks/cookie-banner1")).toContain("cookie-banner");
    expect(groupsOf("@shadcnblocks/shopping-cart1")).toContain("cart");
    expect(groupsOf("@shadcnblocks/compare-products4")).toContain("before-after");
  });

  it.each([
    ["Lägg till en tidslinje över företagets historia", "timeline", "@shadcnblocks/timeline1"],
    ["Lägg till en cookie-banner", "cookie-banner", "@shadcnblocks/cookie-banner1"],
    ["Lägg till en kampanjbanner högst upp", "banner", "@shadcnblocks/banner1"],
    ["Lägg till en varukorg", "cart", "@shadcnblocks/shopping-cart1"],
    ["Lägg till en ruta där man kan boka samtal", "book-a-call", "@shadcnblocks/book-a-call1"],
    ["Visa de senaste nyheterna: blogg", "blog", "@shadcnblocks/blog1"],
    ["Visa våra produkter med pris", "products", "@shadcnblocks/product-card1"],
  ])("%s → a %s block from the index", async (prompt, section, block) => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const recipes = await resolveShadcnUiRecipes({ capabilities: caps(), prompt, maxRecipes: 5 });

    expect(recipes.map(({ name }) => name)).toContain(block);
    expect(recipes.find(({ name }) => name === block)?.selection?.section).toBe(section);
  });

  // Services and reviews blocks share the features and testimonials needs,
  // so they compete with the seeded blocks of those sections for the slots.
  it.each([
    ["Lägg till en sektion med våra tjänster", "features", "@shadcnblocks/services1"],
    ["Visa recensioner från våra kunder", "testimonials", "@shadcnblocks/reviews1"],
  ])("%s → ranks the %s family from the index among the candidates", async (prompt, section, block) => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const recipes = await resolveShadcnUiRecipes({ capabilities: caps(), prompt, maxRecipes: 12 });

    expect(recipes.find(({ name }) => name === block)?.selection?.section).toBe(section);
  });

  it("spends one need per word, so later sections in the prompt keep their place", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const recipes = await resolveShadcnUiRecipes({
      capabilities: caps(),
      prompt: "Hemsida för en klinik med våra tjänster, recensioner, priser och vanliga frågor",
      maxRecipes: 12,
    });

    expect(new Set(recipes.map(({ selection }) => selection?.section))).toEqual(
      new Set(["pricing", "testimonials", "faq", "features"]),
    );
  });

  it.each([
    ["Visa våra öppettider", "contact"],
    ["Lägg till en sektion: hitta hit", "contact"],
    ["Visa recensioner från våra kunder", "testimonials"],
    ["Lägg till en sektion med våra tjänster", "features"],
    ["Visa logotyper från våra kunder", "logo-cloud"],
  ])("%s → seeded %s blocks, also without any index", async (prompt, section) => {
    _setRecipeCatalogSourcesForTests(offline);
    const recipes = await resolveShadcnUiRecipes({ capabilities: caps(), prompt, maxRecipes: 5 });
    const seeded = recipes.filter(({ selection }) => selection?.section === section);

    expect(seeded.length).toBeGreaterThan(0);
    expect(seeded.every(({ name }) => name.startsWith("@"))).toBe(true);
  });

  it("does not read a cookie banner as an opening or a campaign banner", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const recipes = await resolveShadcnUiRecipes({
      capabilities: caps(), prompt: "Lägg till en cookie-banner", maxRecipes: 5,
    });

    expect(new Set(recipes.map(({ selection }) => selection?.section))).toEqual(new Set(["cookie-banner"]));
  });

  it("keeps a hero banner an opening and still finds a campaign banner beside it", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const sections = async (prompt: string) => new Set((await resolveShadcnUiRecipes({
      capabilities: caps(), prompt, maxRecipes: 5,
    })).map(({ selection }) => selection?.section));

    expect(await sections("Byt till en större hero banner")).toEqual(new Set(["hero"]));
    expect(await sections("En hero-banner och en kampanjbanner")).toEqual(new Set(["hero", "banner"]));
  });

  it.each([
    "Vi är ett bageri som säljer cookies och bullar",
    "En hemsida för min butik i Lund",
    "Skolan sätter betyg varje termin",
    "Vi förenklar en process för våra kunder",
  ])("does not turn ordinary words into a section need: %s", async (prompt) => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake");
    const recipes = await resolveShadcnUiRecipes({ capabilities: caps(), prompt, maxRecipes: 5 });

    expect(recipes).toEqual([]);
  });
});
