/**
 * A start from a confirmed revision (L2 PR C): the create request the build
 * runs, made from the frozen basis alone. What to build (the order text, the
 * Byggval choices, the clicked blocks, the look) comes only from the
 * confirmation; the request may only say how to run it (model, thinking,
 * images, privacy). The client's `meta.brief`, `system`, attachments, handoff
 * id and every other meta field are dropped, so nothing can be slipped past
 * what the customer confirmed. Pure: no database, no model.
 */
import type { z } from "zod";
import { detectRequestedDossierIds } from "@/lib/builder/dossier-id-request";
import {
  buildInitBuildChoicesInstructions,
  buildInitBuildChoicesMeta,
  readInitCompositionChoices,
} from "@/lib/builder/init-build-choices";
import type { createChatSchema } from "@/lib/validations/chat-schemas";
import type { FrozenPreparation } from "./types";

type CreateChatOptions = Omit<z.infer<typeof createChatSchema>, "message">;
type CreateChatMeta = NonNullable<CreateChatOptions["meta"]>;

/**
 * The orchestration flags a start from a confirmed revision sets: the
 * confirmed choices are the only source of functions. The flag
 * (`confirmedChoicesOnly: true` in `OrchestrationInput`) comes with PR #2248;
 * until that is on preview this is empty and the start keeps today's
 * interpretation path. The one place to set it.
 */
export const PREPARED_ORCHESTRATION_FLAGS = {} as const;

export type PreparedCreateRequest = {
  message: string;
  options: CreateChatOptions;
  /** For the receipt (`acceptBuildRequest`'s `admission.preparation`): locks the confirmation. */
  receipt: { id: string; revision: number; digest: string };
  /** Hashed into the server brief's identity, so a brief belongs to one confirmed revision. */
  briefHashFields: { preparationDigest: string };
  orchestration: typeof PREPARED_ORCHESTRATION_FLAGS;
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
 * the build only in L4).
 */
export function preparedCreateRequest(
  frozen: FrozenPreparation,
  client: CreateChatOptions,
  appProjectId: string,
): { ok: true; request: PreparedCreateRequest } | { ok: false; reason: "empty_prompt" } {
  const { basis } = frozen;
  const choicesMeta = buildInitBuildChoicesMeta(basis.choices);
  const message = keepChosenDossierMarkers(basis.prompt, choicesMeta.dossierIds ?? []).trim();
  if (!message) return { ok: false, reason: "empty_prompt" };

  const { designThemePreset, themeColors } = basis.theme;
  const meta: CreateChatMeta = {
    // The exact atlas picks (hero, variant, inspiration card, blocks), as the builder sends them.
    ...readInitCompositionChoices(choicesMeta),
    engineOperation: "build",
    isFirstPrompt: true,
    appProjectId,
    ...(typeof client.meta?.modelTier === "string" && { modelTier: client.meta.modelTier }),
    ...(client.meta?.promptAssistModel && { promptAssistModel: client.meta.promptAssistModel }),
    ...(choicesMeta.buildIntent && { buildIntent: choicesMeta.buildIntent, buildIntentExplicit: true }),
    // A chosen site type is a manual scaffold, as `useCreateChat` makes it; otherwise Auto.
    ...(choicesMeta.scaffoldId && { scaffoldMode: "manual", scaffoldId: choicesMeta.scaffoldId }),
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
    },
  };
}
