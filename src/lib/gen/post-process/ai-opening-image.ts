import { createHash } from "node:crypto";
import { put } from "@vercel/blob";
import { AI_OPENING_IMAGE_SETTINGS, FEATURES, type AiOpeningImageQuality } from "@/lib/config";
import { IMAGE_GENERATION_MIME_TYPE, IMAGE_GENERATION_MODEL, type ImageGenerationFormat } from "@/lib/media/image-generation-contract";
import {
  generateOpenAiImage,
  getImageGenerationCredentials,
  IMAGE_GENERATION_SERVICE_TIER,
  ImageModerationError,
} from "@/lib/media/image-generation-provider";
import { getLlmUsageContext, recordLlmUsage } from "@/lib/observability/llm-usage";
import { buildBlobPath } from "@/lib/vercel/blob-service";
import { warnLog } from "@/lib/utils/debug";

/**
 * Etapp B1 och BILD 2: en AI-bild i öppningen.
 *
 * - Bakom `SAJTMASKIN_AI_OPENING_IMAGE` (av som standard) och kundens reglage
 *   «AI-bilder» (`imageGenerations`).
 * - När: fotosökningen gav inget foto, eller motivet ber om något ett stockfoto
 *   inte ger (tecknat, illustrerat, 3D-stil, en uttrycklig AI-bild). Kundens
 *   eget foto och ett namngivet Unsplash-id vinner alltid (materializern).
 * - `gpt-image-2`, kvalitet i `AI_OPENING_IMAGE_SETTINGS.quality` (medium som
 *   standard: $0,041 liggande/stående, $0,053 kvadrat; low $0,005/$0,006.
 *   OpenAI:s bildguide, «Historical output costs», 2026-12-10).
 * - Tak: högst `MAX_AI_OPENING_IMAGES_PER_BUILD` per bygge, och per sajt
 *   `AI_OPENING_IMAGE_SETTINGS.budgetOre` i vår kostnad före påslag, summerat
 *   ur `llm_usage` (fas `image`). Är taket nått blir det foto eller reservyta.
 * - Kostnaden skrivs i `llm_usage` (fas `image`) och ingår därför i byggets
 *   pris. Ingen egen kreditrad.
 * - Ett fel, en nekad beställning, en tidsgräns eller ett oläsbart tak ger
 *   reservytan som förut.
 * - Bilden ligger i finalizens kritiska väg. Medium liggande tog 25–27 s i tre
 *   mätningar (2026-12-10), så bilden får 45 s och uppladdningen 15 s.
 * - BILD 2 B: känner planen motivet startas bilden redan med kodgenereringen
 *   (`opening-image-prefetch.ts`) och finalize tar den färdig. Samma tak.
 */
export const MAX_AI_OPENING_IMAGES_PER_BUILD = 2;
export const AI_OPENING_IMAGE_TIMEOUT_MS = 45_000;
export const AI_OPENING_IMAGE_UPLOAD_TIMEOUT_MS = 15_000;

/** Bildens utdata per kvalitet och format (bildguiden, 2026-12-10), plus prompten. */
const OUTPUT_COST_MICRO_USD: Record<AiOpeningImageQuality, Record<ImageGenerationFormat, number>> = {
  low: { landscape: 5_000, portrait: 5_000, square: 6_000 },
  medium: { landscape: 41_000, portrait: 41_000, square: 53_000 },
};
const PROMPT_ALLOWANCE_MICRO_USD = 1_000;

export function estimateOpeningImageCostMicroUsd(quality: AiOpeningImageQuality, format: ImageGenerationFormat): number {
  return OUTPUT_COST_MICRO_USD[quality][format] + PROMPT_ALLOWANCE_MICRO_USD;
}

export type OpeningImageStyle = "photo" | "illustrated";
export type OpeningAiImageRequest = {
  subject: string;
  avoid?: string;
  mood?: string;
  width: number;
  height: number;
  style?: OpeningImageStyle;
  /** `preferred`: motivet ber om en AI-bild; `missing-photo`: sökningen missade. */
  reason?: "preferred" | "missing-photo";
};
export type OpeningAiImage = (request: OpeningAiImageRequest) => Promise<{ url: string; query: string } | null>;

export function openingImageFormat(width: number, height: number): ImageGenerationFormat {
  const ratio = width / height;
  if (ratio > 1.15) return "landscape";
  if (ratio < 0.87) return "portrait";
  return "square";
}

