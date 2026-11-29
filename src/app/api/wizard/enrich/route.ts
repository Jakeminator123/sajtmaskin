/**
 * API Route: Wizard Enrich
 * POST /api/wizard/enrich
 *
 * Takes wizard step data and returns AI-driven follow-up questions,
 * suggestions, and optionally scraped website data.
 *
 * Optimised for SPEED: uses generateText + JSON parsing instead of
 * generateObject (structured output adds ~10s overhead on some models).
 */

import { resolveOwnEngineModelId } from "@/lib/models/catalog";
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { generateText } from "ai";
import { createDirectModel } from "@/lib/builder/direct-model";
import { getWorkloadDefaultModelFromManifest } from "@/lib/ai-models/load-manifest";
import {
  workloadOpenAIProviderOptions,
  workloadResponsesReasoning,
} from "@/lib/ai-models/workload-reasoning";
import OpenAI from "openai";
import { z } from "zod";
import { requireNotBot } from "@/lib/bot-protection";
import { withRateLimit } from "@/lib/rate-limit";
import { scrapeWebsite } from "@/lib/webscraper";
import { debugLog, errorLog } from "@/lib/utils/debug";
import { authorizeWizardRun } from "@/lib/wizard/authorize-wizard-run";
import { FEATURES, SECRETS } from "@/lib/config";
import { withWizardRouteBudget } from "@/lib/wizard/route-budget";
import { isWizardAbortError, raceWizardDeadline } from "@/lib/wizard/route-deadline";

export const runtime = "nodejs";
/** Keep as a numeric literal — Next bakes `maxDuration` at build time. Do not raise without p95/p99. */
export const maxDuration = 40;

// ── Request schema ──────────────────────────────────────────────────

const MAX_SHORT_TEXT = 300;
const MAX_MEDIUM_TEXT = 3000;
const MAX_LONG_TEXT = 12000;
const MAX_URL_LENGTH = 2048;
const MAX_QUESTION_OPTIONS = 8;
const MAX_UNKNOWNS = 4;
const MAX_FOLLOWUP_QUESTIONS = 4;
const MAX_SUGGESTIONS = 4;
const MAX_PREVIOUS_FOLLOWUPS = 50;

const enrichRequestSchema = z.object({
  wizardRunId: z.string().uuid(),
  mode: z.enum(["step", "final_check"]).optional().default("step"),
  step: z.number().int().min(1).max(5),
  data: z.object({
    companyName: z.string().max(MAX_SHORT_TEXT).optional().default(""),
    industry: z.string().max(MAX_SHORT_TEXT).optional().default(""),
    location: z.string().max(MAX_SHORT_TEXT).optional().default(""),
    existingWebsite: z.string().max(MAX_URL_LENGTH).optional().default(""),
    inspirationSites: z.array(z.string().max(MAX_URL_LENGTH)).max(5).optional().default([]),
    purposes: z.array(z.string().max(MAX_SHORT_TEXT)).max(20).optional().default([]),
    targetAudience: z.string().max(MAX_MEDIUM_TEXT).optional().default(""),
    usp: z.string().max(MAX_MEDIUM_TEXT).optional().default(""),
    selectedVibe: z.string().max(MAX_SHORT_TEXT).optional().default(""),
    specialWishes: z.string().max(MAX_LONG_TEXT).optional().default(""),
    previousFollowUps: z
      .record(z.string().max(MAX_SHORT_TEXT), z.string().max(MAX_MEDIUM_TEXT))
      .refine((value) => Object.keys(value).length <= MAX_PREVIOUS_FOLLOWUPS)
      .optional()
      .default({}),
    companyLookup: z.object({
      found: z.boolean(),
      employees: z.number().optional(),
      revenueKsek: z.number().optional(),
      industries: z.array(z.string().max(MAX_SHORT_TEXT)).max(20).optional(),
      purpose: z.string().max(MAX_MEDIUM_TEXT).optional(),
    }).optional(),
    competitors: z.array(z.object({
      name: z.string().min(1).max(MAX_SHORT_TEXT),
      website: z.string().max(MAX_URL_LENGTH).optional(),
    })).max(6).optional(),
  }),
  scrapeUrl: z.string().max(MAX_URL_LENGTH).optional(),
});

const followUpDependencySchema = z.object({
  answerId: z.string().min(1).max(MAX_SHORT_TEXT),
  includes: z.array(z.string().min(1).max(MAX_SHORT_TEXT)).max(6).optional(),
  excludes: z.array(z.string().min(1).max(MAX_SHORT_TEXT)).max(6).optional(),
});

