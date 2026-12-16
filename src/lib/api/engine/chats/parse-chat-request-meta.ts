import {
  extractAppProjectIdFromMeta,
  extractBriefFromMeta,
  extractColorModeHintFromMeta,
  extractComplexityHintFromMeta,
  extractDesignThemePresetFromMeta,
  extractPageCountHintFromMeta,
  extractScaffoldSettingsFromMeta,
  extractStyleChoiceHintFromMeta,
  extractStyleKeywordsHintFromMeta,
  extractThemeColorsFromMeta,
  extractToneKeywordsHintFromMeta,
  type RequestAttachment,
} from "@/lib/gen/request-metadata";
import type { CodeFile } from "@/lib/gen/parser";
import type { SuggestedPage } from "@/lib/gen/route-plan/route-plan-types";
import type { ScaffoldMode } from "@/lib/gen/scaffolds/types";
import type { ThemeColors } from "@/lib/builder/theme-presets";
import {
  parseAgentBuildOrderResult,
  type AgentBuildOrder,
  type AgentOrderCapacityRejection,
} from "@/lib/openclaw/agent-build-order";
import {
  normalizeBuildIntent,
  normalizeBuildMethod,
  resolveBuildIntentWithScaffold,
  type BuildIntent,
  type BuildMethod,
} from "@/lib/builder/build-intent";
import { readInitCompositionChoices, type InitBuildChoicesMeta } from "@/lib/builder/init-build-choices";

function metaString(meta: unknown, key: string): string | null {
  const obj = meta as Record<string, unknown> | null | undefined;
  return typeof obj?.[key] === "string" ? String(obj[key]) : null;
}

function metaBool(meta: unknown, key: string): boolean {
  const obj = meta as Record<string, unknown> | null | undefined;
  return obj?.[key] === true;
}

function metaBoolOrNull(meta: unknown, key: string): boolean | null {
  const obj = meta as Record<string, unknown> | null | undefined;
  return typeof obj?.[key] === "boolean" ? Boolean(obj[key]) : null;
}

export interface ParsedChatRequestMeta {
  engineOperation?: "build";
  buildOrder?: AgentBuildOrder;
  /** Alina's order is over a cap: the route answers 422 `agent_order_capacity`, nothing is cut. */
  buildOrderRejection?: AgentOrderCapacityRejection;
  originalCustomerPrompt?: string;
  initBuildChoices?: InitBuildChoicesMeta;
  modelTier: string | null;
  buildMethod: BuildMethod | null;
  /** Effective intent for every request consumer, including early brief/prematch. */
  buildIntent: BuildIntent;
  /**
   * Byggval: the user picked Hemsida/App themselves. Distinguishes a decision
   * from the intent inherited from the landing entry, which is what the
   * website→app promotion is allowed to override.
   */
  buildIntentExplicit: boolean;
  promptSourceKind: string | null;
  promptSourceTechnical: boolean;
  promptSourcePreservePayload: boolean;
  planMode: boolean;
  appProjectId: string | null;
  scaffoldMode: ScaffoldMode;
  scaffoldId: string | null;
  /** Byggval (init controls): structured page-count hint (1–20) for the route plan. */
  pageCountHint: number | null;
  /** Byggval (init controls): structured style keywords for variant matching. */
  styleKeywordsHint: string[];
  /** Byggval (init controls): structured tone keywords for variant matching. */
  toneKeywordsHint: string[];
  /**
   * Byggval (init controls): the raw style choice. Resolved to a concrete variant
   * id server-side once the scaffold is known, then pinned.
   */
  styleChoiceHint: "warm" | "corporate" | "bold" | "editorial" | "minimal" | null;
  /** Byggval (init controls): ljust/mörkt, selects the color cluster's palette. */
  colorModeHint: "light" | "dark" | null;
  /** Byggval (init controls): structured complexity choice for BuildSpec. */
  complexityHint: "simple" | "medium" | "complex" | null;
  themeColors: ThemeColors | null;
  brief: Record<string, unknown> | null;
  /** Set internally by the redesign brief phase after it offers design options. */
  variantBriefCandidateIds?: string[];
  /**
   * Set internally by the campaign's first build phase: the parts the customer
   * chose in the mail link's plan, as page suggestions. Never read from the request.
   */
  pageTopics?: SuggestedPage[];
  /**
   * Set internally by the campaign's first-build phase when the draft leads the
   * look (`campaignDraftLeads`), never parsed from the request. `image` is the
   * draft's picture for the code generation, `null` when it could not be made.
   */
  campaignDraftLead?: { image: RequestAttachment | null };
  /**
   * Set internally by the campaign's first-build phase, whatever the style,
   * never parsed from the request: the build's file surface is the campaign's
   * own (`renderFileSurfaceBudgetBlock`, SKISSGOLV).
   */
  campaignFirstBuild?: true;
  /**
   * Set internally by the campaign's first-build phase when the draft has
   * photographs, never parsed from the request: the draft's photo files, made
   * on the server from the stored draft, which the first build's version
   * carries (FOTO). A request can name neither a file nor its bytes.
   */
  campaignDraftPhotos?: CodeFile[];
  /** Computed only on the server from the invitation's approved sketch. */
  campaignEffects?: import("@/lib/builder/preparation/to-create-request").SketchBuildInput["pinnedFiles"][number];
  designThemePreset: string | null;
  promptAssistModel: string | null;
  promptAssistDeep: boolean | null;
  engineBaseVersionId: string | null;
  /**
   * F2/F3 lifecycle stage. `"integrations"` is set by the
   * `/finalize-design` route after Tier-3 readiness has passed; the
   * stream pipeline propagates it to `BuildSpec.stageOverride`
   * and to `engine_versions.lifecycle_stage`. Defaults to `"design"`.
   */
  lifecycleStage: "design" | "integrations";
  /**
   * F3 only: id of the F2 version this build is forked from.
   * Stored as `engine_versions.parent_version_id`.
   */
  parentVersionId: string | null;
  /** Server-owned audit handoff; payload is never sent in the chat body. */
  promptHandoffId: string | null;
  /** L2 PR C: a start from this confirmed revision of the project's build basis. */
  preparation?: { revision: number };
}

