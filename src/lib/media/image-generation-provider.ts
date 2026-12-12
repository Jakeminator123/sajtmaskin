import { createHash } from "node:crypto";
import { del, put } from "@vercel/blob";
import { z } from "zod";
import { buildBlobPath } from "@/lib/vercel/blob-service";
import { PROJECT_MEDIA_LIBRARY_CATEGORY } from "./project-media-library";
import { MAX_MEDIA_FILE_BYTES } from "./upload-limits";
import {
  IMAGE_GENERATION_MIME_TYPE,
  IMAGE_GENERATION_MODEL,
  type ImageGenerationFormat,
  IMAGE_GENERATION_SIZES,
} from "./image-generation-contract";

const OPENAI_IMAGES_URL = "https://api.openai.com/v1/images/generations";
/** OpenAI anger «upp till 2 minuter» för svåra beställningar. */
export const IMAGE_REQUEST_TIMEOUT_MS = 150_000;
const WEBP_COMPRESSION = 82;

const imagesResponseSchema = z.object({
  data: z.array(z.object({ b64_json: z.string().min(1) })).nonempty(),
  model: z.string().optional(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }).partial().optional(),
});
const errorSchema = z.object({
  error: z.object({ code: z.string().nullish() }),
});

/** OpenAI:s egen innehållskontroll nekade beställningen. */
export class ImageModerationError extends Error {}
/** Svaret var inte en WebP-bild inom mediebibliotekets gräns. */
export class InvalidImageOutputError extends Error {}

export function getImageGenerationCredentials(
  onUnavailable?: (missing: { openai: boolean; blob: boolean }) => void,
) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const blobToken = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (apiKey && blobToken) return { apiKey, blobToken };
  onUnavailable?.({ openai: !apiKey, blob: !blobToken });
  return null;
}

/** OpenAI rekommenderar ett hashat id per slutanvändare för missbruksskydd. */
export function imageSafetyIdentifier(userId: string): string {
  return createHash("sha256").update("sajtmaskin:" + userId).digest("hex").slice(0, 64);
}

function isModerationBlock(body: unknown): boolean {
  const parsed = errorSchema.safeParse(body);
  if (!parsed.success) return false;
  return ["moderation_blocked", "content_policy_violation"].includes(parsed.data.error.code ?? "");
}

function isWebp(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const text = new TextDecoder("latin1");
  return text.decode(bytes.subarray(0, 4)) === "RIFF" && text.decode(bytes.subarray(8, 12)) === "WEBP";
}

export type GeneratedImage = {
  bytes: Uint8Array;
  model: string;
  usage: { inputTokens: number | null; outputTokens: number | null };
};

/**
 * Nivån ett bildanrop kördes på, för `recordLlmUsage({ serviceTier })` (K6,
 * SM-174). Images API har inget `service_tier`-fält och prissidan ingen
 * Fast-flik för bilder (`config/ai_models/pricing.json`), så anropet går alltid
 * på Standard. Utan nivå märktes bildraderna `unknown`; priset är detsamma.
 */
export const IMAGE_GENERATION_SERVICE_TIER = "default";

/**
 * Ett anrop till OpenAI:s Images API. Modereringen är OpenAI:s egen
 * (`moderation: "auto"`, standard). Inget `service_tier`: fältet finns inte i
 * Images API, så anropet går på Standard.
 */
export async function generateOpenAiImage(apiKey: string, input: {
  prompt: string;
  format: ImageGenerationFormat;
  quality: "low" | "medium";
  userId: string;
  signal?: AbortSignal;
}): Promise<GeneratedImage> {
  const timeout = AbortSignal.timeout(IMAGE_REQUEST_TIMEOUT_MS);
  const response = await fetch(OPENAI_IMAGES_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: IMAGE_GENERATION_MODEL,
      prompt: input.prompt,
      n: 1,
      size: IMAGE_GENERATION_SIZES[input.format],
      quality: input.quality,
      output_format: "webp",
      output_compression: WEBP_COMPRESSION,
      moderation: "auto",
      safety_identifier: imageSafetyIdentifier(input.userId),
    }),
    cache: "no-store",
    redirect: "error",
    signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout,
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (isModerationBlock(body)) throw new ImageModerationError("OpenAI moderation blocked the image");
    // The provider body can echo request details; keep only the status.
    throw new Error("OpenAI image request failed: " + response.status);
  }
  const parsed = imagesResponseSchema.safeParse(body);
  if (!parsed.success) throw new InvalidImageOutputError("OpenAI returned no image");
  const bytes = Uint8Array.from(Buffer.from(parsed.data.data[0].b64_json, "base64"));
  if (bytes.byteLength > MAX_MEDIA_FILE_BYTES || !isWebp(bytes)) {
    throw new InvalidImageOutputError("OpenAI image is not WebP within the media limit");
  }
  return {
    bytes,
    model: parsed.data.model ?? IMAGE_GENERATION_MODEL,
    usage: {
      inputTokens: parsed.data.usage?.input_tokens ?? null,
      outputTokens: parsed.data.usage?.output_tokens ?? null,
    },
  };
}

export type ImageBlobOwner = { userId: string; projectId: string; filename: string };
export type StoredImage = { filename: string; url: string; path: string; size: number };

function imageBlobPath(owner: ImageBlobOwner): string {
  return buildBlobPath(owner.userId, owner.filename, {
    projectId: owner.projectId,
    category: PROJECT_MEDIA_LIBRARY_CATEGORY,
  });
}

export async function storeGeneratedImage(
  blobToken: string,
  bytes: Uint8Array,
  owner: ImageBlobOwner,
): Promise<StoredImage> {
  const path = imageBlobPath(owner);
  const blob = await put(path, Buffer.from(bytes), {
    access: "public",
    token: blobToken,
    contentType: IMAGE_GENERATION_MIME_TYPE,
    addRandomSuffix: false,
    allowOverwrite: true,
  });
  return { filename: owner.filename, url: blob.url, path, size: bytes.byteLength };
}

export async function cleanupGeneratedImage(blobToken: string, owner: ImageBlobOwner): Promise<void> {
  // Server-derived pathname, same reasoning as the video cleanup.
  await del(imageBlobPath(owner), { token: blobToken });
}
