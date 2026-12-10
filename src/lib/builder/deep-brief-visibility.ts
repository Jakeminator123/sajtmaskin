/**
 * Deep Brief visibility helpers: reasoning summary from generateObject,
 * plus a compact "ritning" fallback when reasoning is missing (cache hits,
 * Anthropic, empty provider output).
 *
 * `reasoningSummary` is a UI/transport field, not part of siteBriefSchema.
 */

import { isOpenAIReasoningModelId } from "@/lib/models/openai-capabilities";
import type { OpenAIReasoningEffort } from "@/lib/models/openai-capabilities";
import { getWorkloadDefaultModelFromManifest } from "@/lib/ai-models/load-manifest";
import {
  resolveWorkloadReasoningEffort,
  workloadOpenAIServiceTierOption,
} from "@/lib/ai-models/workload-reasoning";
import type { OpenAIServiceTier } from "@/lib/openai/service-tier";

export const BRIEF_REASONING_SUMMARY_KEY = "reasoningSummary";

/** AI SDK `providerOptions.openai.reasoningSummary` — maps 1:1 to Responses `reasoning.summary`. */
export const OPENAI_REASONING_SUMMARY_DETAILED = "detailed" as const;

export function supportsOpenAIReasoningSummary(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  if (normalized.includes("/") && !normalized.startsWith("openai/")) return false;
  return isOpenAIReasoningModelId(normalized);
}

export function openaiBriefReasoningProviderOptions(
  modelId = getWorkloadDefaultModelFromManifest("brief_structured") ?? "",
): {
  openai: {
    reasoningSummary?: "detailed";
    reasoningEffort?: OpenAIReasoningEffort;
    serviceTier?: OpenAIServiceTier;
  };
} {
  const serviceTier = workloadOpenAIServiceTierOption("brief_structured");
  if (!supportsOpenAIReasoningSummary(modelId)) return { openai: { ...serviceTier } };
  const reasoningEffort = resolveWorkloadReasoningEffort("brief_structured", modelId);
  return {
    openai: {
      reasoningSummary: OPENAI_REASONING_SUMMARY_DETAILED,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...serviceTier,
    },
  };
}

export function mergeOpenAIBriefProviderOptions(
  extra?: { openai?: Record<string, unknown> },
  modelId?: string,
): { openai: Record<string, unknown> } {
  return {
    openai: {
      ...openaiBriefReasoningProviderOptions(modelId).openai,
      ...extra?.openai,
    },
  };
}