function readPreparationRequest(meta: unknown): { revision: number } | undefined {
  const value = (meta as { preparation?: unknown } | null | undefined)?.preparation;
  if (!value || typeof value !== "object") return undefined;
  const { revision } = value as { revision?: unknown };
  return typeof revision === "number" && Number.isInteger(revision) && revision >= 1 ? { revision } : undefined;
}

/**
 * Parse the `meta` field from a chat request body.
 * Extracts all known meta properties with type-safe accessors,
 * replacing the duplicated typeof/cast patterns in both handlers.
 */
/** The campaign draft's picture for the code generation's vision channel; empty unless the campaign phase set it. */
export function campaignDraftReferenceAttachments(parsedMeta: Pick<ParsedChatRequestMeta, "campaignDraftLead">): RequestAttachment[] {
  const image = parsedMeta.campaignDraftLead?.image;
  return image ? [image] : [];
}

export function parseChatRequestMeta(meta: unknown): ParsedChatRequestMeta {
  const { scaffoldMode, scaffoldId } = extractScaffoldSettingsFromMeta(meta);
  const buildMethod = normalizeBuildMethod(metaString(meta, "buildMethod"));
  const buildOrderParse = parseAgentBuildOrderResult((meta as { buildOrder?: unknown } | null)?.buildOrder);
  const buildOrder = buildOrderParse && "order" in buildOrderParse ? buildOrderParse.order : null;
  const buildOrderRejection = buildOrderParse && "rejected" in buildOrderParse ? buildOrderParse.rejected : undefined;
  const planMode = metaBool(meta, "planMode");
  // An older Sajtagent client identifies a submitted build with its order.
  const isBuild = !planMode && (metaString(meta, "engineOperation") === "build" || Boolean(buildOrder));
  const preparation = readPreparationRequest(meta);

  const parsed: ParsedChatRequestMeta = {
    ...(isBuild && { engineOperation: "build" }),
    ...(preparation && { preparation }),
    ...(buildOrderRejection && { buildOrderRejection }),
    ...(buildOrder && { buildOrder, originalCustomerPrompt: buildOrder.originalCustomerPrompt }),
    modelTier: metaString(meta, "modelTier"),
    buildMethod,
    buildIntent: resolveBuildIntentWithScaffold(
      buildMethod,
      normalizeBuildIntent(metaString(meta, "buildIntent")),
      scaffoldMode,
      scaffoldId,
    ),
    buildIntentExplicit: metaBool(meta, "buildIntentExplicit"),
    promptSourceKind: metaString(meta, "promptSourceKind"),
    promptSourceTechnical: metaBool(meta, "promptSourceTechnical"),
    promptSourcePreservePayload: metaBool(meta, "promptSourcePreservePayload"),
    planMode,
    appProjectId: extractAppProjectIdFromMeta(meta),
    scaffoldMode,
    scaffoldId,
    pageCountHint: extractPageCountHintFromMeta(meta),
    styleKeywordsHint: extractStyleKeywordsHintFromMeta(meta),
    toneKeywordsHint: extractToneKeywordsHintFromMeta(meta),
    styleChoiceHint: extractStyleChoiceHintFromMeta(meta),
    colorModeHint: extractColorModeHintFromMeta(meta),
    complexityHint: extractComplexityHintFromMeta(meta),
    themeColors: extractThemeColorsFromMeta(meta),
    brief: extractBriefFromMeta(meta),
    designThemePreset: extractDesignThemePresetFromMeta(meta),
    promptAssistModel: metaString(meta, "promptAssistModel")?.trim() || null,
    promptAssistDeep: metaBoolOrNull(meta, "promptAssistDeep"),
    engineBaseVersionId: metaString(meta, "engineBaseVersionId")?.trim() || null,
    lifecycleStage:
      metaString(meta, "lifecycleStage") === "integrations" ? "integrations" : "design",
    parentVersionId: metaString(meta, "parentVersionId")?.trim() || null,
    promptHandoffId: metaString(meta, "promptHandoffId")?.trim() || null,
  };
  const selections: InitBuildChoicesMeta = {
    ...readInitCompositionChoices(meta),
    ...(parsed.scaffoldMode === "manual" && parsed.scaffoldId && { scaffoldId: parsed.scaffoldId }),
    ...(parsed.buildIntentExplicit && parsed.buildIntent !== "template" && { buildIntent: parsed.buildIntent, buildIntentExplicit: true }),
    ...(parsed.pageCountHint && { pageCountHint: parsed.pageCountHint }),
    ...(parsed.styleChoiceHint && { styleChoiceHint: parsed.styleChoiceHint }),
    ...(parsed.styleKeywordsHint.length && { styleKeywordsHint: parsed.styleKeywordsHint }),
    ...(parsed.toneKeywordsHint.length && { toneKeywordsHint: parsed.toneKeywordsHint }),
    ...(parsed.colorModeHint && { colorModeHint: parsed.colorModeHint }),
    ...(parsed.complexityHint && { complexityHint: parsed.complexityHint }),
  };
  if (Object.keys(selections).length) parsed.initBuildChoices = selections;
  return parsed;
}
