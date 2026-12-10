/**
 * Prompt atlas: the own-engine system prompt for a chosen scaffold, variant
 * and look, assembled on the server from the real builders. No model call and
 * no database: the brief and order are fixed examples, so only the owner's
 * three choices vary. What is not computed live (who reads the core, what each
 * section depends on, the decision chains) lives in `prompt-atlas-registry.ts`
 * and is held to the code by `prompt-atlas.test.ts`.
 */
import { applyBriefColorPalette, applyBriefTypography } from "@/lib/builder/brief-build-choices";
import { DESIGN_LOOK_IDS, getDesignLook } from "@/lib/builder/design-looks";
import { getDesignThemeLabel, getThemeColors, resolveThemePalette, type DesignTheme } from "@/lib/builder/theme-presets";
import { deriveBuildSpec } from "@/lib/gen/build-spec";
import { resolveBuildDesignPlan } from "@/lib/gen/build-spec/design-plan";
import { inferCapabilities } from "@/lib/gen/capability-inference";
import { inferPreGenerationContracts } from "@/lib/gen/contract/pre-generation-contracts";
import { resolveTemplateForGeneration } from "@/lib/gen/orchestrate/finalize-prompts";
import { buildRoutePlan } from "@/lib/gen/route-plan/route-plan-builder";
import { getDefaultVariantForScaffold, getVariantById, getVariantsForScaffold } from "@/lib/gen/scaffold-variants";
import { getAllScaffolds, getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { resolveScaffoldSerializeMode, serializeScaffoldForPrompt } from "@/lib/gen/scaffolds/serialize";
import { listStaticCoreFragments } from "@/lib/gen/static-core-loader";
import { buildDynamicContext, SYSTEM_PROMPT_SEPARATOR, type Brief } from "@/lib/gen/system-prompt";
import { splitContextIntoBudgetBlocks } from "@/lib/gen/system-prompt/budget";
import { customerDirectedTypography } from "@/lib/gen/system-prompt/init-variant";
import { PROMPT_ATLAS_EXAMPLES, findDynamicSection, type DynamicSectionEntry } from "./prompt-atlas-registry";

export const NO_LOOK = "ingen";

export interface PromptAtlasSelection {
  scaffoldId: string;
  variantId: string;
  lookId: string;
  exampleId: string;
}

export interface PromptAtlasOptions {
  scaffolds: Array<{ id: string; label: string }>;
  variants: Array<{ id: string; label: string }>;
  looks: Array<{ id: string; label: string }>;
  examples: Array<{ id: string; label: string }>;
}

export interface PromptAtlasBlock {
  key: string;
  title: string;
  text: string;
  chars: number;
  required: boolean;
  kept: boolean;
  entry: DynamicSectionEntry | null;
}

export interface PromptAtlasPreview {
  selection: PromptAtlasSelection;
  staticFragments: Array<{ path: string; text: string; chars: number }>;
  staticChars: number;
  separator: string;
  blocks: PromptAtlasBlock[];
  dynamicChars: number;
  budgetTokens: number;
  usedTokens: number;
  variantId: string | null;
  serializeMode: string;
}

function pick(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** Unknown or stale values fall back to a valid choice, so every URL renders. */
export function resolvePromptAtlasSelection(params: Record<string, string | string[] | undefined>): PromptAtlasSelection {
  const scaffolds = getAllScaffolds();
  const scaffold = getScaffoldById(pick(params.scaffold)) ?? getScaffoldById("landing-page") ?? scaffolds[0]!;
  const variant = getVariantById(scaffold.id, pick(params.variant)) ?? getDefaultVariantForScaffold(scaffold.id);
  const look = pick(params.look);
  const example = PROMPT_ATLAS_EXAMPLES.find(({ id }) => id === pick(params.exempel)) ?? PROMPT_ATLAS_EXAMPLES[0]!;
  return {
    scaffoldId: scaffold.id,
    variantId: variant?.id ?? "",
    lookId: getDesignLook(look) ? look : NO_LOOK,
    exampleId: example.id,
  };
}

export function listPromptAtlasOptions(scaffoldId: string): PromptAtlasOptions {
  return {
    scaffolds: getAllScaffolds().map(({ id, label }) => ({ id, label })),
    variants: getVariantsForScaffold(getScaffoldById(scaffoldId)?.id).map(({ id, label }) => ({ id, label })),
    looks: [
      { id: NO_LOOK, label: "Ingen look (varianten styr)" },
      ...DESIGN_LOOK_IDS.map((id) => ({ id, label: getDesignLook(id)!.label })),
    ],
    examples: PROMPT_ATLAS_EXAMPLES.map(({ id, label }) => ({ id, label })),
  };
}

/**
 * First build with Byggval scaffold (manual), the chosen variant pinned and the
 * look as the design theme, mirroring `finalize-prompts.ts` for those inputs
 * (brief palette/typography, variant template). Dossiers, customer
 * interpretation and design plan need model output and are left out; their
 * sections are listed in the registry instead.
 */
export function buildPromptAtlasPreview(selection: PromptAtlasSelection): PromptAtlasPreview {
  const example = PROMPT_ATLAS_EXAMPLES.find(({ id }) => id === selection.exampleId) ?? PROMPT_ATLAS_EXAMPLES[0]!;
  const scaffold = getScaffoldById(selection.scaffoldId);
  const variant = getVariantById(scaffold?.id, selection.variantId);
  const designLook = selection.lookId === NO_LOOK ? null : getDesignLook(selection.lookId);
  const brief = example.brief as Brief & Record<string, unknown>;
  const buildIntent = "website" as const;
  const routePlan = buildRoutePlan({
    prompt: example.prompt,
    buildIntent,
    brief,
    resolvedScaffold: scaffold,
    generationMode: "init",
  });
  const capabilities = inferCapabilities(example.prompt);
  const preGenerationContracts = inferPreGenerationContracts({ prompt: example.prompt, buildIntent, brief, capabilities });
  const derivedBuildSpec = deriveBuildSpec({
    prompt: example.prompt,
    buildIntent,
    generationMode: "init",
    resolvedScaffold: scaffold,
    routePlan,
    preGenerationContracts,
    capabilities,
    isFirstCodeGeneration: true,
  });
  // The design plan is derived from the brief without a model (`resolve-base.ts`);
  // it marks brief palette and typography as suggestions. No customer decisions
  // here, and the pinned variant closes the brief's composition choice.
  const designPlan = resolveBuildDesignPlan({
    brief,
    decisions: [],
    excludedCapabilities: [],
    routes: routePlan.routes.map(({ path }) => path),
    mode: "init",
    buildIntent,
    considerCompositions: false,
  });
  const buildSpec = designPlan ? { ...derivedBuildSpec, designPlan } : derivedBuildSpec;
  const serializeMode = resolveScaffoldSerializeMode({
    generationMode: "init",
    contextPolicy: buildSpec.contextPolicy,
    buildIntent,
    scaffoldMode: "manual",
    scaffoldId: scaffold?.id ?? null,
    siteKind: scaffold?.siteKind ?? null,
  });
  const scaffoldContext = scaffold
    ? serializeScaffoldForPrompt(scaffold, serializeMode, {
        generationMode: "init",
        maxChars: serializeMode === "inspirational" ? 10_000 : buildSpec.tokenBudgets.scaffoldChars,
        contextPolicy: buildSpec.contextPolicy,
        routePlan,
      })
    : undefined;
  // Same init steps as `finalize-prompts.ts` (Färgläge Auto): a complete brief
  // palette keeps the light/dark decision, otherwise the look locks the palette;
  // the brief is rewritten with the locked palette and the look's font pair.
  const theme = (designLook?.id ?? "off") as DesignTheme;
  const briefPalette = (brief.visualDirection?.colorPalette ?? {}) as { background?: unknown; text?: unknown };
  const hasBriefSurfaces = [briefPalette.background, briefPalette.text]
    .every((value) => typeof value === "string" && value.trim().length > 0);
  const lockedColorPalette = hasBriefSurfaces
    ? null
    : resolveThemePalette(theme, "auto", { variantColorMode: variant?.colorMode ?? null });
  const colorThemeOverride = lockedColorPalette ?? getThemeColors(theme);
  const lookFonts = designLook && !customerDirectedTypography({ userPrompt: example.prompt, buildSpec })
    ? designLook.fonts
    : null;
  const effectiveBrief = applyBriefTypography(applyBriefColorPalette(brief, colorThemeOverride), lookFonts);
  const { inspiration: variantTemplateInspiration } = resolveTemplateForGeneration(
    { resolvedMode: "init", scaffoldId: scaffold?.id ?? null, searchCatalog: true },
    variant,
    { prompt: example.prompt, brief },
  );

  const dynamic = buildDynamicContext({
    intent: buildIntent,
    generationMode: "init",
    explicitStorefront: scaffold?.id === "ecommerce",
    userPrompt: example.prompt,
    brief: effectiveBrief as Brief,
    themeOverride: colorThemeOverride,
    designThemePreset: designLook?.id ?? null,
    lockedColorPalette,
    lockedColorPaletteLabel: lockedColorPalette ? getDesignThemeLabel(theme) : null,
    designLook,
    resolvedScaffold: scaffold,
    resolvedVariant: variant,
    variantTemplateInspiration,
    scaffoldContext,
    routePlan,
    preGenerationContracts,
    buildSpec,
    sessionSeed: "prompt-atlas",
  });

  const { separator, fragments } = listStaticCoreFragments();
  const staticFragments = fragments.map((fragment) => ({ ...fragment, chars: fragment.text.length }));
  // The trace lists every block, including any the budget dropped; the text of
  // the kept ones comes from the budgeted context, split the same way.
  const sentText = new Map(splitContextIntoBudgetBlocks(dynamic.context).map(({ key, text }) => [key, text]));
  const blocks = dynamic.blocks.map((block) => ({
    key: block.key,
    title: block.title,
    text: sentText.get(block.key) ?? "",
    chars: block.chars,
    required: block.required,
    kept: block.kept,
    entry: findDynamicSection(block.title),
  }));

  return {
    selection,
    staticFragments,
    staticChars: fragments.map(({ text }) => text).join(separator).length,
    separator: SYSTEM_PROMPT_SEPARATOR,
    blocks,
    dynamicChars: dynamic.context.length,
    budgetTokens: dynamic.pruning.budgetTokens,
    usedTokens: dynamic.pruning.usedTokens,
    variantId: dynamic.variantId,
    serializeMode,
  };
}