const followUpQuestionSchema = z.object({
  id: z.string().min(1).max(40),
  text: z.string().min(3).max(220),
  type: z.enum(["text", "select", "chips"]).default("text"),
  options: z.array(z.string().min(1).max(MAX_SHORT_TEXT)).max(MAX_QUESTION_OPTIONS).optional(),
  placeholder: z.string().max(MAX_SHORT_TEXT).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
  dependsOn: followUpDependencySchema.optional(),
});

const suggestionSchema = z.object({
  type: z.enum(["audience", "feature", "usp", "palette", "trend"]).default("feature"),
  text: z.string().min(2).max(MAX_SHORT_TEXT),
});

const enrichMetaSchema = z.object({
  confidence: z.number().min(0).max(1).optional(),
  needsClarification: z.boolean().optional(),
  unknowns: z.array(z.string().min(2).max(MAX_SHORT_TEXT)).max(MAX_UNKNOWNS).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
});

const enrichResponseSchema = z.object({
  questions: z.array(followUpQuestionSchema).max(MAX_FOLLOWUP_QUESTIONS).optional().default([]),
  suggestions: z.array(suggestionSchema).max(MAX_SUGGESTIONS).optional().default([]),
  insightSummary: z.string().max(MAX_MEDIUM_TEXT).optional().nullable(),
  meta: enrichMetaSchema.optional(),
});

// ── JSON Schema for Responses API structured output ─────────────────

const ENRICH_JSON_SCHEMA = {
  type: "object" as const,
  properties: {
    questions: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          id: { type: "string" as const },
          text: { type: "string" as const },
          type: { type: "string" as const, enum: ["text", "select", "chips"] },
          options: {
            type: ["array", "null"] as unknown as "array",
            items: { type: "string" as const },
          },
          placeholder: { type: ["string", "null"] as unknown as "string" },
          priority: { type: ["string", "null"] as unknown as "string", enum: ["low", "medium", "high", null] },
        },
        required: ["id", "text", "type", "options", "placeholder", "priority"] as const,
        additionalProperties: false,
      },
    },
    suggestions: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          type: { type: "string" as const, enum: ["audience", "feature", "usp", "palette", "trend"] },
          text: { type: "string" as const },
        },
        required: ["type", "text"] as const,
        additionalProperties: false,
      },
    },
    insightSummary: { type: ["string", "null"] as unknown as "string" },
    meta: {
      type: ["object", "null"] as unknown as "object",
      properties: {
        confidence: { type: "number" as const },
        needsClarification: { type: "boolean" as const },
        unknowns: { type: "array" as const, items: { type: "string" as const } },
        priority: { type: "string" as const, enum: ["low", "medium", "high"] },
      },
      required: ["confidence", "needsClarification", "unknowns", "priority"] as const,
      additionalProperties: false,
    },
  },
  required: ["questions", "suggestions", "insightSummary", "meta"] as const,
  additionalProperties: false,
} as const;

// ── Industry context ────────────────────────────────────────────────

const INDUSTRY_CONTEXT: Record<string, string> = {
  cafe: "Café/konditori",
  restaurant: "Restaurang/bar",
  retail: "Butik/detaljhandel",
  tech: "Tech/IT-företag",
  consulting: "Konsult/tjänster",
  health: "Hälsa/wellness",
  creative: "Kreativ byrå",
  education: "Utbildning",
  ecommerce: "E-handel",
  realestate: "Fastigheter/mäklare",
  other: "Företag",
};

const WIZARD_WORKLOAD_ID = "wizard_enrich_competitors";
// Manifest default is GPT-6.2 Sol at medium. This literal is only used when that default is missing.
const ENRICH_MODEL = getWorkloadDefaultModelFromManifest(WIZARD_WORKLOAD_ID) ?? "openai/gpt-6.2-sol";
const RESPONSES_MODEL = resolveOwnEngineModelId(ENRICH_MODEL);

type EnrichResponse = z.infer<typeof enrichResponseSchema>;

function toText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function makeQuestionId(index: number): string {
  return `q${index + 1}`;
}

