/**
 * A start from a confirmed revision (L2 PR C): the create request the build
 * runs, made from the frozen basis alone. What to build (the order text with
 * the customer's requirements, the Byggval choices, the clicked blocks, the
 * look, the confirmed business facts) comes only from the confirmation; the
 * request may only say how to run it (model, thinking, images, privacy). The client's `meta.brief`, `system`, attachments, handoff
 * id and every other meta field are dropped, so nothing can be slipped past
 * what the customer confirmed. No database, no model; the scaffold of a chosen
 * variant is read from the static variant registry.
 *
 * With a frozen sketch (L4 PR F) the sketch's plan (`planSketchBuild`) adds its
 * structured choices (pages, colour mode, the functions its parts name) to the
 * confirmed ones and its route line to the message; its order text, seeds,
 * outline and page suggestions travel beside the request (`sketch`), for the
 * create path to add after the orchestration. A basis without a sketch gives
 * the same request as before, byte for byte.
 */
import type { z } from "zod";
import { detectRequestedDossierIds } from "@/lib/builder/dossier-id-request";
import {
  buildInitBuildChoicesInstructions,
  buildInitBuildChoicesMeta,
  isSiteTypeAllowedForTarget,
  readInitCompositionChoices,
  SITE_TYPE_SCAFFOLD_IDS,
  type InitBuildChoices,
  type SiteTypeChoice,
} from "@/lib/builder/init-build-choices";
import { getVariantById } from "@/lib/gen/scaffold-variants/registry";
import type { ScaffoldId } from "@/lib/gen/scaffolds/types";
import type { OrchestrationInput } from "@/lib/gen/orchestrate/types";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import { omitRepeatedSketchAddresses, sketchAddresses } from "./sketch-addresses";
import type { SuggestedPage } from "@/lib/gen/route-plan/route-plan-types";
import type { createChatSchema } from "@/lib/validations/chat-schemas";
import { sketchStartChars } from "./capacity";
import { preparedOrderText } from "./order-text";
import { planSketchBuild, sketchPlanRejects, type SketchBuildPlanV1, type SketchPlanDeps } from "./sketch-build-plan";
import type { FrozenPreparation } from "./types";

type CreateChatOptions = Omit<z.infer<typeof createChatSchema>, "message">;
type CreateChatMeta = NonNullable<CreateChatOptions["meta"]>;

/**
 * The orchestration flags a start from a confirmed revision sets (L3 K,
 * #2248): only the confirmed clicks add functions. Words in the order text,
 * the brief's claims and Alina's catalog ids add nothing; the block markers
 * that remain are the chosen ones (`keepChosenDossierMarkers`).
 */
export const PREPARED_ORCHESTRATION_FLAGS = {
  confirmedChoicesOnly: true,
} as const satisfies Pick<OrchestrationInput, "confirmedChoicesOnly">;

/**
 * The scaffold the confirmed variant belongs to, among the site types the
 * customer may pick for the build target. The variant is the most specific
 * click, so it decides over the site type; without a known variant the site
 * type's scaffold (or Auto) stays. Never read from the order text.
 */
function scaffoldForConfirmedVariant(choices: InitBuildChoices, variantId: string | undefined): ScaffoldId | null {
  if (!variantId) return null;
  // The table's ids resolve in the scaffold registry (`init-build-choices.ts`).
  for (const [siteType, scaffoldId] of Object.entries(SITE_TYPE_SCAFFOLD_IDS) as [SiteTypeChoice, ScaffoldId][]) {
    if (isSiteTypeAllowedForTarget(siteType, choices.buildTarget) && getVariantById(scaffoldId, variantId)) {
      return scaffoldId;
    }
  }
  return null;
}

export type PreparedCreateRequest = {
  message: string;
  options: CreateChatOptions;
  /** For the receipt (`acceptBuildRequest`'s `admission.preparation`): locks the confirmation. */
  receipt: { id: string; revision: number; digest: string };
  /** Hashed into the server brief's identity, so a brief belongs to one confirmed revision. */
  briefHashFields: { preparationDigest: string };
  orchestration: typeof PREPARED_ORCHESTRATION_FLAGS;
  /** The facts frozen at confirmation (the claim refuses a start once they changed), never a new read. */
  businessFacts: BusinessFactsPersisted | null;
  /** Only with a frozen sketch: what the create path adds besides the request. */
  sketch?: PreparedSketchStart;
};

/** What finalize and the receipt (PR G) read of the sketch build (`GenerationInputPackage.sketchBuild`). */
export type SketchBuildInput = Pick<SketchBuildPlanV1, "preparation" | "pinnedFiles" | "expect"> & {
  /** The frozen sources' digest (`FrozenSourcesV1.digest`), null without any. */
  sourcesDigest: string | null;
};

