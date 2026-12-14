import { afterEach, describe, expect, it, vi } from "vitest";
import { _setRecipeCatalogSourcesForTests } from "@/lib/gen/data/shadcn-ui-recipes";
import { OFFICIAL_REGISTRY, registryDescriptorsFor } from "@/lib/shadcn/registry-descriptors";
import { createComponentCatalog, PROPOSAL_SURFACE, proposalSearchQuery } from "./component-proposal-catalog.server";
import { COMPONENT_PROPOSAL_NAMESPACES, componentIdSchema } from "./registry-item-id";

// Katalogen läser de committade fixturindexen under NODE_ENV=test (samma
// källor som receptresolvern), så testerna går utan nät.
afterEach(() => vi.unstubAllEnvs());

describe("createComponentCatalog", () => {
  it("allows exactly the registries the descriptor opens for proposals, plus the official one", () => {
    const declared = registryDescriptorsFor(PROPOSAL_SURFACE).map(({ namespace }) => namespace);
    expect([...declared, OFFICIAL_REGISTRY].sort()).toEqual([...COMPONENT_PROPOSAL_NAMESPACES].sort());
  });

  it.each(["preview", "production"] as const)("reads preview-only examples according to %s", async (environment) => {
    vi.stubEnv("VERCEL_ENV", environment);
    const catalog = createComponentCatalog();
    for (const id of [
      "@klarhimmel/contact-booking",
      "@weinc/chalkboard-cafe-menu-where-a-felt-eraser-wipes-the-prices-and-chalk-writes-new-ones",
    ]) {
      expect((await catalog.read(id))?.id ?? null).toBe(environment === "preview" ? id : null);
    }
  });

  it("searches the whole published index when the registry key is set", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "test-key");
    const hits = await createComponentCatalog().search("pricing", { limit: 8 });
    expect(hits.length).toBeGreaterThan(1);
    expect(hits.every((hit) => componentIdSchema.safeParse(hit.id).success && hit.title.length > 0)).toBe(true);
    const registries = new Set(hits.map((hit) => hit.id.slice(0, hit.id.indexOf("/"))));
    expect(registries.has("@shadcnblocks")).toBe(true);
    expect(hits.every((hit) => /pricing|pris/iu.test(`${hit.id} ${hit.title} ${hit.category ?? ""}`))).toBe(true);
  });

  it("offers only the public blocks of a keyed registry when the key is missing", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "");
    const catalog = createComponentCatalog();
    expect(await catalog.read("@shadcnblocks/hero1")).toMatchObject({ id: "@shadcnblocks/hero1" });
    expect(await catalog.read("@shadcnblocks/pricing3")).toBeNull();
  });

  it("reads own blocks in-process and returns null for unknown ids", async () => {
    const catalog = createComponentCatalog();
    expect(await catalog.read("@sajtmaskin/pricing-section")).toMatchObject({
      id: "@sajtmaskin/pricing-section", title: expect.any(String),
    });
    expect(await catalog.read("@sajtmaskin/does-not-exist")).toBeNull();
    expect(await catalog.search("zzzqqq", { limit: 4 })).toEqual([]);
  });

  it("respects the limit and ranks by the item's own text", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "test-key");
    const hits = await createComponentCatalog().search("vanliga frågor", { limit: 3 });
    expect(hits.length).toBeLessThanOrEqual(3);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => /faq/iu.test(`${hit.id} ${hit.category ?? ""}`))).toBe(true);
  });

  it.each([
    ["bar chart", "@shadcn/chart-bar-"],
    ["chart with three bars", "@shadcn/chart-bar-"],
    ["stapeldiagram", "@shadcn/chart-bar-"],
    ["en graf med tre staplar", "@shadcn/chart-bar-"],
    ["linjediagram", "@shadcn/chart-line-"],
    ["cirkeldiagram", "@shadcn/chart-pie-"],
  ])("finds official charts from a sentence or a Swedish word (%s)", async (query, prefix) => {
    const hits = await createComponentCatalog().search(query, { limit: 4 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.map((hit) => hit.id).filter((id) => !id.startsWith(prefix))).toEqual([]);
  });

  it("searches only within the requested registries", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "test-key");
    const catalog = createComponentCatalog();
    const official = await catalog.search("pricing", { limit: 8, registries: [OFFICIAL_REGISTRY] });
    expect(official.every((hit) => hit.id.startsWith(`${OFFICIAL_REGISTRY}/`))).toBe(true);
    const blocks = await catalog.search("pricing", { limit: 8, registries: ["@shadcnblocks"] });
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.every((hit) => hit.id.startsWith("@shadcnblocks/"))).toBe(true);
    const charts = await catalog.search("bar chart", { limit: 4, registries: ["@sajtmaskin", OFFICIAL_REGISTRY] });
    expect(charts.length).toBeGreaterThan(0);
    expect(charts.every((hit) => hit.id.startsWith("@shadcn/chart-bar-"))).toBe(true);
    expect(await catalog.search("pricing", { limit: 8, registries: ["@magicui"] })).toEqual([]);
  });

  // N1 på #2256: den som fryser en källa ska se när katalogen bara har sin reservlista.
  it("says whether each namespace's published index was read", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "test-key");
    const read = createComponentCatalog();
    for (const namespace of ["@shadcnblocks", OFFICIAL_REGISTRY, "@tailark-oss", "@sajtmaskin"]) {
      expect(await read.indexRead!(namespace)).toBe(true);
    }

    _setRecipeCatalogSourcesForTests({ officialIndex: async () => null, registryIndex: async () => null });
    try {
      const offline = createComponentCatalog();
      expect(await offline.indexRead!("@shadcnblocks")).toBe(false);
      expect(await offline.indexRead!(OFFICIAL_REGISTRY)).toBe(false);
      // No published index to read (seed registry) or read in-process: nothing was missed.
      expect(await offline.indexRead!("@tailark-oss")).toBe(true);
      expect(await offline.indexRead!("@sajtmaskin")).toBe(true);
      // The fallback still answers for what it has; other callers see the same items as before.
      expect(await offline.read("@shadcnblocks/pricing1")).toMatchObject({ id: "@shadcnblocks/pricing1" });
      expect(await offline.read("@shadcnblocks/hero2")).toBeNull();
    } finally {
      _setRecipeCatalogSourcesForTests(null);
    }
  });

  it("drops function words and adds the singular of English plurals", () => {
    expect(proposalSearchQuery("A chart with three bars")).toBe("chart three bars bar");
    expect(proposalSearchQuery("Prislista med paket och pris")).toBe("prislista paket pris");
    expect(proposalSearchQuery("business class")).toBe("business class");
    expect(proposalSearchQuery("med och för")).toBe("");
  });
});
