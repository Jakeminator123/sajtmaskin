/**
 * API Route: Competitor Discovery
 * POST /api/wizard/competitors
 *
 * Uses AI to identify relevant competitors for a given business,
 * returning structured data including approximate coordinates for map display.
 */

import { resolveOwnEngineModelId } from "@/lib/models/catalog";
import { NextResponse } from "next/server";
import { generateText } from "ai";
import { createDirectModel } from "@/lib/builder/direct-model";
import { getWorkloadDefaultModelFromManifest } from "@/lib/ai-models/load-manifest";
import {
  workloadOpenAIProviderOptions,
  workloadResponsesReasoning,
} from "@/lib/ai-models/workload-reasoning";
import OpenAI from "openai";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import { requireNotBot } from "@/lib/bot-protection";
import { debugLog, errorLog } from "@/lib/utils/debug";
import { authorizeWizardRun } from "@/lib/wizard/authorize-wizard-run";
import { FEATURES, SECRETS } from "@/lib/config";
import { braveWebSearch } from "@/lib/brave-search";
import { withWizardRouteBudget } from "@/lib/wizard/route-budget";
import { isWizardAbortError, raceWizardDeadline } from "@/lib/wizard/route-deadline";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";

export const runtime = "nodejs";
/** Keep as a numeric literal — Next bakes `maxDuration` at build time. Do not raise without p95/p99. */
export const maxDuration = 35;

const WIZARD_WORKLOAD_ID = "wizard_enrich_competitors";
const COMPETITORS_MODEL =
  getWorkloadDefaultModelFromManifest(WIZARD_WORKLOAD_ID) ?? "openai/gpt-6.2-sol";
const RESPONSES_MODEL = resolveOwnEngineModelId(COMPETITORS_MODEL);
const MAX_COMPETITORS_BODY_BYTES = 8_192;

const requestSchema = z.object({
  wizardRunId: z.string().uuid(),
  companyName: z.string().min(1).max(300),
  industry: z.string().min(1).max(200),
  location: z.string().max(300).optional().default(""),
  existingWebsite: z.string().max(2048).optional().default(""),
});

export interface Competitor {
  name: string;
  description: string;
  website?: string;
  lat?: number;
  lng?: number;
  isInspiration?: boolean;
}

interface CompetitorsResponse {
  competitors: Competitor[];
  marketInsight?: string;
}

const EMPTY: CompetitorsResponse = { competitors: [] };

const competitorSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().min(1).max(500),
  website: z.string().max(500).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  isInspiration: z.boolean().optional(),
});

const responseSchema = z.object({
  competitors: z.array(competitorSchema).max(6).default([]),
  marketInsight: z.string().max(500).optional(),
});

const COMPETITORS_JSON_SCHEMA = {
  type: "object" as const,
  properties: {
    competitors: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          name: { type: "string" as const },
          description: { type: "string" as const },
          website: { type: ["string", "null"] as unknown as "string" },
          lat: { type: ["number", "null"] as unknown as "number" },
          lng: { type: ["number", "null"] as unknown as "number" },
          isInspiration: { type: ["boolean", "null"] as unknown as "boolean" },
        },
        required: ["name", "description", "website", "lat", "lng", "isInspiration"] as const,
        additionalProperties: false,
      },
    },
    marketInsight: { type: ["string", "null"] as unknown as "string" },
  },
  required: ["competitors", "marketInsight"] as const,
  additionalProperties: false,
} as const;

function normalizeResponse(raw: unknown): CompetitorsResponse {
  if (!raw || typeof raw !== "object") return EMPTY;
  const parsed = responseSchema.safeParse(raw);
  if (parsed.success) return parsed.data;

  const obj = raw as Record<string, unknown>;
  const competitors = Array.isArray(obj.competitors)
    ? obj.competitors
        .map((item) => {
          const c = competitorSchema.safeParse(item);
          return c.success ? c.data : null;
        })
        .filter((c): c is Competitor => Boolean(c))
        .slice(0, 5)
    : [];

  return {
    competitors,
    marketInsight: typeof obj.marketInsight === "string" ? obj.marketInsight.slice(0, 500) : undefined,
  };
}

