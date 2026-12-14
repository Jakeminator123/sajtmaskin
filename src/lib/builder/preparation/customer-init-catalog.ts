/**
 * The customer's view of the init catalog (Leverans 3, PR J), served by
 * `GET /api/builder/init-catalog`.
 *
 * A projection of the atlas' `buildInitCatalog()` down to what the customer
 * may see before the first build: per selectable site type its variants, and
 * per variant the inspiration cards the server would accept
 * (`rejectRequestedTemplate` in `finalize-prompts.ts`) and that fit the
 * preview (`availability === "preview-fit"`). Cards carry the manifest's
 * still image, never `/api/template-image/[id]`, never archive URLs, excerpt
 * paths, addendum states, keywords or prompt hints.
 *
 * Suggested dossiers use the same deterministic function as the wired overview
 * after the build (`resolveScaffoldOptionalDossiers`). No model call, no
 * embedding search, no database.
 */
import { buildInitCatalog } from "@/lib/atlas/init-catalog";
import { SITE_TYPE_SCAFFOLD_IDS, type SiteTypeChoice } from "@/lib/builder/init-build-choices";
import { getVariantById } from "@/lib/gen/scaffold-variants/registry";
import { resolveScaffoldOptionalDossiers } from "@/lib/gen/scaffolds/optional-dossiers";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";

export type CustomerSiteType = Exclude<SiteTypeChoice, "auto">;

export interface CustomerInitCatalogCard {
  templateId: string;
  title: string;
  still: string;
}

export interface CustomerInitCatalogVariant {
  id: string;
  label: string;
  motif: string;
  colorMode: "light" | "dark" | "either";
  cards: CustomerInitCatalogCard[];
}

export interface CustomerInitCatalogScaffold {
  siteType: CustomerSiteType;
  scaffoldId: string;
  variants: CustomerInitCatalogVariant[];
}

export interface CustomerInitCatalogResponse {
  success: true;
  scaffolds: CustomerInitCatalogScaffold[];
  /**
   * Suggested dossier ids for the queried site type (and variant), or null
   * without a site type. Suggestions are never choices.
   */
  suggestedDossierIds: string[] | null;
}

export function isCustomerSiteType(value: unknown): value is CustomerSiteType {
  return typeof value === "string" && Object.hasOwn(SITE_TYPE_SCAFFOLD_IDS, value);
}

let cachedScaffolds: CustomerInitCatalogScaffold[] | null = null;

/** Static per deployment: manifests and the addenda only change on deploy. */
export function listCustomerInitCatalog(): CustomerInitCatalogScaffold[] {
  if (cachedScaffolds) return cachedScaffolds;
  type AtlasScaffold = ReturnType<typeof buildInitCatalog>["scaffolds"][number];
  const byId = new Map<string, AtlasScaffold>(buildInitCatalog().scaffolds.map((scaffold) => [scaffold.id, scaffold]));
  cachedScaffolds = (Object.entries(SITE_TYPE_SCAFFOLD_IDS) as [CustomerSiteType, string][]).flatMap(
    ([siteType, scaffoldId]) => {
      const scaffold = byId.get(scaffoldId);
      if (!scaffold) return [];
      return [{
        siteType,
        scaffoldId,
        variants: scaffold.variants.map((variant) => ({
          id: variant.id,
          label: variant.label,
          motif: variant.motif,
          colorMode: variant.colorMode,
          cards: variant.templates.flatMap((template) =>
            template.availability === "preview-fit" && template.title && template.still
              ? [{ templateId: template.id, title: template.title, still: template.still }]
              : []),
        })),
      }];
    },
  );
  return cachedScaffolds;
}

/** The scaffold's optional dossiers plus the variant's, in manifest order. */
export function suggestDossiersForChoice(siteType: CustomerSiteType, variantId?: string | null): string[] {
  const scaffold = getScaffoldById(SITE_TYPE_SCAFFOLD_IDS[siteType]);
  if (!scaffold) return [];
  const variant = variantId ? getVariantById(scaffold.id, variantId) : null;
  return resolveScaffoldOptionalDossiers(scaffold, variant).map(({ id }) => id);
}