export type PreparedSketchStart = {
  /** The locked sketch's order text: added after the orchestration, never detection input. */
  orderText: string;
  /** The frozen sources' seeds as read at the start, or null. Added after the order text. */
  sourceSeeds: string | null;
  /** For the brief's variant hints («LOCKED SKETCH»). */
  briefOutline: string;
  /** The sketch's pages over the limit, for the route plan. */
  pageTopics: SuggestedPage[];
  /** The plan's routes, for locking the brief's pages (`lockBriefPagesToSketch`). */
  keptRoutes: SketchBuildPlanV1["keptRoutes"];
  build: SketchBuildInput;
};

export type PreparedCreateRefusal =
  | { ok: false; reason: "empty_prompt" | "capacity" }
  /** The sketch's plan refuses (`sketchPlanRejects`): the customer's texts say what to change. */
  | { ok: false; reason: "sketch_rejected"; items: string[] };

/** The dossier catalogue and the seeds the start read (`readSourceSeeds`); needed only with a sketch. */
export type PreparedSketchDeps = Pick<SketchPlanDeps, "dossierFor"> & { sourceSeeds: string | null };

/**
 * Removes every block marker (`byggblocket … (id: x)`, `buildAddDossierMessage`)
 * whose id the customer did not choose, so the order text cannot add a block
 * the confirmation does not have: the orchestration reads such a marker as a
 * click (`detectRequestedDossierIds`). The label stays as text. Repeated until
 * no foreign marker is left, since removing one can bring the next within reach.
 */
export function keepChosenDossierMarkers(text: string, chosen: readonly string[]): string {
  const allowed = new Set(chosen.map((id) => id.toLowerCase()));
  let result = text;
  for (;;) {
    const foreign = detectRequestedDossierIds(result).filter((id) => !allowed.has(id));
    if (foreign.length === 0) return result;
    // Detected ids are `[a-z0-9-]+`: nothing to escape.
    for (const id of foreign) result = result.replace(new RegExp(String.raw`\(id:\s*${id}\)`, "giu"), "");
  }
}

/**
 * The create request for a claimed start. `client` is the validated request;
 * only its run settings are kept. `appProjectId` is the owner-checked project.
 * An empty confirmed order text cannot start a build, also not with a sketch:
 * the sketch's order text joins after the orchestration, so the message the
 * orchestration reads needs the customer's own text. The requirements block joins the order text before
 * the markers are filtered, so a marker in it is filtered too. An order text
 * over the start's ceiling (confirmed before the requirements were counted at
 * confirmation) is refused, never cut.
 *
 * With a sketch, `sketchDeps` is required. The sketch's choices replace the
 * basis' page count and colour mode and extend its clicks (the plan keeps the
 * basis' own clicks first and the customer's deselections); the route line
 * joins the message before the markers are filtered, so the filter covers the
 * whole message. The customer's text, route line, order text and seeds are
 * counted together against the confirmation's ceiling (`sketchStartChars`).
 */
