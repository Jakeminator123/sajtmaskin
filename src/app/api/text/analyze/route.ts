import { resolveOwnEngineModelId } from "@/lib/models/catalog";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import OpenAI from "openai";
import { FEATURES, SECRETS } from "@/lib/config";
import { withRateLimit } from "@/lib/rate-limit";
import { getWorkloadDefaultModelFromManifest } from "@/lib/ai-models/load-manifest";
import { workloadResponsesReasoning } from "@/lib/ai-models/workload-reasoning";

export const maxDuration = 45;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_TOKENS = 8_192;
const MAX_ANALYZE_BODY_BYTES = 512 * 1024;
const MAX_CONTENT_CHARS = 100_000;
const MAX_FILENAME_CHARS = 255;
const MAX_CONTENT_TYPE_CHARS = 100;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Text Analysis API
 * =================
 *
 * Analyzes text content and suggests how to use it in a website.
 * Uses Responses API with structured output for guaranteed JSON.
 *
 * POST /api/text/analyze
 * Body: { content: string, filename: string, contentType: string }
 * Returns: { summary: string, suggestions: TextSuggestion[] }
 */

interface TextSuggestion {
  id: string;
  label: string;
  description: string;
  prompt: string;
}

const TEXT_ANALYZE_WORKLOAD_ID = "text_analyze";
const ANALYSIS_MODEL = resolveOwnEngineModelId(
  getWorkloadDefaultModelFromManifest(TEXT_ANALYZE_WORKLOAD_ID) ?? "gpt-6.2-sol",
);

const TEXT_ANALYZE_SCHEMA = {
  type: "object" as const,
  properties: {
    summary: { type: "string" as const },
    suggestions: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          id: { type: "string" as const },
          label: { type: "string" as const },
          description: { type: "string" as const },
          prompt: { type: "string" as const },
        },
        required: ["id", "label", "description", "prompt"] as const,
        additionalProperties: false,
      },
    },
  },
  required: ["summary", "suggestions"] as const,
  additionalProperties: false,
};

function getDirectApiKey(): string | null {
  const key = process.env.OPENAI_API_KEY;
  return key?.trim() || null;
}

type FallbackClientConfig = {
  client: OpenAI;
  modelId: string;
};

function createFallbackClientConfig(): FallbackClientConfig | null {
  const directApiKey = getDirectApiKey();
  if (!directApiKey) return null;
  return {
    client: new OpenAI({ apiKey: directApiKey }),
    modelId: ANALYSIS_MODEL,
  };
}

