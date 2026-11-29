/**
 * API Route: Analyze video presentation
 * POST /api/analyze-presentation
 *
 * Takes a transcript + optional keyframe images from a video presentation
 * and provides constructive feedback on tone, pitch quality, clarity,
 * confidence, posture, and eye contact.
 *
 * When frames are provided, uses the analyze_presentation_vision workload
 * (gpt-6.1-terra by default) via OpenAI Chat Completions with image_url parts.
 * Text-only path also prefers direct provider calls.
 */

import { resolveOwnEngineModelId } from "@/lib/models/catalog";
import { NextResponse } from "next/server";
import { generateText } from "ai";
import { getCurrentUser } from "@/lib/auth/auth";
import { createDirectModel } from "@/lib/builder/direct-model";
import { withRateLimit } from "@/lib/rate-limit";
import { z } from "zod";
import { debugLog, errorLog } from "@/lib/utils/debug";
import {
  ANALYZE_PRESENTATION_DEFAULT_MODEL,
  ANALYZE_PRESENTATION_FALLBACK_MODELS,
} from "@/lib/gen/defaults";
import { getWorkloadDefaultModelFromManifest } from "@/lib/ai-models/load-manifest";
import {
  workloadChatReasoningEffort,
  workloadOpenAIProviderOptions,
} from "@/lib/ai-models/workload-reasoning";
import { isOpenAIReasoningModelId } from "@/lib/models/openai-capabilities";

export const runtime = "nodejs";
export const maxDuration = 45;

function toOpenAiDirectModelId(model: string): string {
  return resolveOwnEngineModelId(model);
}

const TEXT_WORKLOAD_ID = "analyze_presentation";
const VISION_WORKLOAD_ID = "analyze_presentation_vision";

function isReasoningChatModel(model: string): boolean {
  return isOpenAIReasoningModelId(toOpenAiDirectModelId(model));
}

const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_FRAME_CHARS = 1_500_000;

export function isAllowedPresentationFrame(value: string): boolean {
  return value.length <= MAX_FRAME_CHARS && DATA_IMAGE_RE.test(value);
}

const requestSchema = z.object({
  transcript: z.string().min(1, "Transcript required").max(20_000),
  companyName: z.string().max(300).optional().default(""),
  industry: z.string().max(200).optional().default(""),
  language: z.string().max(20).optional().default("sv"),
  frames: z.array(z.string().max(MAX_FRAME_CHARS)).max(6).optional(),
});

const TEXT_ONLY_PROMPT = `Du är en uppmuntrande presentationscoach. Analysera denna transkribering av en elevator pitch / företagspresentation.

Svara BARA med JSON i exakt detta format:
{
  "overallScore": 7,
  "toneFeedback": "Kort feedback om ton och energi",
  "clarityFeedback": "Kort feedback om tydlighet och struktur",
  "pitchFeedback": "Kort feedback om elevator pitch-kvalitet",
  "confidenceFeedback": "Kort feedback om självsäkerhet i talet",
  "keyMessage": "Vad som kom fram som huvudbudskap",
  "suggestions": ["Förbättringsförslag 1", "Förbättringsförslag 2"],
  "strengthHighlight": "Den starkaste delen av presentationen"
}

Regler:
- Var POSITIV och uppmuntrande — lyft styrkor först
- overallScore: 1-10 (var generös, de flesta bör få 6-9)
- Alla texter på svenska
- Kort och konkret, max 1-2 meningar per fält
- suggestions: max 3, actionable`;

