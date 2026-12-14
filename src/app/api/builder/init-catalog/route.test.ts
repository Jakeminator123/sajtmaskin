import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildInitCatalog } from "@/lib/atlas/init-catalog";
import type { CustomerInitCatalogResponse } from "@/lib/builder/preparation/customer-init-catalog";
import { getVariantById } from "@/lib/gen/scaffold-variants/registry";
import { resolveScaffoldOptionalDossiers } from "@/lib/gen/scaffolds/optional-dossiers";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";
import type { ScaffoldId } from "@/lib/gen/scaffolds/types";
import { rejectRequestedTemplate } from "@/lib/gen/orchestrate/finalize-prompts";

const getCurrentUser = vi.hoisted(() => vi.fn());
const rateLimitBuckets = vi.hoisted(() => [] as string[]);

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, bucket: string, handler: () => Promise<Response>) => {
    rateLimitBuckets.push(bucket);
    return handler();
  },
}));

const { GET } = await import("./route");

function request(query = "") {
  return new Request(`http://localhost/api/builder/init-catalog${query ? `?${query}` : ""}`);
}

async function catalog(query = "") {
  const response = await GET(request(query));
  expect(response.status).toBe(200);
  return (await response.json()) as CustomerInitCatalogResponse;
}

describe("GET /api/builder/init-catalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rateLimitBuckets.length = 0;
    getCurrentUser.mockResolvedValue({ id: "user_1" });
  });

  it("needs a signed-in user and runs in the shared read bucket", async () => {
    getCurrentUser.mockResolvedValueOnce(null);
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(rateLimitBuckets).toEqual(["read"]);
  });

  it("starts no model call, embedding search or network request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await catalog("siteType=landing&variantId=editorial-lux");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("lists only preview-fit cards with the manifest still, and no internal fields", async () => {
    const body = await catalog();
    const atlas = new Map<string, ReturnType<typeof buildInitCatalog>["scaffolds"][number]["variants"][number]>(buildInitCatalog().scaffolds.flatMap((scaffold) =>
      scaffold.variants.map((variant) => [`${scaffold.id}/${variant.id}`, variant] as const)));
    let cards = 0;
    for (const scaffold of body.scaffolds) {
      expect(Object.keys(scaffold).sort()).toEqual(["scaffoldId", "siteType", "variants"]);
      for (const variant of scaffold.variants) {
        expect(Object.keys(variant).sort()).toEqual(["cards", "colorMode", "id", "label", "motif"]);
        const source = atlas.get(`${scaffold.scaffoldId}/${variant.id}`);
        for (const card of variant.cards) {
          cards++;
          expect(Object.keys(card).sort()).toEqual(["still", "templateId", "title"]);
          const template = source?.templates.find(({ id }) => id === card.templateId);
          expect(template?.availability).toBe("preview-fit");
          expect(card.still).toBe(template?.still);
          expect(card.still).not.toContain("/api/template-image");
          // Every card is one the server accepts for this variant.
          expect(rejectRequestedTemplate(getVariantById(scaffold.scaffoldId as ScaffoldId, variant.id), card.templateId)).toBeNull();
        }
        const shown = new Set(variant.cards.map(({ templateId }) => templateId));
        for (const template of source?.templates ?? []) {
          if (template.availability !== "preview-fit") expect(shown.has(template.id)).toBe(false);
        }
      }
    }
    expect(cards).toBeGreaterThan(0);
    const text = JSON.stringify(body);
    for (const internal of ["archiveUrl", "paths", "addendum", "keywords", "promptHints", "excerpt", "themeTokens"]) {
      expect(text).not.toContain(`"${internal}"`);
    }
  });

  it("suggests dossiers deterministically from the site type and variant", async () => {
    expect((await catalog()).suggestedDossierIds).toBeNull();
    const scaffold = getScaffoldById("landing-page");
    const expected = resolveScaffoldOptionalDossiers(scaffold!, getVariantById("landing-page", "editorial-lux"))
      .map(({ id }) => id);
    const first = await catalog("siteType=landing&variantId=editorial-lux");
    const second = await catalog("siteType=landing&variantId=editorial-lux");
    expect(first.suggestedDossierIds).toEqual(expected);
    expect(second.suggestedDossierIds).toEqual(first.suggestedDossierIds);
    expect((await catalog("siteType=landing")).suggestedDossierIds).toEqual(
      resolveScaffoldOptionalDossiers(scaffold!).map(({ id }) => id),
    );
  });

  it.each(["siteType=auto", "siteType=landing&variantId=Bad%20Id", "variantId=editorial-lux"])(
    "rejects %s",
    async (query) => {
      expect((await GET(request(query))).status).toBe(400);
    },
  );
});