export async function POST(request: NextRequest) {
  return withRateLimit(request, "text:analyze", async () => {
    try {
      const user = await getCurrentUser(request);
      if (!user) {
        return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
      }

      const bodyResult = await readRequestJsonWithLimit<unknown>(request, MAX_ANALYZE_BODY_BYTES);
      if (!bodyResult.ok && bodyResult.reason === "too_large") {
        return NextResponse.json(
          { success: false, error: "Förfrågan är för stor" },
          { status: 413 },
        );
      }
      const body = bodyResult.ok ? asRecord(bodyResult.value) : null;
      if (!body) {
        return NextResponse.json({ success: false, error: "Ogiltig förfrågan" }, { status: 400 });
      }
      const { content, filename, contentType } = body;

      if (typeof content !== "string" || !content.trim()) {
        return NextResponse.json(
          { success: false, error: "Inget innehåll att analysera" },
          { status: 400 },
        );
      }
      if (
        (filename !== undefined && filename !== null && typeof filename !== "string") ||
        (contentType !== undefined && contentType !== null && typeof contentType !== "string")
      ) {
        return NextResponse.json({ success: false, error: "Ogiltig filmetadata" }, { status: 400 });
      }
      if (content.length > MAX_CONTENT_CHARS) {
        return NextResponse.json(
          { success: false, error: "Texten är för stor för analys" },
          { status: 413 },
        );
      }
      const normalizedFilename =
        typeof filename === "string"
          ? filename.trim().slice(0, MAX_FILENAME_CHARS) || "textfil.txt"
          : "textfil.txt";
      const normalizedContentType =
        typeof contentType === "string"
          ? contentType.trim().toLowerCase().slice(0, MAX_CONTENT_TYPE_CHARS) || "text"
          : "text";

      // Gate: without OPENAI_API_KEY we fall back to deterministic suggestions.
      if (!SECRETS.openaiApiKey) {
        console.info("[Text/Analyze] No AI keys configured, using defaults");
        return NextResponse.json({
          success: true,
          summary: `${normalizedFilename} (${content.length} tecken)`,
          suggestions: getDefaultSuggestions(content, normalizedContentType),
        });
      }

      const truncatedContent = content.substring(0, 4000);

      const instructions = `Du är en webbutvecklare som hjälper användare lägga till textinnehåll på webbplatser.

Analysera texten och föreslå 3-4 sätt att använda den i en modern webbdesign.

VIKTIGT:
- Gör förslagen plats-specifika (t.ex. hero, om oss, CTA, FAQ, footer, bloggsektion).
- Inkludera MINST ett alternativ som bara sparar texten i användarens textlager/lagring utan att rendera den på sidan ännu.
- Prompterna ska vara kompletta och inkludera själva texten.

Regler:
- Anpassa förslagen efter innehållets typ (JSON → tabeller/kort, About-text → hero/sektion)
- Prompterna ska vara specifika och inkludera den faktiska texten
- Svara på svenska
- Ge 3-4 varierande förslag`;

      const inputText = `Filnamn: ${normalizedFilename}
Filtyp: ${normalizedContentType}

Innehåll:
${truncatedContent}`;

      // ── Responses API path (structured output) ──────────────────
      if (FEATURES.useResponsesApi) {
        const openai = new OpenAI({ apiKey: SECRETS.openaiApiKey });

        const response = await openai.responses.create(
          {
            model: ANALYSIS_MODEL,
            max_output_tokens: MAX_OUTPUT_TOKENS,
            ...workloadResponsesReasoning(TEXT_ANALYZE_WORKLOAD_ID, ANALYSIS_MODEL),
            instructions,
            input: inputText,
            text: {
              format: {
                type: "json_schema",
                name: "text_analysis",
                schema: TEXT_ANALYZE_SCHEMA,
                strict: true,
              },
            },
            store: false,
          },
          { signal: request.signal, timeout: REQUEST_TIMEOUT_MS, maxRetries: 0 },
        );

        const parsed: { summary: string; suggestions: TextSuggestion[] } = JSON.parse(
          response.output_text,
        );

        console.info(
          `[Text/Analyze] Responses API: ${parsed.suggestions.length} suggestions for ${normalizedFilename}`,
        );

        return NextResponse.json({
          success: true,
          summary: parsed.summary,
          suggestions: parsed.suggestions,
        });
      }

      // ── Fallback path: direct OpenAI Responses call ───────────────
      const fallbackClient = createFallbackClientConfig();
      if (!fallbackClient) {
        return NextResponse.json({
          success: true,
          summary: `${normalizedFilename} (${content.length} tecken)`,
          suggestions: getDefaultSuggestions(content, normalizedContentType),
        });
      }

      const response = await fallbackClient.client.responses.create(
        {
          model: fallbackClient.modelId,
          max_output_tokens: MAX_OUTPUT_TOKENS,
          ...workloadResponsesReasoning(TEXT_ANALYZE_WORKLOAD_ID, fallbackClient.modelId),
          instructions,
          input: `${inputText}

Svara ENDAST med giltig JSON i detta format:
{
  "summary": "Kort beskrivning av vad texten handlar om (max 50 ord)",
  "suggestions": [
    {
      "id": "unique-id",
      "label": "Kort etikett (2-4 ord)",
      "description": "Kort beskrivning av vad detta alternativ gör",
      "prompt": "Den fullständiga prompten som ska skickas till AI:n."
    }
  ]
}`,
          store: false,
        },
        { signal: request.signal, timeout: REQUEST_TIMEOUT_MS, maxRetries: 0 },
      );

      let responseText = response.output_text || "";

      try {
        const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (jsonMatch) {
          responseText = jsonMatch[1];
        }
        const parsed = JSON.parse(responseText.trim());

        if (!parsed.suggestions || !Array.isArray(parsed.suggestions)) {
          throw new Error("Invalid response structure");
        }

        const validSuggestions = parsed.suggestions
          .filter(
            (
              s: unknown,
            ): s is {
              id: string;
              label: string;
              description: string;
              prompt: string;
            } =>
              typeof s === "object" &&
              s !== null &&
              "id" in s &&
              "label" in s &&
              "description" in s &&
              "prompt" in s &&
              typeof (s as { id: unknown }).id === "string" &&
              typeof (s as { label: unknown }).label === "string" &&
              typeof (s as { description: unknown }).description === "string" &&
              typeof (s as { prompt: unknown }).prompt === "string",
          )
          .map(
            (
              s: {
                id: string;
                label: string;
                description: string;
                prompt: string;
              },
              index: number,
            ) => ({
              id: s.id || `suggestion-${index}`,
              label: s.label,
              description: s.description,
              prompt: s.prompt,
            }),
          );

        if (validSuggestions.length === 0) {
          throw new Error("No valid suggestions");
        }

        console.info(
          `[Text/Analyze] Legacy fallback: ${validSuggestions.length} suggestions for ${normalizedFilename}`,
        );

        return NextResponse.json({
          success: true,
          summary: parsed.summary || `${normalizedFilename} analyserad`,
          suggestions: validSuggestions,
        });
      } catch (parseError) {
        console.error("[Text/Analyze] Failed to parse fallback AI response:", parseError);
        return NextResponse.json({
          success: true,
          summary: `${normalizedFilename} (${content.length} tecken)`,
          suggestions: getDefaultSuggestions(content, normalizedContentType),
        });
      }
    } catch (error: unknown) {
      console.error("[API/Text/Analyze] Error:", error);

      return NextResponse.json(
        {
          success: false,
          summary: "Kunde inte analysera filen automatiskt",
          suggestions: getDefaultSuggestions("", "text"),
        },
        { status: 500 },
      );
    }
  });
}