function sanitizeQuestion(rawQuestion: unknown, index: number): z.infer<typeof followUpQuestionSchema> | null {
  if (!rawQuestion || typeof rawQuestion !== "object") return null;
  const candidate = rawQuestion as Record<string, unknown>;
  const type = toText(candidate.type).toLowerCase();
  const optionsRaw = Array.isArray(candidate.options)
    ? candidate.options.map((opt) => toText(opt)).filter(Boolean).slice(0, MAX_QUESTION_OPTIONS)
    : undefined;
  const normalizedType = type === "select" || type === "chips" ? type : "text";

  const normalized = {
    id: toText(candidate.id) || makeQuestionId(index),
    text: toText(candidate.text),
    type: normalizedType as "text" | "select" | "chips",
    options:
      normalizedType === "text"
        ? undefined
        : optionsRaw && optionsRaw.length > 0
          ? optionsRaw
          : undefined,
    placeholder: toText(candidate.placeholder) || undefined,
    priority: ["low", "medium", "high"].includes(toText(candidate.priority))
      ? (toText(candidate.priority) as "low" | "medium" | "high")
      : undefined,
    dependsOn:
      candidate.dependsOn && typeof candidate.dependsOn === "object"
        ? {
            answerId: toText((candidate.dependsOn as Record<string, unknown>).answerId),
            includes: Array.isArray((candidate.dependsOn as Record<string, unknown>).includes)
              ? ((candidate.dependsOn as Record<string, unknown>).includes as unknown[])
                  .map((item) => toText(item))
                  .filter(Boolean)
                  .slice(0, 6)
              : undefined,
            excludes: Array.isArray((candidate.dependsOn as Record<string, unknown>).excludes)
              ? ((candidate.dependsOn as Record<string, unknown>).excludes as unknown[])
                  .map((item) => toText(item))
                  .filter(Boolean)
                  .slice(0, 6)
              : undefined,
          }
        : undefined,
  };

  const parsed = followUpQuestionSchema.safeParse(normalized);
  if (!parsed.success) return null;
  if ((parsed.data.type === "select" || parsed.data.type === "chips") && !parsed.data.options?.length) {
    return { ...parsed.data, type: "text", options: undefined };
  }
  return parsed.data;
}

function normalizeResponse(raw: unknown): EnrichResponse {
  const parsed = enrichResponseSchema.safeParse(raw);
  if (parsed.success) return parsed.data;

  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const questions = Array.isArray(obj.questions)
    ? obj.questions
        .map((q, index) => sanitizeQuestion(q, index))
        .filter((q): q is z.infer<typeof followUpQuestionSchema> => Boolean(q))
        .slice(0, MAX_FOLLOWUP_QUESTIONS)
    : [];
  const suggestions = Array.isArray(obj.suggestions)
    ? obj.suggestions
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const candidate = item as Record<string, unknown>;
          const parsedSuggestion = suggestionSchema.safeParse({
            type: toText(candidate.type).toLowerCase() || "feature",
            text: toText(candidate.text),
          });
          return parsedSuggestion.success ? parsedSuggestion.data : null;
        })
        .filter((entry): entry is z.infer<typeof suggestionSchema> => Boolean(entry))
        .slice(0, MAX_SUGGESTIONS)
    : [];
  const insightSummary = toText(obj.insightSummary) || null;
  const metaParsed = enrichMetaSchema.safeParse(obj.meta);

  return {
    questions,
    suggestions,
    insightSummary,
    meta: metaParsed.success ? metaParsed.data : undefined,
  };
}

function contextHash(payload: unknown): string {
  return createHash("sha1").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
}

// ── Main handler ────────────────────────────────────────────────────

function emptyEnrichError(message: string, status: number) {
  return NextResponse.json(
    {
      error: message,
      questions: [],
      suggestions: [],
      meta: {
        confidence: 0.4,
        needsClarification: false,
        unknowns: [],
        priority: "medium",
      },
    },
    { status },
  );
}