export async function POST(req: Request) {
  return withRateLimit(req, "ai:chat", () =>
    withWizardRouteBudget(
      req,
      { route: "competitors", maxDurationSeconds: maxDuration },
      async ({ deadline, stages, setOutcome }) => {
        try {
          stages.mark("validate");
          const botError = requireNotBot(req);
          if (botError) {
            setOutcome("client_error");
            return botError;
          }

          const bodyResult = await readRequestJsonWithLimit<unknown>(
            req,
            MAX_COMPETITORS_BODY_BYTES,
          );
          if (!bodyResult.ok && bodyResult.reason === "too_large") {
            setOutcome("client_error");
            return NextResponse.json({ error: "Request too large", ...EMPTY }, { status: 413 });
          }
          const body = bodyResult.ok ? bodyResult.value : null;
          const parsed = requestSchema.safeParse(body);
          if (!parsed.success) {
            setOutcome("client_error");
            return NextResponse.json({ error: "Validation failed", ...EMPTY }, { status: 400 });
          }

          const { companyName, industry, location, existingWebsite, wizardRunId } = parsed.data;
          debugLog("WIZARD", "Competitors request", { companyName, industry, location });

          stages.mark("authorize");
          const authorized = await authorizeWizardRun(req, wizardRunId);
          if (!authorized.ok) {
            setOutcome("auth_denied");
            return authorized.response;
          }

          if (!FEATURES.useResponsesApi) {
            if (!SECRETS.openaiApiKey) {
              setOutcome("unavailable");
              return NextResponse.json({ error: "OPENAI_API_KEY saknas", ...EMPTY }, { status: 503 });
            }
          }

          const locationHint = location ? `i ${location}` : "i Sverige";
          const websiteHint = existingWebsite ? `\nDeras nuvarande sajt: ${existingWebsite}` : "";

          let braveContext = "";
          if (FEATURES.useBraveSearch) {
            stages.mark("search");
            const braveQuery = [companyName, industry, location, "konkurrenter"]
              .filter(Boolean)
              .join(" ");
            const searchResults = await raceWizardDeadline(deadline.signal, () =>
              braveWebSearch(braveQuery, 8),
            );
            if (searchResults.length > 0) {
              const formatted = searchResults
                .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.description}`)
                .join("\n");
              braveContext = `\n\nRiktiga sökresultat att basera analysen på:\n${formatted}\n\nAnvänd informationen ovan för att identifiera verkliga konkurrenter. Prioritera företag som finns i sökresultaten.`;
              debugLog("WIZARD", "Brave search for competitors", { query: braveQuery, count: searchResults.length });
            }
          }

          const competitorsPrompt = `Du är en svensk marknadsanalytiker. Analysera konkurrenter.

Företag: ${companyName}
Bransch: ${industry}
Plats: ${locationHint}${websiteHint}${braveContext}

Regler:
- 3-5 konkurrenter som är relevanta ${locationHint}
- Minst 1-2 ska ha isInspiration:true (sajter att inspireras av)
- Inkludera ungefärliga lat/lng-koordinater för kartvisning
- website ska vara verklig URL om möjlig (null om okänd)
- Allt på svenska`;

          let normalized: CompetitorsResponse;
          stages.mark("llm");

          if (FEATURES.useResponsesApi) {
            const openai = new OpenAI({ apiKey: SECRETS.openaiApiKey });

            const response = await raceWizardDeadline(deadline.signal, () =>
              openai.responses.create(
                {
                  model: RESPONSES_MODEL,
                  max_output_tokens: 8_192,
                  ...workloadResponsesReasoning(WIZARD_WORKLOAD_ID, RESPONSES_MODEL),
                  instructions: competitorsPrompt,
                  input: "Generera konkurrentanalys baserat på instruktionerna.",
                  text: {
                    format: {
                      type: "json_schema",
                      name: "competitor_analysis",
                      schema: COMPETITORS_JSON_SCHEMA,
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
            debugLog("WIZARD", "Responses API competitors completed", { model: RESPONSES_MODEL });
          } else {
            const result = await raceWizardDeadline(deadline.signal, () =>
              generateText({
                model: createDirectModel(COMPETITORS_MODEL),
                prompt: `${competitorsPrompt}

Returnera BARA JSON (inget annat):
{"competitors":[{"name":"","description":"Kort beskrivning","website":"https://...","lat":59.33,"lng":18.07,"isInspiration":true}],"marketInsight":"Kort marknadsinblick"}

- Bara JSON, inget annat`,
                maxRetries: 1,
                maxOutputTokens: 8_192,
                abortSignal: deadline.signal,
                ...workloadOpenAIProviderOptions(WIZARD_WORKLOAD_ID, COMPETITORS_MODEL),
              }),
            );

            let parsedResponse: unknown = {};
            try {
              const text = result.text?.trim() || "";
              const jsonMatch = text.match(/\{[\s\S]*\}/);
              if (jsonMatch) parsedResponse = JSON.parse(jsonMatch[0]);
            } catch {
              debugLog("WIZARD", "Failed to parse competitors JSON");
            }

            normalized = normalizeResponse(parsedResponse);
          }

          stages.mark("respond");
          debugLog("WIZARD", "Competitors response", {
            count: normalized.competitors.length,
            hasInsight: Boolean(normalized.marketInsight),
          });

          setOutcome("ok");
          return NextResponse.json(normalized);
        } catch (err) {
          if (isWizardAbortError(err, deadline.signal)) {
            setOutcome("deadline");
            return NextResponse.json(EMPTY);
          }
          setOutcome("error");
          errorLog("WIZARD", "Competitors error", err);
          return NextResponse.json(EMPTY);
        }
      },
    ),
  );
}