/**
 * Default suggestions when AI analysis fails
 */
function getDefaultSuggestions(content: string, contentType: string): TextSuggestion[] {
  const textSnippet = content.substring(0, 2000);

  if (contentType === "json") {
    return [
      {
        id: "json-table",
        label: "Visa som tabell",
        description: "Skapa en snygg tabell av JSON-datan",
        prompt: `Skapa en modern, responsiv tabell som visar följande JSON-data med zebra-striping och hover-effekter:\n\n${textSnippet}`,
      },
      {
        id: "json-cards",
        label: "Visa som kort",
        description: "Skapa ett grid av kort från datan",
        prompt: `Skapa ett responsivt grid av snygga kort från följande JSON-data:\n\n${textSnippet}`,
      },
    ];
  }

  if (contentType === "markdown") {
    return [
      {
        id: "md-styled",
        label: "Med styling",
        description: "Behåll struktur, lägg till styling",
        prompt: `Lägg till följande markdown-innehåll med snygg typografi och spacing:\n\n${textSnippet}`,
      },
      {
        id: "md-hero",
        label: "Som hero-sektion",
        description: "Förvandla till en hero",
        prompt: `Skapa en hero-sektion baserad på denna text:\n\n${textSnippet}`,
      },
    ];
  }

  return [
    {
      id: "text-section",
      label: "Innehållssektion",
      description: "En ren innehållssektion med texten",
      prompt: `Lägg till följande text som en snygg innehållssektion med bra typografi:\n\n${textSnippet}`,
    },
    {
      id: "text-about",
      label: "Om oss-sektion",
      description: "Skapa en About-sektion",
      prompt: `Skapa en "Om oss"-sektion med följande text:\n\n${textSnippet}`,
    },
    {
      id: "text-cta",
      label: "CTA/erbjudande",
      description: "Placera som call-to-action sektion",
      prompt: `Skapa en tydlig CTA-sektion (rubrik, kort text, knapp) och använd denna text som underlag. Placera sektionen nära toppen eller efter hero:\n\n${textSnippet}`,
    },
    {
      id: "text-faq",
      label: "FAQ/accordion",
      description: "Gör frågor och svar",
      prompt: `Omvandla följande text till en FAQ/accordion-sektion med 4-6 frågor/svar. Lägg sektionen i mitten av sidan:\n\n${textSnippet}`,
    },
    {
      id: "text-footer",
      label: "Footer-info",
      description: "Placera i sidfoten",
      prompt: `Extrahera den viktigaste info och placera den i sidfoten (kontakt, kort tagline) utan att göra footern för hög. Utgå från texten:\n\n${textSnippet}`,
    },
    {
      id: "text-store",
      label: "Spara i textlager",
      description: "Lagra texten för senare, rendera inte nu",
      prompt: `Spara följande text i projektets textlager/lagring för senare användning. Rendera inte på sidan nu, men bekräfta lagringsplats och hur den kan återanvändas:\n\n${textSnippet}`,
    },
  ];
}