export function preparedCreateRequest(
  frozen: FrozenPreparation,
  client: CreateChatOptions,
  appProjectId: string,
  sketchDeps?: PreparedSketchDeps,
): { ok: true; request: PreparedCreateRequest } | PreparedCreateRefusal {
  const { basis } = frozen;
  if (basis.sketch && !sketchDeps) throw new Error("A start with a sketch needs the dossier catalogue and its seeds.");
  const plan = sketchDeps ? planSketchBuild(frozen, sketchDeps) : null;
  if (plan && sketchPlanRejects(plan)) {
    return { ok: false, reason: "sketch_rejected",
      items: plan.report.filter((item) => item.outcome === "rejected").map((item) => item.customerText) };
  }
  const planned: InitBuildChoices = plan
    ? {
        ...basis.choices,
        pageCount: plan.choices.pageCount,
        colorMode: plan.choices.colorMode,
        dossierIds: plan.choices.dossierIds,
        excludedDossierIds: plan.choices.excludedDossierIds,
        primaryDossierId: plan.choices.primaryDossierId,
      }
    : basis.choices;
  // Use the same structured hero contract as a direct build, including the brief and image plan.
  // The route verifies all frozen photo URLs against their project before using the request.
  const photo = basis.sourcePhotos?.find((item) => item.hero);
  const choices: InitBuildChoices = photo
    ? { ...planned, hero: { kind: "image", placement: "after-title", url: photo.url } }
    : planned;
  const choicesMeta = buildInitBuildChoicesMeta(choices);
  const chosenIds = choicesMeta.dossierIds ?? [];
  if (!keepChosenDossierMarkers(basis.prompt, chosenIds).trim()) return { ok: false, reason: "empty_prompt" };
  // The same text and ceiling as the confirmation's capacity check (`capacity.ts`, `init-choices`).
  const addresses = sketchAddresses(basis.sketch);
  const orderText = omitRepeatedSketchAddresses(preparedOrderText(basis), addresses);
  if (orderText.length > MAX_CHAT_MESSAGE_CHARS) return { ok: false, reason: "capacity" };
  const message = keepChosenDossierMarkers(plan?.routeLine ? `${orderText}\n\n${plan.routeLine}` : orderText, chosenIds).trim();
  if (plan && sketchStartChars({ customer: orderText.length, routeLine: plan.routeLine.length,
    order: plan.orderText.length, seeds: plan.sourceSeeds?.length ?? 0 }) > MAX_CHAT_MESSAGE_CHARS) {
    return { ok: false, reason: "capacity" };
  }

  const { designThemePreset, themeColors } = basis.theme;
  const scaffoldId = scaffoldForConfirmedVariant(choices, choicesMeta.variantId) ?? choicesMeta.scaffoldId;
  const meta: CreateChatMeta = {
    // The exact atlas picks (hero, variant, inspiration card, blocks), as the builder sends them.
    ...readInitCompositionChoices(choicesMeta),
    engineOperation: "build",
    isFirstPrompt: true,
    appProjectId,
    ...(typeof client.meta?.modelTier === "string" && { modelTier: client.meta.modelTier }),
    ...(client.meta?.promptAssistModel && { promptAssistModel: client.meta.promptAssistModel }),
    ...(choicesMeta.buildIntent && { buildIntent: choicesMeta.buildIntent, buildIntentExplicit: true }),
    // A confirmed variant or site type is a manual scaffold, never a match on the text; otherwise Auto.
    ...(scaffoldId && { scaffoldMode: "manual", scaffoldId }),
    ...(designThemePreset && designThemePreset !== "off" && { designTheme: designThemePreset }),
    ...(themeColors && { themeColors }),
    ...(choicesMeta.pageCountHint && { pageCountHint: choicesMeta.pageCountHint }),
    ...(choicesMeta.styleKeywordsHint?.length && { styleKeywordsHint: choicesMeta.styleKeywordsHint }),
    ...(choicesMeta.styleChoiceHint && { styleChoiceHint: choicesMeta.styleChoiceHint }),
    ...(choicesMeta.toneKeywordsHint?.length && { toneKeywordsHint: choicesMeta.toneKeywordsHint }),
    ...(choicesMeta.colorModeHint && { colorModeHint: choicesMeta.colorModeHint }),
    ...(choicesMeta.complexityHint && { complexityHint: choicesMeta.complexityHint }),
    preparation: { revision: frozen.revision },
  };
  // Only saved owner facts survive publication. A sketch note cannot override a correction or an omission.
  const addressInstruction = plan && addresses.length
    ? frozen.facts.business?.contact.address
      ? "Show the owner's saved visiting address visibly in the contact or location section using addressLine from @/lib/business-facts. Include the street and number even without a postal code. Never hardcode the sketch address."
      : "Omit street addresses from the sketch everywhere on the site, including metadata and map links. No visiting address was confirmed."
    : null;
  const instructions = buildInitBuildChoicesInstructions(choices);
  const system = addressInstruction ? [instructions, addressInstruction].filter(Boolean).join("\n") : instructions;
  const options: CreateChatOptions = {
    modelId: client.modelId,
    materializeImages: client.materializeImages,
    ...(client.thinking !== undefined && { thinking: client.thinking }),
    ...(client.imageGenerations !== undefined && { imageGenerations: client.imageGenerations }),
    ...(client.chatPrivacy !== undefined && { chatPrivacy: client.chatPrivacy }),
    ...(client.projectId !== undefined && { projectId: client.projectId }),
    ...(system && { system }),
    meta,
  };
  return {
    ok: true,
    request: {
      message,
      options,
      receipt: { id: frozen.id, revision: frozen.revision, digest: frozen.digest },
      briefHashFields: { preparationDigest: frozen.digest },
      orchestration: PREPARED_ORCHESTRATION_FLAGS,
      businessFacts: frozen.facts.business,
      ...(plan && { sketch: {
        orderText: plan.orderText,
        sourceSeeds: plan.sourceSeeds,
        briefOutline: plan.briefOutline,
        pageTopics: plan.pageTopics,
        keptRoutes: plan.keptRoutes,
        build: { preparation: plan.preparation, pinnedFiles: plan.pinnedFiles, expect: plan.expect,
          sourcesDigest: frozen.sources?.digest ?? null },
      } }),
    },
  };
}