export function extractGenerateObjectReasoning(result: {
  reasoning?: unknown;
}): string | null {
  if (typeof result.reasoning !== "string") return null;
  const trimmed = result.reasoning.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readBriefReasoningSummary(
  brief: Record<string, unknown> | null | undefined,
): string | null {
  if (!brief) return null;
  const value = brief[BRIEF_REASONING_SUMMARY_KEY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function attachBriefReasoningSummary(
  brief: Record<string, unknown>,
  reasoning: string | null,
): Record<string, unknown> {
  if (!reasoning) return brief;
  return { ...brief, [BRIEF_REASONING_SUMMARY_KEY]: reasoning };
}

export function omitBriefReasoningSummary(
  brief: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!brief) return null;
  if (!(BRIEF_REASONING_SUMMARY_KEY in brief)) return brief;
  const { [BRIEF_REASONING_SUMMARY_KEY]: _removed, ...rest } = brief;
  return rest;
}

function asTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function formatPagesLine(pages: unknown): string | null {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  const parts = pages.slice(0, 8).map((page) => {
    if (!page || typeof page !== "object") return null;
    const rec = page as Record<string, unknown>;
    const name = asTrimmedString(rec.name) ?? "Sida";
    const path = asTrimmedString(rec.path);
    const sections = Array.isArray(rec.sections)
      ? rec.sections
          .slice(0, 6)
          .map((section) => {
            if (!section || typeof section !== "object") return null;
            const sec = section as Record<string, unknown>;
            return asTrimmedString(sec.heading) ?? asTrimmedString(sec.type);
          })
          .filter((label): label is string => Boolean(label))
      : [];
    const title = path ? `${name} (${path})` : name;
    return sections.length > 0 ? `${title} — ${sections.join(", ")}` : title;
  });
  const compact = parts.filter((part): part is string => Boolean(part));
  return compact.length > 0 ? `Sidor: ${compact.join("; ")}` : null;
}

function formatPaletteLine(brief: Record<string, unknown>): string | null {
  const vis =
    brief.visualDirection && typeof brief.visualDirection === "object"
      ? (brief.visualDirection as Record<string, unknown>)
      : null;
  const palette =
    vis?.colorPalette && typeof vis.colorPalette === "object"
      ? (vis.colorPalette as Record<string, unknown>)
      : null;
  if (!palette) return null;
  const swatches = ["primary", "secondary", "accent", "background", "text"]
    .map((key) => asTrimmedString(palette[key]))
    .filter((value): value is string => Boolean(value));
  return swatches.length > 0 ? `Palett: ${swatches.join(" · ")}` : null;
}

function formatTypographyLine(brief: Record<string, unknown>): string | null {
  const vis =
    brief.visualDirection && typeof brief.visualDirection === "object"
      ? (brief.visualDirection as Record<string, unknown>)
      : null;
  const typography =
    vis?.typography && typeof vis.typography === "object"
      ? (vis.typography as Record<string, unknown>)
      : null;
  if (!typography) return null;
  const headings = asTrimmedString(typography.headings);
  const body = asTrimmedString(typography.body);
  if (!headings && !body) return null;
  if (headings && body) return `Typografi: rubriker ${headings}, brödtext ${body}`;
  if (headings) return `Typografi: rubriker ${headings}`;
  return `Typografi: brödtext ${body}`;
}

export function formatDeepBriefBlueprint(
  brief: Record<string, unknown> | null | undefined,
): string | null {
  if (!brief) return null;
  const lines: string[] = [];
  const pitch = asTrimmedString(brief.oneSentencePitch);
  if (pitch) lines.push(`Pitch: ${pitch}`);
  const pages = formatPagesLine(brief.pages);
  if (pages) lines.push(pages);
  const palette = formatPaletteLine(brief);
  if (palette) lines.push(palette);
  const typography = formatTypographyLine(brief);
  if (typography) lines.push(typography);
  return lines.length > 0 ? lines.join("\n") : null;
}

/**
 * The brief's own assumption sentences for a short order
 * (`briefExpansionSchema`), in the customer's language. Empty unless the
 * expansion was applied. The customer card (H09) and the admin log read the
 * same lines.
 */
export function readBriefAssumptionLines(
  brief: Record<string, unknown> | null | undefined,
): string[] {
  const expansion =
    brief?.expansion && typeof brief.expansion === "object"
      ? (brief.expansion as Record<string, unknown>)
      : null;
  if (expansion?.applied !== true || !Array.isArray(expansion.assumptions)) return [];
  return expansion.assumptions
    .map((item) =>
      item && typeof item === "object" ? asTrimmedString((item as Record<string, unknown>).text) : null,
    )
    .filter((text): text is string => Boolean(text))
    .slice(0, 8);
}

/**
 * What the brief assumed for a short order, in the customer's own language.
 * Shown ahead of reasoning or ritning in the admin log; customers see the same
 * lines on the generation card.
 */
export function formatBriefAssumptions(
  brief: Record<string, unknown> | null | undefined,
): string | null {
  const lines = readBriefAssumptionLines(brief);
  if (lines.length === 0) return null;
  return [
    "Så tolkade vi din korta beskrivning (säg till om något ska ändras):",
    ...lines.map((text) => `• ${text}`),
  ].join("\n");
}

function withAssumptions(assumptions: string | null, text: string | null): string | null {
  if (!assumptions) return text;
  return text ? `${assumptions}\n\n${text}` : assumptions;
}

export type DeepBriefVisibility = {
  reasoning: string | null;
  blueprint: string | null;
};

/**
 * Prefer model reasoning. When it is missing (Redis cache v1, Anthropic,
 * empty generateObject.reasoning) fall back to the brief's key content.
 */
export function buildDeepBriefVisibility(
  brief: Record<string, unknown> | null | undefined,
): DeepBriefVisibility {
  const reasoning = readBriefReasoningSummary(brief);
  const assumptions = formatBriefAssumptions(brief);
  if (reasoning) {
    return { reasoning: withAssumptions(assumptions, reasoning), blueprint: null };
  }
  return { reasoning: null, blueprint: withAssumptions(assumptions, formatDeepBriefBlueprint(brief)) };
}

/** Assumption lines on the init stream meta; null when the meta does not carry them. */
export function readBriefAssumptionLinesFromMeta(meta: Record<string, unknown>): string[] | null {
  if (!Array.isArray(meta.deepBriefAssumptions)) return null;
  const lines = meta.deepBriefAssumptions
    .map(asTrimmedString)
    .filter((line): line is string => Boolean(line))
    .slice(0, 8);
  return lines.length > 0 ? lines : null;
}

export function readDeepBriefVisibilityFromMeta(meta: Record<string, unknown>): DeepBriefVisibility {
  const reasoning =
    typeof meta.deepBriefReasoning === "string" && meta.deepBriefReasoning.trim()
      ? meta.deepBriefReasoning.trim()
      : null;
  const blueprint =
    typeof meta.deepBriefBlueprint === "string" && meta.deepBriefBlueprint.trim()
      ? meta.deepBriefBlueprint.trim()
      : null;
  if (reasoning) return { reasoning, blueprint: null };
  return { reasoning: null, blueprint };
}
