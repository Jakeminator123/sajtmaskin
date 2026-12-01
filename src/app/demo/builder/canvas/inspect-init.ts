import { z } from "zod";
import { buildComponentPaletteProbe, isKnownPaletteModule } from "@/lib/atlas/component-palette";
import { getVariantPromptPreview } from "@/lib/atlas/init-decision-examples";
import { previewPendingDossiers } from "@/lib/atlas/pending-dossier-preview";
import { buildScaffoldModeComparison } from "@/lib/atlas/scaffold-mode-comparison";
import {
  buildAddDossierMessage,
  mergeDossierIdCapabilities,
} from "@/lib/builder/dossier-id-request";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { simplifiedBriefSchema, siteBriefSchema } from "@/lib/builder/site-brief-generation";
import { buildRecipeSearchIntents } from "@/lib/gen/data/shadcn-recipe-search";
import { getDossierById, getDossiersByCapability } from "@/lib/gen/dossiers/registry";
import { resolveOrchestrationBase } from "@/lib/gen/orchestrate/resolve-base";
import type { OrchestrationInput } from "@/lib/gen/orchestrate/types";
import { pickScaffoldVariantWithReceipt } from "@/lib/gen/scaffold-variants/matcher";
import { getVariantById, getVariantsForScaffold } from "@/lib/gen/scaffold-variants/registry";
import { resolveTemplateForGeneration } from "@/lib/gen/orchestrate/finalize-prompts";
import { resolveVariantTemplateAddendum } from "@/lib/gen/scaffold-variants/variant-template-addendum";
import { matchScaffold } from "@/lib/gen/scaffolds/matcher";
import { getAllScaffolds, getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { SCAFFOLD_OFF_BASELINE_ID } from "@/lib/gen/scaffolds/types";
import { EXAMPLE_BRIEF, EXAMPLE_PROMPT } from "./example";
import { projectRouteFiles } from "./route-files";

const briefFields = siteBriefSchema.partial();
const requestSchema = z.object({
  prompt: z.string().trim().min(4).max(8000),
  buildIntent: z.enum(["website", "app"]).default("website"),
  brief: z.unknown().nullish(),
  example: z.boolean().optional(),
  scaffoldId: z.string().max(80).nullish(),
  variantId: z.string().max(160).nullish(),
  paletteModules: z.array(z.string().min(1).max(100)).max(128).optional(),
  dossierIds: z.array(z.string().min(1).max(128)).max(64).optional(),
  excludedDossierIds: z.array(z.string().min(1).max(128)).max(64).optional(),
});

export class CanvasInputError extends Error {}

function readBrief(value: unknown) {
  const detailed = briefFields.safeParse(value);
  if (detailed.success && Object.keys(detailed.data).length) return detailed.data;
  const simplified = simplifiedBriefSchema.safeParse(value);
  if (simplified.success) return simplified.data;
  const path = detailed.success ? [] : detailed.error.issues[0].path;
  throw new CanvasInputError("Kontrollera briefens JSON vid " + ["brief", ...path].join(".") + ".");
}

export async function inspectInit(input: unknown, options: { confirmedBuildChoices?: boolean } = {}) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) {
    throw new CanvasInputError("Ange en prompt på 4–8 000 tecken och giltiga byggval.");
  }
  const { prompt, scaffoldId, variantId } = parsed.data;
  const imported = parsed.data.brief != null;
  const example = !imported && parsed.data.example && prompt === EXAMPLE_PROMPT;
  const brief = imported ? readBrief(parsed.data.brief) : example ? readBrief(EXAMPLE_BRIEF) : null;
  if (scaffoldId && !getScaffoldById(scaffoldId)) throw new CanvasInputError("Okänd scaffold.");

  if (parsed.data.paletteModules?.some((id) => !isKnownPaletteModule(id)))
    throw new CanvasInputError("Okänd UI-modul i provpaletten.");
  const requestedIds = Array.from(new Set(parsed.data.dossierIds));
  const excludedIds = parsed.data.excludedDossierIds ?? [];
  if (excludedIds.some((id) => !getDossierById(id) || requestedIds.includes(id)))
    throw new CanvasInputError("Välj giltiga byggblock. Ett valt block kan bara ha ett läge.");
  const blockMessages = requestedIds.map((id) => {
    const entry = getDossierById(id);
    if (!entry) throw new CanvasInputError("Okänt byggblock: " + id);
    return buildAddDossierMessage(entry);
  });
  const requestText = [prompt, ...blockMessages].join("\n");
  const hintScaffold = matchScaffold(requestText, parsed.data.buildIntent);
  const hintVariant = pickScaffoldVariantWithReceipt({
    prompt: requestText,
    scaffoldId: hintScaffold?.id,
  }).variant;
  const detection = mergeDossierIdCapabilities(
    detectFollowUpCapabilities(requestText, { mode: "init" }),
    requestText,
    (id) => getDossierById(id)?.capability ?? null,
  );
  // The init API gives every keyword-based selector the same raw user message.
  const inputBase: OrchestrationInput = {
    prompt: requestText,
    rawPrompt: requestText,
    routePlanPrompt: requestText,
    buildSpecPrompt: requestText,
    contractsPrompt: requestText,
    scaffoldMatchPrompt: requestText,
    capabilitiesPrompt: requestText,
    brief,
    buildIntent: parsed.data.buildIntent,
    generationMode: "init",
    embeddingScaffoldMatch: false,
    ...(options.confirmedBuildChoices && { initBuildChoices: { dossierIds: requestedIds, excludedDossierIds: excludedIds } }),
    lifecycleStage: "design",
    requestedDossierCapabilities: detection.capabilityIds,
    requestedCapabilityTiers: detection.tierByCapability,
  };
  const local = { includeRemoteUiRecipes: false };
  const automatic = await resolveOrchestrationBase(inputBase, local);
  const base = scaffoldId
    ? await resolveOrchestrationBase(
        {
          ...inputBase,
          scaffoldMode: scaffoldId === SCAFFOLD_OFF_BASELINE_ID ? "off" : "manual",
          scaffoldId,
        },
        local,
      )
    : automatic;
  const scaffold = base.resolvedScaffold;
  const suggested = pickScaffoldVariantWithReceipt({
    prompt: requestText,
    rawPrompt: requestText,
    scaffoldId: scaffold?.id,
    generationMode: "init",
    styleKeywords: brief?.visualDirection?.styleKeywords,
    toneKeywords: brief?.toneAndVoice,
  });
  const variant = variantId ? getVariantById(scaffold?.id, variantId) : suggested.variant;
  if (variantId && !variant) throw new CanvasInputError("Varianten tillhör en annan scaffold.");

  const { inspiration: reference, decision: templateDecision } = resolveTemplateForGeneration(
    { resolvedMode: "init", scaffoldId: scaffold?.id, searchCatalog: false },
    variant,
    { prompt: requestText, brief },
  );
  const addendum = reference ? resolveVariantTemplateAddendum(reference.templateId) : null;
  const selection = base.dossierSelection;
  const dossierIds = new Set(selection?.selected.map(({ entry }) => entry.id));
  const capabilities = [
    ...new Set([...base.dossierRequestedCapabilities, ...(base.mutedCapabilities ?? [])]),
  ];
  return {
    prompt,
    brief,
    briefSource: imported
      ? ("imported" as const)
      : example
        ? ("example" as const)
        : ("none" as const),
    hint: { scaffold: hintScaffold?.id ?? null, variant: hintVariant?.id ?? null },
    scaffold: scaffold
      ? {
          id: scaffold.id,
          label: scaffold.label,
          description: scaffold.description,
          files: scaffold.files.map((file) => file.path),
          serializeMode: base.serializeMode,
          modeComparison: buildScaffoldModeComparison(scaffold, {
            generationMode: "init",
            contextPolicy: base.buildSpec.contextPolicy,
            routePlan: base.routePlan,
            capabilities: base.capabilities,
            actualMode: base.serializeMode,
            actualContext: base.scaffoldContext,
            comparisonBudgetChars: 10_000,
          }),
          routeContract: scaffold.routeContract,
          features: scaffold.features ?? [],
          qualityChecklist: scaffold.qualityChecklist ?? [],
        }
      : null,
    scaffoldOptions: getAllScaffolds().map(({ id, label }) => ({ id, label })),
    scaffoldMatch: automatic.scaffoldSelection,
    variantOptions: getVariantsForScaffold(scaffold?.id).map(({ id, label }) => ({ id, label })),
    variant: variant
      ? {
          id: variant.id,
          label: variant.label,
          fontPairings: variant.fontPairings,
          motif: variant.signatureMotif,
          promptBlock: getVariantPromptPreview(variant, {
            intent: base.buildSpec.buildIntent,
            userPrompt: requestText,
            brief,
          }),
          layouts: variant.signaturePatterns?.layouts ?? [],
          colorMode: variant.colorMode,
          templates: variant.sourceTemplateIds ?? [],
        }
      : null,
    variantMatch: suggested.selection,
    templateDecision,
    reference: reference
      ? {
          id: reference.templateId,
          title: reference.title,
          category: reference.category,
          still: reference.stillImageUrl,
          reason: reference.selectionReason,
        }
      : null,
    addendum: addendum
      ? {
          state: addendum.state,
          paths: (addendum.structuralReferences ?? []).map(({ path }) => path),
        }
      : null,
    routes: base.routePlan,
    routeFiles: projectRouteFiles(base.routePlan.routes, scaffold?.files ?? []),
    componentPalette: buildComponentPaletteProbe(parsed.data.paletteModules),
    uiRecipeIntents: buildRecipeSearchIntents(base.capabilities, requestText),
    dossiers: {
      requestedIds,
      blockMessages,
      pendingForEmptyVersion: previewPendingDossiers(base),
      available: selection !== null,
      poolSize: selection?.poolSize ?? 0,
      selected:
        selection?.selected.map(({ entry, reason }) => ({
          id: entry.id,
          label: entry.label,
          capability: entry.capability,
          kind: entry.class,
          reason,
        })) ?? [],
      deferred: base.mutedCapabilities ?? [],
      deferredIds: base.mutedDossierIds ?? [],
      unmatched: base.dossierRequestedCapabilities.filter(
        (cap) => !selection?.byCapability[cap]?.length,
      ),
      alternatives: capabilities.flatMap((capability) =>
        getDossiersByCapability(capability)
          .filter((entry) => !dossierIds.has(entry.id))
          .map(({ id }) => ({ capability, id })),
      ),
      decisions: base.dossierIntegrationDecisions,
    },
    buildSpec: {
      buildIntent: base.buildSpec.buildIntent,
      changeScope: base.buildSpec.changeScope,
      stylePack: base.buildSpec.stylePack,
      previewPolicy: base.buildSpec.previewPolicy,
      verificationPolicy: base.buildSpec.verificationPolicy,
      contextPolicy: base.buildSpec.contextPolicy,
    },
  };
}

export type InitPlan = Awaited<ReturnType<typeof inspectInit>>;