export async function POST(req: Request) {
  return withRateLimit(req, "ai:chat", () =>
    withWizardRouteBudget(
      req,
      { route: "enrich", maxDurationSeconds: maxDuration },
      async ({ deadline, stages, setOutcome }) => {
        try {
          stages.mark("validate");
          const botError = requireNotBot(req);
          if (botError) {
            setOutcome("client_error");
            return botError;
          }

          const body = await req.json().catch(() => null);
          const parsed = enrichRequestSchema.safeParse(body);
          if (!parsed.success) {
            setOutcome("client_error");
            return NextResponse.json(
              { error: "Validation failed", details: parsed.error.issues },
              { status: 400 },
            );
          }

          const { mode, step, data, scrapeUrl, wizardRunId } = parsed.data;

          debugLog("WIZARD", "Enrich request", { mode, step, industry: data.industry, scrapeUrl });

          stages.mark("authorize");
          const authorized = await authorizeWizardRun(req, wizardRunId);
          if (!authorized.ok) {
            setOutcome("auth_denied");
            return authorized.response;
          }

          if (!FEATURES.useResponsesApi) {
            if (!SECRETS.openaiApiKey) {
              setOutcome("unavailable");
              return NextResponse.json(
                { error: "OPENAI_API_KEY saknas" },
                { status: 503 },
              );
            }
          }

          let scrapedData: {
            title?: string;
            description?: string;
            headings?: string[];
            wordCount?: number;
            hasImages?: boolean;
            textSummary?: string;
          } | null = null;

          if (scrapeUrl) {
            try {
              stages.mark("scrape");
              debugLog("WIZARD", "Scraping website", { url: scrapeUrl });
              const scraped = await raceWizardDeadline(deadline.signal, () =>
                scrapeWebsite(scrapeUrl),
              );
              scrapedData = {
                title: scraped.title || undefined,
                description: scraped.description || undefined,
                headings: scraped.headings?.slice(0, 10),
                wordCount: scraped.wordCount,
                hasImages: (scraped.images ?? 0) > 0,
                textSummary: scraped.text?.slice(0, 500),
              };
              debugLog("WIZARD", "Scrape successful", {
                title: scrapedData.title,
                wordCount: scrapedData.wordCount,
              });
            } catch (err) {
              if (isWizardAbortError(err, deadline.signal)) throw err;
              debugLog("WIZARD", "Scrape failed (non-fatal)", {
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }

      // ── Build compact prompt ────────────────────────────────────
      const industryLabel = INDUSTRY_CONTEXT[data.industry] || data.industry || "företag";
      const followUpContext = Object.entries(data.previousFollowUps)
        .filter(([, value]) => value.trim().length > 0)
        .slice(0, 8)
        .map(([key, value]) => `${key}: ${value.trim()}`);

      const companyLookupContext = data.companyLookup?.found
        ? [
            data.companyLookup.employees ? `~${data.companyLookup.employees} anställda` : null,
            data.companyLookup.revenueKsek ? `omsättning ${Math.round(data.companyLookup.revenueKsek / 1000)} MSEK` : null,
            data.companyLookup.industries?.length ? `NACE: ${data.companyLookup.industries.join(", ")}` : null,
            data.companyLookup.purpose ? `Verksamhet: ${data.companyLookup.purpose.slice(0, 120)}` : null,
          ].filter(Boolean).join(", ")
        : null;

      const competitorsContext = data.competitors?.length
        ? `Konkurrenter: ${data.competitors.slice(0, 4).map((c) => c.name).join(", ")}`
        : null;

      const contextLines = [
        `Bransch: ${industryLabel}`,
        data.companyName ? `Företag: ${data.companyName}` : null,
        data.location ? `Plats: ${data.location}` : null,
        companyLookupContext ? `Bolagsdata: ${companyLookupContext}` : null,
        competitorsContext,
        data.inspirationSites.length ? `Inspiration: ${data.inspirationSites.join(", ")}` : null,
        data.purposes.length ? `Mål: ${data.purposes.join(", ")}` : null,
        data.targetAudience ? `Målgrupp: ${data.targetAudience}` : null,
        data.usp ? `USP: ${data.usp}` : null,
        scrapedData?.title ? `Befintlig sajt: "${scrapedData.title}" (${scrapedData.wordCount || 0} ord)` : null,
        followUpContext.length ? `Tidigare följdsvar: ${followUpContext.join(" | ")}` : null,
      ].filter(Boolean).join(". ");

      const stepFocus: Record<number, string> = {
        1: "företagets storlek, unikhet och verksamhet",
        2: "målgrupp, konkurrenter, USP och kundproblem de löser",
        3: "konkurrentlandskapet, vad som saknas jämfört med toppkonkurrenter, SEO-möjligheter",
        4: "varumärkespersonlighet, visuella element, foto vs illustration",
        5: "tidsplan, integrationer (bokning, betalning, e-post), budget",
      };

      const suggestionRule = step === 2 && !data.targetAudience
        ? `- 1-2 förslag. Inkludera ALLTID en suggestion med type:"audience" som beskriver den mest sannolika målgruppen baserat på bransch, företagsnamn, plats och eventuell bolagsdata. Övriga förslag: type: usp/feature/trend`
        : `- 1-2 förslag (type: feature/usp/trend)`;

      const prompt =
        mode === "final_check"
          ? `Du hjälper en svensk företagare bygga hemsida. Svara BARA med JSON.

Kontext: ${contextLines}
Läge: Slutkontroll före slutprompt. Fokusera på oklarheter och risker.

Ge exakt detta JSON-format (inget annat):
{"questions":[{"id":"clarify1","text":"Fråga på svenska","type":"text","priority":"high"}],"suggestions":[],"insightSummary":"Kort summering","meta":{"confidence":0.0,"needsClarification":true,"unknowns":["oklarhet"],"priority":"high"}}

Regler:
- 0-3 frågor, bara om något är oklart
- Frågor ska vara korta, konkreta och direkt avgörande
- Om underlaget är tydligt: returnera questions:[] och needsClarification:false
- Bara JSON, inget annat`
          : `Du hjälper en svensk företagare bygga hemsida. Svara BARA med JSON.

Kontext: ${contextLines}
Steg ${step}/5 - fokus: ${stepFocus[step] || ""}

Ge exakt detta JSON-format (inget annat):
{"questions":[{"id":"q1","text":"Fråga på svenska","type":"text","priority":"medium"},{"id":"q2","text":"Fråga 2","type":"select","options":["Alt 1","Alt 2","Alt 3"]}],"suggestions":[{"type":"audience","text":"Beskriv målgrupp"},{"type":"feature","text":"Förslag på svenska"}],"insightSummary":"Kort sammanfattning","meta":{"confidence":0.0,"needsClarification":false,"unknowns":[],"priority":"medium"}}

Regler:
- 2 frågor max, korta och specifika för ${industryLabel}
${suggestionRule}
- Använd previousFollowUps för att undvika upprepade frågor
- Allt på svenska
- Bara JSON, inget annat`;

          let normalized: EnrichResponse;
          stages.mark("llm");

          if (FEATURES.useResponsesApi) {
            const openai = new OpenAI({ apiKey: SECRETS.openaiApiKey });

            const response = await raceWizardDeadline(deadline.signal, () =>
              openai.responses.create(
                {
                  model: RESPONSES_MODEL,
                  max_output_tokens: 8_192,
                  ...workloadResponsesReasoning(WIZARD_WORKLOAD_ID, RESPONSES_MODEL),
                  instructions: prompt,
                  input: "Generera svaret baserat på instruktionerna.",
                  text: {
                    format: {
                      type: "json_schema",
                      name: "wizard_enrich",
                      schema: ENRICH_JSON_SCHEMA,
                      strict: true,
                    },
                  },
                  store: false,
                },
                { signal: deadline.signal },
              ),
            );

            const rawParsed = JSON.parse(response.output_text);
            normalized = normalizeResponse(rawParsed);
            debugLog("WIZARD", "Responses API enrich completed", { model: RESPONSES_MODEL });
          } else {
            const result = await raceWizardDeadline(deadline.signal, () =>
              generateText({
                model: createDirectModel(ENRICH_MODEL),
                prompt,
                maxRetries: 1,
                maxOutputTokens: 8_192,
                abortSignal: deadline.signal,
                ...workloadOpenAIProviderOptions(WIZARD_WORKLOAD_ID, ENRICH_MODEL),
              }),
            );

            let parsedResponse: unknown = {};

            try {
              const text = result.text?.trim() || "";
              const jsonMatch = text.match(/\{[\s\S]*\}/);
              if (jsonMatch) {
                parsedResponse = JSON.parse(jsonMatch[0]);
              }
            } catch {
              debugLog("WIZARD", "Failed to parse enrich JSON, using empty response");
            }

            normalized = normalizeResponse(parsedResponse);
          }
          const responsePayload = {
            questions: normalized.questions || [],
            suggestions: normalized.suggestions || [],
            insightSummary: normalized.insightSummary || null,
            meta: normalized.meta || {
              confidence: normalized.questions?.length ? 0.55 : 0.8,
              needsClarification: mode === "final_check" ? normalized.questions.length > 0 : false,
              unknowns: [],
              priority: normalized.questions.some((q) => q.priority === "high") ? "high" : "medium",
            },
            scrapedData,
            contextHash: contextHash({
              mode,
              step,
              industry: data.industry,
              purposes: data.purposes,
              previousFollowUps: Object.keys(data.previousFollowUps).length,
              scrapeUrl: scrapeUrl || null,
            }),
          };

          stages.mark("respond");
          debugLog("WIZARD", "Enrich response generated", {
            mode,
            questionCount: responsePayload.questions.length,
            suggestionCount: responsePayload.suggestions.length,
            needsClarification: responsePayload.meta?.needsClarification || false,
          });

          setOutcome("ok");
          return NextResponse.json(responsePayload);
        } catch (err) {
          if (isWizardAbortError(err, deadline.signal)) {
            setOutcome("deadline");
            return emptyEnrichError("Deadline exceeded", 500);
          }
          setOutcome("error");
          errorLog("WIZARD", "Enrich error", err);
          return emptyEnrichError("Kunde inte berika underlaget. Försök igen.", 500);
        }
      },
    ),
  );
}

