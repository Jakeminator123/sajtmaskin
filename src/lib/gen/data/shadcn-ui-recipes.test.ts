import { afterEach, describe, expect, it, vi } from "vitest";

import {
  _setRecipeCatalogSourcesForTests,
  loadRecipeCatalog,
  type RecipeCatalogSources,
} from "./shadcn-ui-recipes";

const offline: RecipeCatalogSources = {
  officialIndex: vi.fn(async () => null),
  registryIndex: vi.fn(async () => null),
};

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
});