const NOT_A_LETTER_BEFORE = "(?<![\\p{L}\\p{N}])";
const NOT_A_LETTER_AFTER = "(?![\\p{L}\\p{N}])";
const words = (pattern: string) => new RegExp(NOT_A_LETTER_BEFORE + "(?:" + pattern + ")" + NOT_A_LETTER_AFTER, "iu");

/**
 * Stilar ett stockfoto inte ger. Bara stilformer: «illustration»,
 * «illustrerad», «illustrated», aldrig verbet («illustrerar», «illustrating»).
 * «3D» bara som stil, inte en 3D-skrivare.
 */
const ILLUSTRATION = "illustration(?:s|en|er|erna|sstil)?|illustrerad(?:e|t)?|illustrated";
const ILLUSTRATED_STYLE = words([
  ILLUSTRATION, "tecknad\\p{L}*", "tecknat", "cartoon\\p{L}*", "animerad\\p{L}*", "animerat", "animated", "anime",
  "akvarell\\p{L}*", "watercolou?r\\p{L}*", "vektorgrafik", "vector (?:art|style|illustration)", "isometri\\p{L}*",
  "pixel ?art", "claymation", "seriestil", "serieteckning\\p{L}*", "comic(?: book)? style",
  `3d[- ](?:stil|style|render\\p{L}*|grafik|${ILLUSTRATION}|animer\\p{L}*|figur\\p{L}*)`, "(?:rendered in|rendrad i) 3d",
].join("|"));
/** Motiv som inte finns som foto, eller en uttrycklig beställning av en AI-bild. */
const NOT_STOCKABLE = words([
  "ai[- ]?(?:bild\\p{L}*|genererad\\p{L}*|image|generated)", "genererad bild", "generated image",
  "surreal\\p{L}*", "fantasy", "fantasi(?:bild|värld|landskap)\\p{L}*", "sci-fi", "science fiction",
].join("|"));

/**
 * Deterministiskt och utan modellanrop: ber motivet om något ett stockfoto
 * inte ger? Då får bygget skapa en AI-bild även när sökningen hittar ett foto.
 */
export function openingImagePreference(subject: string): { preferred: boolean; style: OpeningImageStyle } {
  const illustrated = ILLUSTRATED_STYLE.test(subject);
  return { preferred: illustrated || NOT_STOCKABLE.test(subject), style: illustrated ? "illustrated" : "photo" };
}

/**
 * Miljö, föremål och händer. Aldrig ansikten, personer i fokus, text eller
 * märken. Reglerna står efter motivet och går före det, eftersom briefen kan
 * styra motivet mot personer («frisör som klipper en kund»).
 */
export function buildOpeningImagePrompt(request: OpeningAiImageRequest): string {
  const clean = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const illustrated = request.style === "illustrated";
  return [
    illustrated
      ? "Illustration for the opening section of a small business website, drawn in the visual style the subject names."
      : "Photorealistic photo for the opening section of a small business website.",
    `Subject: ${clean(request.subject)}.`,
    clean(request.mood) && `Mood: ${clean(request.mood)}.`,
    "These rules override the subject:",
    "Show the place, objects or hands at work.",
    "No faces, no portraits and no person as the main subject. If the subject names people, show their place, tools or hands instead.",
    "No text, letters, signs, logos or brand names anywhere in the image.",
    clean(request.avoid) && `Avoid: ${clean(request.avoid)}.`,
    illustrated
      ? "Calm composition with room for a headline."
      : "Natural light, calm composition with room for a headline.",
  ].filter(Boolean).join(" ");
}

/** Vad som återstår av sajtens tak, i mikro-USD. `null` när taket inte går att läsa. */
async function readBudgetLeftMicroUsd(chatId: string): Promise<number | null> {
  try {
    // Dynamiskt: `@/lib/db/client` kastar vid import utan databas, och den här
    // modulen laddas av hela finalize-kedjan.
    const [{ sumChatImageCostMicroUsd }, { getGenerationBillingSettings }] = await Promise.all([
      import("@/lib/db/services/llm-usage"),
      import("@/lib/db/services/generation-billing"),
    ]);
    const [spentMicroUsd, settings] = await Promise.all([
      sumChatImageCostMicroUsd(chatId),
      getGenerationBillingSettings(),
    ]);
    const budgetMicroUsd = Math.floor((AI_OPENING_IMAGE_SETTINGS.budgetOre * 1_000_000) / settings.usdToSekOre);
    return budgetMicroUsd - spentMicroUsd;
  } catch {
    return null;
  }
}

/** En bild som ligger i Blob men vars kostnadsrad väntar på besked: användes den? */
type StoredImage = { url: string; query: string; settle: (used: boolean) => void };

