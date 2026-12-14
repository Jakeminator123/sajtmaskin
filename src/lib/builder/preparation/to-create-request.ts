/**
 * A start from a confirmed revision (L2 PR C): the create request the build
 * runs, made from the frozen basis alone. What to build (the order text with
 * the customer's requirements, the Byggval choices, the clicked blocks, the
 * look, the confirmed business facts) comes only from the confirmation; the
 * request may only say how to run it (model, thinking, images, privacy). The client's `meta.brief`, `system`, attachments, handoff
 * id and every other meta field are dropped, so nothing can be slipped past
 * what the customer confirmed. No database, no model; the scaffold of a chosen
 * variant is read from the static variant registry.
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
import type { createChatSchema } from "@/lib/validations/chat-schemas";
import { preparedOrderText } from "./order-text";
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
};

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
 * An empty confirmed order text cannot start a build in L2 (the sketch reaches
 * the build only in L4). The requirements block joins the order text before
 * the markers are filtered, so a marker in it is filtered too. An order text
 * over the start's ceiling (confirmed before the requirements were counted at
 * confirmation) is refused, never cut.
 */
export function preparedCreateRequest(
  frozen: FrozenPreparation,
  client: CreateChatOptions,
  appProjectId: string,
): { ok: true; request: PreparedCreateRequest } | { ok: false; reason: "empty_prompt" | "capacity" } {
  const { basis } = frozen;
  const choicesMeta = buildInitBuildChoicesMeta(basis.choices);
  const chosenIds = choicesMeta.dossierIds ?? [];
  if (!keepChosenDossierMarkers(basis.prompt, chosenIds).trim()) return { ok: false, reason: "empty_prompt" };
  // The same text and ceiling as the confirmation's capacity check (`capacity.ts`, `init-choices`).
  const orderText = preparedOrderText(basis);
  if (orderText.length > MAX_CHAT_MESSAGE_CHARS) return { ok: false, reason: "capacity" };
  const message = keepChosenDossierMarkers(orderText, chosenIds).trim();

  const { designThemePreset, themeColors } = basis.theme;
  const scaffoldId = scaffoldForConfirmedVariant(basis.choices, choicesMeta.variantId) ?? choicesMeta.scaffoldId;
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
  const system = buildInitBuildChoicesInstructions(basis.choices);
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
    },
  };
}
