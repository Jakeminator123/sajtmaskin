/**
 * What a customer's question to Alina in the preparation may use and read
 * (L5c PR N): the tool sets and the project context built from the server's own
 * draft. The caps and their texts are in `@/lib/openclaw/chat-quota`. The route is
 * `../alina/route.ts`; Next.js lets a route file export only its handlers.
 */
import { formatBusinessFactsForBrief } from "@/lib/builder/brief-business-facts";
import type { PreparationBasisV1, PreparationFacts } from "@/lib/builder/preparation/types";
import type { LibraryItemRef } from "@/lib/alina-library/contract";
import { PRESENT_PROPOSALS_TOOL } from "@/lib/alina-library/providers/presentation.server";
import { catalogueLicenceUnverified } from "@/lib/alina-library/providers/sajtmaskin.server";
import type { LibrarySketch } from "@/lib/alina-library/sketch/model";
import { initialSketch } from "@/lib/builder/preparation/sketch-sections";
import { STUDIO_TOOL_PREFIX } from "@/lib/alina-library/providers/studio.server";

/** The project context's parts, so the requirements and facts always fit before the order text. */
const CONTEXT_PROMPT_MAX_CHARS = 2_000;

/**
 * The library bridge's tools a customer may use: read-only lookups in the
 * shared component library and its documentation. Left out: install plans and
 * commands (nothing is installed here, and they read as if something were),
 * the bridge's own project profile and coverage (operator information), the
 * design preset (it only feeds a build directive), and any tool the bridge
 * adds later until it is reviewed and listed here.
 */
export const CUSTOMER_STUDIO_TOOLS: ReadonlySet<string> = new Set(
  [
    "list_registries",
    "registry_overview",
    "search_registry",
    "search_registries",
    "get_registry_item",
    "resolve_dependencies",
    "assess_compatibility",
    "search_docs",
    "read_docs",
    "plan_page",
    "list_design_options",
    "list_website_capabilities",
    "plan_website_requirements",
  ].map((name) => `${STUDIO_TOOL_PREFIX}${name}`),
);
/** The cards only: the build directive has no place where only requirements and choices reach the build. */
export const CUSTOMER_PRESENTATION_TOOLS: ReadonlySet<string> = new Set([PRESENT_PROPOSALS_TOOL]);
/** Reading and changing the sketch (every change becomes the customer's proposal); not compiling a directive. */
export const CUSTOMER_SKETCH_TOOLS: ReadonlySet<string> = new Set(["sketch_read", "sketch_apply"]);

/**
 * Owner decision 2026-12-14, for the sketch tool in the preparation: a part
 * from a registry whose licence is marked but not verified
 * (`catalogueLicenceUnverified`, read from the registry's own entry) is not put
 * on the sketch. With `excludeRegistry` on Sajtmaskin's catalogue it is not
 * searched or shown either; the library's own search and the cards are not
 * filtered. A part that is already on the sketch is never a model at the
 * confirmation (`sourceUse`). The rest of the builder passes neither rule.
 */
export function preparationSourceRefusal(ref: LibraryItemRef): string | null {
  return catalogueLicenceUnverified(ref.registry)
    ? `${ref.registry} används inte i förberedelsen: användningsrätten är inte verifierad. Välj ett block ur ett annat register.`
    : null;
}

/**
 * The sketch Alina starts from when the draft has none: the start page, in the
 * colour mode the customer chose in Byggval (the sketch's mode goes before the
 * choice at the start). «Auto» keeps the sketch's own default. The page count
 * is not guessed here: the proposal card says when it differs from Byggval.
 */
export function preparationStartSketch(basis: PreparationBasisV1 | null): LibrarySketch {
  return initialSketch(basis);
}

function listLine(label: string, items: readonly string[]): string | null {
  return items.length ? `${label}: ${items.join("; ")}` : null;
}

/** A project's name is the customer's text: one line, short. */
const CONTEXT_NAME_MAX_CHARS = 120;

/**
 * The project as Alina reads it, from the project's own name and the server's
 * own draft and facts only. The name first, so she knows which project the
 * question is about (pilot 2 F4); then requirements and facts, so a long order
 * text cannot push them out.
 */
export function preparationContext(
  basis: PreparationBasisV1 | null,
  facts: PreparationFacts | null,
  projectName: string | null = null,
): string {
  const requirements = basis?.requirements;
  const choices = basis?.choices;
  const prompt = basis?.prompt.trim() ?? "";
  const name = projectName?.replace(/\s+/gu, " ").trim().slice(0, CONTEXT_NAME_MAX_CHARS) ?? "";
  return [
    name ? `Projektets namn: ${name}` : null,
    choices ? listLine("Byggval", [
      choices.siteType !== "auto" && choices.siteType,
      choices.variantId, choices.inspirationTemplateId,
      choices.pageCount && `${choices.pageCount} sidor`,
      choices.style !== "auto" && choices.style,
      choices.colorMode !== "auto" && choices.colorMode,
      choices.tone !== "auto" && choices.tone,
      choices.complexity !== "auto" && choices.complexity,
      basis?.theme.designThemePreset,
    ].filter((value): value is string => typeof value === "string")) : null,
    listLine("Valda funktioner", choices?.dossierIds ?? []),
    listLine("Bortvalda funktioner", choices?.excludedDossierIds ?? []),
    ...(requirements
      ? [
          listLine("Kundens mål", requirements.goals),
          requirements.tone ? `Ton i texterna: ${requirements.tone}` : null,
          listLine("Ska med", requirements.include),
          listLine("Ska inte med", requirements.exclude),
        ]
      : []),
    formatBusinessFactsForBrief(facts?.business),
    basis?.sourcePhotos?.length ? `Kunden har valt ${basis.sourcePhotos.length} bilder från webbplatsen till bygget.` : null,
    basis?.sourcePhotos?.some((p) => p.hero) ? "Kunden har valt huvudbild. Behåll kundens bildval och galleriets ordning." : null,
    prompt ? `Kundens beställning: ${prompt.slice(0, CONTEXT_PROMPT_MAX_CHARS)}` : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}
