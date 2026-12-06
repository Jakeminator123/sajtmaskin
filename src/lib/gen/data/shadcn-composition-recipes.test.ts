import { afterEach, describe, expect, it, vi } from "vitest";

import type { BuildSpec } from "../build-spec";
import { getCompositionRecipeTools, type RecipeDiscoveryTrace } from "./shadcn-composition-recipe-tools";
import { descriptionRespectsRecipeExclusions, type CompositionRecipeItem } from "./shadcn-composition-recipes";
import { _setRecipeCatalogSourcesForTests, readCompositionRecipeSource, type ShadcnUiRecipe } from "./shadcn-ui-recipes";
import { createUiRecipeDirectory } from "./ui-recipe-discovery";

const policy = { hasImages: false, excludedCapabilities: [] };
const options = { toolCallId: "catalog-test", messages: [] };
const readInput = { sectionIndex: null, formFree: false, imageFree: false };

function block(name: string, description = name): CompositionRecipeItem {
  return { name, description, groups: ["contact"], source: "community", itemType: "block" };
}

afterEach(() => {
  _setRecipeCatalogSourcesForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("model-directed component discovery", () => {
  it("makes every allowed ID reachable by group and page, including later items from the same registry", () => {
    const many = Array.from({ length: 42 }, (_, i) => block(`@vendor/pattern${i + 1}`));
    const directory = createUiRecipeDirectory([...many, block("@another/reference")], policy);
    expect(directory.browse(null, 0).groups).toContainEqual({ group: "contact", count: 43 });
    expect(directory.inspectedItem("@vendor/pattern18", "Ring Lasse", true)).toBeUndefined();
    const first = directory.browse("contact", 0);
    expect(first.items?.map(({ id }) => id)).toContain("@another/reference");
    const second = directory.browse("contact", first.nextOffset!);
    expect(second.items?.map(({ id }) => id)).toContain("@vendor/pattern18");
    expect(directory.inspectedItem("@vendor/pattern18", "Ring Lasse", true)?.selection?.avoidImages).toBe(true);
    const last = directory.browse("contact", second.nextOffset!);
    expect(last.nextOffset).toBeNull();
    const seen = [...first.items!, ...second.items!, ...last.items!].map(({ id }) => id);
    expect(new Set(seen).size).toBe(43);
  });

  it("offers different visitor actions for comparison without requiring a matching customer phrase", () => {
    const directory = createUiRecipeDirectory([
      block("a", "Visitors can send a question through a form."),
      block("b", "Visitors can call or email with confirmed contact details."),
      { ...block("c"), material: { media: "portrait" } },
      { ...block("d"), groups: [], itemType: "example" },
    ], policy);
    const result = directory.browse("contact", 0);
    expect(result.items?.map(({ id, description }) => [id, description])).toEqual([
      ["a", "Visitors can send a question through a form."],
      ["b", "Visitors can call or email with confirmed contact details."],
    ]);
    expect(directory.browse("example", 0).items?.[0].id).toBe("d");
    expect(directory.browse("Ring min kusin", 0).status).toBe("unknown-group");
    expect(directory.inspectedItem("never-seen", "Hur når man oss?", true)).toBeUndefined();
  });

  it("keeps positive and negated provider descriptions distinct for an explicit exclusion", () => {
    const excluded = new Set(["contact-form"]);
    expect(descriptionRespectsRecipeExclusions("Contact channels without a contact form", excluded)).toBe(true);
    expect(descriptionRespectsRecipeExclusions("A contact form for enquiries", excluded)).toBe(false);
    expect(descriptionRespectsRecipeExclusions("Begär pris genom ett offertformulär", excluded)).toBe(false);
    expect(descriptionRespectsRecipeExclusions("Request a quote by telephone or email", excluded)).toBe(true);
    const directory = createUiRecipeDirectory([
      block("a", "Visitors can send a question through a form."),
      block("b", "Kunder använder ett förfrågningsformulär"),
      block("c", "Form-free contact links for phone and email"),
      block("d", "Kontaktvägar utan intresseformulär"),
    ], { ...policy, excludedCapabilities: [...excluded] });
    expect(directory.browse("contact", 0).items?.map(({ id }) => id)).toEqual(["c", "d"]);
  });

  it("lazily browses the real local toolkit, reads two displayed IDs and records the evidence", async () => {
    const officialIndex = vi.fn(async () => null);
    _setRecipeCatalogSourcesForTests({ officialIndex, registryIndex: async () => null });
    const discovery: RecipeDiscoveryTrace = { browsed: [], sources: [] };
    const tools = getCompositionRecipeTools({ uiRecipeDiscovery: policy }, { discovery });
    expect(officialIndex).not.toHaveBeenCalled();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    await tools.browseUiRecipes.execute?.({ group: "filter-control", offset: 0 }, options);
    await tools.browseUiRecipes.execute?.({ group: "carousel", offset: 0 }, options);
    const result = await tools.readUiRecipeSource.execute?.({ ...readInput, ids: ["toggle-group", "carousel"] }, options);
    expect(result).toMatchObject({ recipes: [
      { id: "toggle-group", status: "complete", files: expect.arrayContaining([expect.objectContaining({ path: "components/ui/toggle-group.tsx" })]) },
      { id: "carousel", status: "complete", files: expect.arrayContaining([expect.objectContaining({ path: "components/ui/carousel.tsx" })]) },
    ] });
    expect(discovery.browsed[0].ids).toContain("toggle-group");
    expect(discovery.sources).toEqual([
      { id: "toggle-group", status: "complete", sectionIndex: null },
      { id: "carousel", status: "complete", sectionIndex: null },
    ]);
    expect(await tools.readUiRecipeSource.execute?.({ ...readInput, ids: ["toggle-group"] }, options)).toEqual({ status: "limit-reached" });
    expect(officialIndex).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { contactForm: "forbidden", media: null, markup: "<form />", expected: "unavailable" },
    { contactForm: "required", media: "none", markup: "<form />", expected: "complete" },
    { contactForm: null, media: "none", markup: "<img />", expected: "unavailable" },
    { contactForm: "forbidden", media: "none", markup: '<a href="tel:123">Ring</a>', expected: "complete" },
  ])("enforces the saved section contract on the complete reference ($contactForm, $media, $markup)", async ({ contactForm, media, markup, expected }) => {
    _setRecipeCatalogSourcesForTests({
      officialIndex: async () => [{ name: "pattern", type: "registry:block", categories: ["contact"] }],
      registryIndex: async () => null,
    });
    const buildSpec = { designPlan: { composition: { sectionNeeds: [{ section: "Nå Lasse", contactForm, media }] } } } as BuildSpec;
    const tools = getCompositionRecipeTools({ buildSpec, uiRecipeDiscovery: { ...policy, hasImages: true } });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
      name: "pattern", files: [
        { path: "section.tsx", content: `export default () => ${markup}` },
        { path: "helper.ts", content: "export const title = 'Hej';" },
      ],
    }));
    await tools.browseUiRecipes.execute?.({ group: "contact", offset: 0 }, options);
    const result = await tools.readUiRecipeSource.execute?.({ ...readInput, ids: ["pattern", "unseen"], sectionIndex: 0 }, options);
    expect(result).toMatchObject({ recipes: [{ id: "pattern", status: expected }, { id: "unseen", status: "unknown-candidate" }] });
  });

  it("preserves source reads for earlier packages and keeps pruned IDs unavailable", async () => {
    const legacy: ShadcnUiRecipe = {
      name: "@sajtmaskin/restaurant-menu-list", source: "community", itemType: "block", reason: "Saved candidate", files: [],
      selection: { section: "Meny", hasImages: false, avoidImages: true },
    };
    const tools = getCompositionRecipeTools({ uiRecipes: [legacy], sources: [{
      kind: "ui-recipe", id: legacy.name, origin: "sajtmaskin", reason: legacy.reason, authority: "mönster", reachedPrompt: true,
    }] });
    const result = await tools.readUiRecipeSource.execute?.({ ids: [legacy.name, "unseen"] }, options);
    expect(result).toMatchObject({ recipes: [
      { id: legacy.name, status: "complete", files: expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining("export") })]) },
      { id: "unseen", status: "unknown-candidate" },
    ] });
    expect(getCompositionRecipeTools({ uiRecipes: [legacy], sources: [] })).toEqual({});
  });

  it("reads official source from the approved fallback after the primary style misses", async () => {
    vi.stubEnv("NEXT_PUBLIC_REGISTRY_BASE_URL", "https://ui.shadcn.com");
    vi.stubEnv("NEXT_PUBLIC_REGISTRY_STYLE", "new-york-v4");
    const mockFetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockImplementationOnce(async () => Response.json({
        name: "chart-area-default",
        files: [{ path: "chart.tsx", content: "export const Chart = () => null;" }],
      }));
    try {
      const result = await readCompositionRecipeSource({
        name: "chart-area-default", source: "official", itemType: "example", reason: "Composition shortlist", files: [],
        selection: { section: "Metrics", hasImages: false, avoidImages: true },
      }, new Set());
      expect(result).toMatchObject({ status: "complete", files: [{ path: "chart.tsx" }] });
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        "https://ui.shadcn.com/r/styles/new-york-v4/chart-area-default.json",
        "https://ui.shadcn.com/r/styles/new-york/chart-area-default.json",
      ]);
      expect(mockFetch.mock.calls.map(([, options]) => options?.redirect)).toEqual(["error", "error"]);
    } finally {
      mockFetch.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