const VISION_PROMPT = `Du är en uppmuntrande presentationscoach. Du får en transkribering av en elevator pitch PLUS stillbilder från videon. Analysera BÅDE talet och kroppsspråket.

Svara BARA med JSON i exakt detta format:
{
  "overallScore": 7,
  "toneFeedback": "Kort feedback om ton och energi",
  "clarityFeedback": "Kort feedback om tydlighet och struktur",
  "pitchFeedback": "Kort feedback om elevator pitch-kvalitet",
  "confidenceFeedback": "Kort feedback om självsäkerhet",
  "postureFeedback": "Kort feedback om hållning och kroppsspråk",
  "eyeContactFeedback": "Kort feedback om blickkontakt och närvaro",
  "keyMessage": "Huvudbudskapet som nådde fram",
  "suggestions": ["Förbättringsförslag 1", "Förbättringsförslag 2"],
  "strengthHighlight": "Den starkaste delen av presentationen"
}

Regler för visuell analys:
- Kommentera hållning positivt: rak rygg, avslappnade axlar, öppet kroppsspråk
- Kommentera blickkontakt: tittar de i kameran? Är blicken stadig?
- Var POSITIV — lyft vad som är bra först, ge sedan milda förbättringsförslag
- overallScore: 1-10 (generös)
- Alla texter på svenska, korta (1-2 meningar per fält)
- suggestions: max 3`;


/** First balanced `{ ... }` slice — avoids greedy `/\{[\s\S]*\}/` grabbing multiple JSON-like blocks. */
function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (c === "\\") {
        escape = true;
        continue;
      }
      if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function buildFallbackAnalysis(
  transcript: string,
  hasFrames: boolean,
  shortTranscript: boolean = false,
) {
  const words = transcript.split(/\s+/).filter(Boolean);
  const excerpt = words.slice(0, 12).join(" ");
  const keyMessage = excerpt
    ? `${excerpt}${words.length > 12 ? "..." : ""}`
    : "Du presenterar ditt erbjudande tydligt.";

  return {
    overallScore: shortTranscript ? 6 : 7,
    toneFeedback: "Bra energi i tonen. Behåll lugnt tempo och tydliga pauser.",
    clarityFeedback: shortTranscript
      ? "Inspelningen är kort, så analysen blir begränsad. Lägger du till 2-3 meningar blir feedbacken mer exakt."
      : "Budskapet är begripligt. Tydlig inledning och avslut gör presentationen ännu starkare.",
    pitchFeedback:
      "Du får fram nyttan på ett bra sätt. Lyft problem → lösning → resultat i den ordningen.",
    confidenceFeedback:
      "Du låter trygg. Fortsätt med stadig rytm och korta pauser efter viktiga punkter.",
    ...(hasFrames
      ? {
          postureFeedback:
            "Håll en öppen hållning med avslappnade axlar. Små handrörelser kan förstärka budskapet.",
          eyeContactFeedback:
            "Försök hålla blicken nära kameran i nyckelmeningar för starkare närvaro.",
        }
      : {}),
    keyMessage,
    suggestions: [
      "Börja med en mening som beskriver vem ni hjälper.",
      "Ge ett konkret exempel på resultat kunden får.",
      "Avsluta med en tydlig uppmaning (t.ex. boka demo/kontakta oss).",
    ],
    strengthHighlight: "Du kommunicerar med positiv energi och tydlig riktning.",
  };
}

export async function POST(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return withRateLimit(req, "analyze:presentation", () => handlePOST(req), { userId: user.id });
}