/**
 * BILD 2 B: ett byggs bildskapare, delad av förhandsbilden och finalize.
 * Taket per sajt och `MAX_AI_OPENING_IMAGES_PER_BUILD` gäller båda tillsammans.
 */
export type OpeningAiImageSession = {
  /** Materializerns skapare. Samma motiv, format, stil och skäl som förhandsbilden ger förhandsbilden. */
  generate: OpeningAiImage;
  /**
   * Startar förhandsbilden. `planned` avgör vilken bild (eller ingen); den
   * registreras direkt, så en finalize som hinner före väntar på beskedet i
   * stället för att beställa en egen. Högst en gång per bygge.
   */
  prefetch: (planned: Promise<OpeningAiImageRequest | null>) => void;
  /**
   * Körningens slut. En förhandsbild som ingen tog stoppas om den ännu inte
   * är klar: körningen släpper sin spärr utan att vänta på bilden, och nästa
   * bygge ska inte kunna läsa taket medan en oräknad bild fortfarande skapas.
   * En bild som hann landa loggas `ok: false`, `opening_image_unused`, och en
   * stoppad uppladdning `blob_put_failed`: båda räknas i taket men inte i
   * kundens pris. Kastar aldrig.
   */
  settle: () => Promise<void>;
};

const sameImage = (a: OpeningAiImageRequest, b: OpeningAiImageRequest) =>
  a.subject === b.subject && (a.style ?? "photo") === (b.style ?? "photo") && a.reason === b.reason &&
  openingImageFormat(a.width, a.height) === openingImageFormat(b.width, b.height);

/**
 * Kan bygget få en AI-bild alls: flaggan, kundens reglage och nycklarna.
 * Läses innan prompten skrivs (`plansOpeningImagePrefetch`). Chatten krävs
 * inte här: ett första bygge skriver prompten innan chatten skapas.
 * `createOpeningAiImageSession` kräver chatten utöver detta.
 */
export function openingAiImageAvailable(input: { imageGenerations?: boolean }): boolean {
  return FEATURES.aiOpeningImage && input.imageGenerations === true && getImageGenerationCredentials() !== null;
}

/**
 * Returnerar en bildskapare för ett bygge, eller `undefined` när flaggan,
 * reglaget, nycklarna eller chatten saknas. Skaparen kastar aldrig.
 */
export function createOpeningAiImage(input: {
  chatId?: string | null;
  imageGenerations?: boolean;
}): OpeningAiImage | undefined {
  return createOpeningAiImageSession(input)?.generate;
}

/**
 * Samma skapare som `createOpeningAiImage`, med förhandsbild. `signal` är
 * byggets: avbryts bygget avbryts bildanropet och uppladdningen.
 */
