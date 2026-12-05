import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFICIAL_REGISTRY, registryDescriptorsFor } from "@/lib/shadcn/registry-descriptors";
import { createComponentCatalog, PROPOSAL_SURFACE } from "./component-proposal-catalog.server";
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
});