async function handlePOST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Validation failed", details: parsed.error.issues },
        { status: 400 },
      );
    }

    const { companyName, industry, frames } = parsed.data;
    const transcript = parsed.data.transcript.trim();
    if (frames?.some((frame) => !isAllowedPresentationFrame(frame))) {
      return NextResponse.json(
        { error: "Frames must be data:image PNG/JPEG/WebP URLs" },
        { status: 400 },
      );
    }
    const hasFrames = Boolean(frames && frames.length > 0);

    if (transcript.length < 10) {
      return NextResponse.json({
        success: true,
        analysis: buildFallbackAnalysis(transcript, hasFrames, true),
        fallback: true,
      });
    }

    debugLog("PRESENTATION", "Analysis request", {
      transcriptLength: transcript.length,
      frameCount: frames?.length || 0,
      companyName,
      industry,
    });

    const contextLine = [
      companyName ? `Foretag: ${companyName}` : "",
      industry ? `Bransch: ${industry}` : "",
    ]
      .filter(Boolean)
      .join(". ");

    const userTextContent = [
      `Transkribering av presentation:`,
      `"${transcript}"`,
      contextLine ? `\n${contextLine}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    let analysisText: string;

    if (hasFrames) {
      // Use OpenAI directly with vision (the vision workload model reads images)
      analysisText = await analyzeWithVision(userTextContent, frames ?? []);
    } else {
      // Text-only path (direct provider)
      analysisText = await analyzeTextOnly(userTextContent);
    }

    // Parse JSON
    let analysis;
    try {
      const jsonBlob = extractFirstJsonObject(analysisText);
      analysis = jsonBlob ? JSON.parse(jsonBlob) : null;
    } catch {
      analysis = null;
    }

    if (!analysis) {
      analysis = buildFallbackAnalysis(transcript, hasFrames, false);
    }

    debugLog("PRESENTATION", "Analysis complete", {
      score: analysis.overallScore,
      hasVisual: hasFrames,
    });

    return NextResponse.json({ success: true, analysis });
  } catch (err) {
    errorLog("PRESENTATION", "Analysis error", err);
    return NextResponse.json(
      { error: "Presentation analysis failed" },
      { status: 500 },
    );
  }
}

/** Analyze with the vision workload model (gpt-6.1-terra default) -- reads images */
async function analyzeWithVision(userText: string, frames: string[]): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    // Fall back to text-only if no OpenAI key
    return analyzeTextOnly(userText);
  }

  const { default: OpenAI } = await import("openai");
  const openai = new OpenAI({ apiKey });

  // Build messages with images
  const imageContents = frames.slice(0, 4).map((frame) => ({
    type: "image_url" as const,
    image_url: {
      url: frame, // base64 data URL
      detail: "low" as const, // Low detail = fast + cheap
    },
  }));

  const model = toOpenAiDirectModelId(
    getWorkloadDefaultModelFromManifest(VISION_WORKLOAD_ID) ?? "gpt-6.1-terra",
  );
  const completion = await openai.chat.completions.create({
    model,
    messages: [
      { role: "system", content: VISION_PROMPT },
      {
        role: "user",
        content: [
          { type: "text", text: userText },
          ...imageContents,
        ],
      },
    ],
    // Reasoning models reject `max_tokens` + custom temperature. 8192 is the
    // total output ceiling, including Terra medium reasoning. Classic models keep
    // their smaller cap and temperature. Chat Completions still accepts image_url.
    max_completion_tokens: isReasoningChatModel(model) ? 8_192 : 600,
    ...(isReasoningChatModel(model)
      ? workloadChatReasoningEffort(VISION_WORKLOAD_ID, model)
      : { temperature: 0.7 }),
  });

  return completion.choices[0]?.message?.content?.trim() || "";
}

/** Text-only analysis (direct provider first, OpenAI fallback). */
async function analyzeTextOnly(userText: string): Promise<string> {
  try {
    const result = await generateText({
      model: createDirectModel(ANALYZE_PRESENTATION_DEFAULT_MODEL),
      messages: [
        { role: "system", content: TEXT_ONLY_PROMPT },
        { role: "user", content: userText },
      ],
      maxOutputTokens: 8_192,
      ...workloadOpenAIProviderOptions(TEXT_WORKLOAD_ID, ANALYZE_PRESENTATION_DEFAULT_MODEL),
    });
    return result.text?.trim() || "";
  } catch {
    // Fall through to OpenAI direct
  }

  // Fallback: OpenAI direct
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY saknas för presentation-analys");

  const { default: OpenAI } = await import("openai");
  const openai = new OpenAI({ apiKey });

  const fallbackModel = toOpenAiDirectModelId(
    ANALYZE_PRESENTATION_FALLBACK_MODELS[0] || ANALYZE_PRESENTATION_DEFAULT_MODEL,
  );
  const completion = await openai.chat.completions.create({
    model: fallbackModel,
    messages: [
      { role: "system", content: TEXT_ONLY_PROMPT },
      { role: "user", content: userText },
    ],
    max_completion_tokens: isReasoningChatModel(fallbackModel) ? 8_192 : 500,
    ...(isReasoningChatModel(fallbackModel)
      ? workloadChatReasoningEffort(TEXT_WORKLOAD_ID, fallbackModel)
      : { temperature: 0.7 }),
  });

  return completion.choices[0]?.message?.content?.trim() || "";
}