export function createOpeningAiImageSession(input: {
  chatId?: string | null;
  imageGenerations?: boolean;
  signal?: AbortSignal;
}): OpeningAiImageSession | undefined {
  if (!openingAiImageAvailable(input) || !input.chatId) return undefined;
  const credentials = getImageGenerationCredentials();
  if (!credentials) return undefined;
  const chatId = input.chatId;
  const buildSignal = input.signal;
  // `settle` stops a prefetch nobody took; finalize's own image never outlives finalize.
  const prefetchStop = new AbortController();
  const stopped = (prefetch: boolean) => buildSignal?.aborted === true || (prefetch && prefetchStop.signal.aborted);
  const withBuild = (timeout: AbortSignal, prefetch: boolean) => {
    const stops = [buildSignal, prefetch ? prefetchStop.signal : undefined]
      .filter((signal): signal is AbortSignal => signal !== undefined);
    return stops.length ? AbortSignal.any([timeout, ...stops]) : timeout;
  };
  const quality = AI_OPENING_IMAGE_SETTINGS.quality;
  let used = 0;
  let reservedMicroUsd = 0;
  let budgetLeft: Promise<number | null> | undefined;
  let prefetched: { request: Promise<OpeningAiImageRequest | null>; image: Promise<StoredImage | null>; taken: boolean } | undefined;

  const produce = async (request: OpeningAiImageRequest, prefetch: boolean): Promise<StoredImage | null> => {
    if (used >= MAX_AI_OPENING_IMAGES_PER_BUILD || !request.subject.trim() || stopped(prefetch)) return null;
    used += 1;
    const format = openingImageFormat(request.width, request.height);
    const estimate = estimateOpeningImageCostMicroUsd(quality, format);
    budgetLeft ??= readBudgetLeftMicroUsd(chatId);
    const left = await budgetLeft;
    if (stopped(prefetch)) return null;
    if (left === null || left - reservedMicroUsd < estimate) {
      warnLog("images", "AI opening image skipped, the site's image budget is used up or unreadable", {
        reason: left === null ? "budget_unreadable" : "budget_reached",
      });
      return null;
    }
    reservedMicroUsd += estimate;
    const prompt = buildOpeningImagePrompt(request);
    const owner = getLlmUsageContext().userId ?? chatId;
    const startedAt = Date.now();
    let imageReturned = false;
    try {
      const image = await generateOpenAiImage(credentials.apiKey, {
        prompt,
        format,
        quality,
        userId: owner,
        signal: withBuild(AbortSignal.timeout(AI_OPENING_IMAGE_TIMEOUT_MS), prefetch),
      });
      imageReturned = true;
      const durationMs = Date.now() - startedAt;
      // OpenAI har tagit betalt nu, så raden skrivs även om uppladdningen
      // fallerar eller bilden aldrig används: den behövs för avstämningen mot
      // OpenAI och för sajtens tak. En bild som aldrig når sidan skrivs med
      // `ok: false`, och den raden räknas inte i kundens pris
      // (`buildGenerationQuote` räknar den bara som vår kostnad, SM-170).
      const recordCost = (outcome: "delivered" | "blob_put_failed" | "opening_image_unused") => recordLlmUsage({
        phase: "image",
        model: image.model,
        priceModel: IMAGE_GENERATION_MODEL,
        chatId,
        usage: { inputTokens: image.usage.inputTokens, outputTokens: image.usage.outputTokens },
        // Images API har bara Standard; samma pris som förut, nu märkt (SM-174).
        serviceTier: IMAGE_GENERATION_SERVICE_TIER,
        durationMs,
        ...(outcome !== "delivered" && { ok: false, errorCode: outcome }),
        meta: {
          kind: request.reason === "preferred" ? "opening-preferred" : "opening-fallback",
          quality,
          style: request.style ?? "photo",
          delivered: outcome === "delivered",
          ...(prefetch && { prefetched: true }),
        },
      });
      const digest = createHash("sha256").update(image.bytes).digest("hex").slice(0, 32);
      const path = buildBlobPath("builds", `oppning-${digest}.webp`, {
        projectId: chatId,
        category: "ai-images",
      });
      let blob: Awaited<ReturnType<typeof put>>;
      try {
        blob = await put(path, Buffer.from(image.bytes), {
          access: "public",
          token: credentials.blobToken,
          contentType: IMAGE_GENERATION_MIME_TYPE,
          addRandomSuffix: false,
          allowOverwrite: true,
          abortSignal: withBuild(AbortSignal.timeout(AI_OPENING_IMAGE_UPLOAD_TIMEOUT_MS), prefetch),
        });
      } catch (error) {
        recordCost("blob_put_failed");
        throw error;
      }
      let settled = false;
      return {
        url: blob.url,
        query: request.subject,
        settle: (imageUsed) => {
          if (settled) return;
          settled = true;
          recordCost(imageUsed ? "delivered" : "opening_image_unused");
        },
      };
    } catch (error) {
      // No image came back, so no cost row will be written: the estimate goes
      // back to the site's budget for the build's other image. An image that
      // came back has its row (`blob_put_failed`, or later in `settle`) and
      // keeps its reservation.
      if (!imageReturned) reservedMicroUsd -= estimate;
      warnLog("images", "AI opening image unavailable, keeping the fallback", {
        reason: buildSignal?.aborted ? "build_aborted" : stopped(prefetch) ? "run_ended"
          : error instanceof ImageModerationError ? "moderation_blocked" : "failed",
      });
      return null;
    }
  };

  const handOut = (image: StoredImage | null) => {
    if (!image) return null;
    image.settle(true);
    return { url: image.url, query: image.query };
  };

  return {
    generate: async (request) => {
      if (prefetched && !prefetched.taken) {
        const planned = await prefetched.request;
        if (planned && !prefetched.taken && sameImage(planned, request)) {
          prefetched.taken = true;
          return handOut(await prefetched.image);
        }
      }
      return handOut(await produce(request, false));
    },
    prefetch: (planned) => {
      if (prefetched) return;
      const request = planned.catch(() => null);
      prefetched = {
        request,
        image: request.then((next) => next ? produce(next, true) : null),
        taken: false,
      };
    },
    settle: async () => {
      if (!prefetched || prefetched.taken) return;
      prefetched.taken = true;
      prefetchStop.abort();
      (await prefetched.image)?.settle(false);
    },
  };
}
