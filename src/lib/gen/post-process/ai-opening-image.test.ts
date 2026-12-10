// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  features: { aiOpeningImage: true },
  credentials: vi.fn(),
  generate: vi.fn(),
  put: vi.fn(),
  record: vi.fn(),
  context: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ FEATURES: mocks.features }));
vi.mock("@vercel/blob", () => ({ put: mocks.put }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: mocks.record, getLlmUsageContext: mocks.context }));
vi.mock("@/lib/media/image-generation-provider", async (original) => ({
  ...await original<typeof import("@/lib/media/image-generation-provider")>(),
  getImageGenerationCredentials: mocks.credentials,
  generateOpenAiImage: mocks.generate,
}));

import { ImageModerationError } from "@/lib/media/image-generation-provider";
import {
  buildOpeningImagePrompt,
  createOpeningAiImage,
  MAX_AI_OPENING_IMAGES_PER_BUILD,
  openingImageFormat,
} from "./ai-opening-image";

const request = { subject: "Bilverkstad med verktygsvagn", avoid: "people", mood: "lugn", width: 1440, height: 900 };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.features.aiOpeningImage = true;
  mocks.credentials.mockReturnValue({ apiKey: "k", blobToken: "b" });
  mocks.context.mockReturnValue({ userId: "owner" });
  mocks.generate.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), model: "gpt-image-2-2026-04-21", usage: { inputTokens: 80, outputTokens: 158 } });
  mocks.put.mockImplementation(async (path: string) => ({ url: "https://x.public.blob.vercel-storage.com/" + path }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("is off unless the flag, the customer's switch and the keys are all there", () => {
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })).toBeTypeOf("function");
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: false })).toBeUndefined();
  expect(createOpeningAiImage({ chatId: "c" })).toBeUndefined();
  mocks.credentials.mockReturnValueOnce(null);
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })).toBeUndefined();
  mocks.features.aiOpeningImage = false;
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })).toBeUndefined();
});

it("asks for the cheapest quality, stores the image and logs its cost on the build", async () => {
  const generate = createOpeningAiImage({ chatId: "chat-1", imageGenerations: true })!;
  await expect(generate(request)).resolves.toEqual({
    url: expect.stringMatching(/^https:\/\/x\.public\.blob\.vercel-storage\.com\/builds\/projects\/chat-1\/ai-images\/oppning-[0-9a-f]{32}\.webp$/),
    query: request.subject,
  });
  expect(mocks.generate).toHaveBeenCalledWith("k", expect.objectContaining({
    quality: "low", format: "landscape", userId: "owner",
  }));
  expect(mocks.put).toHaveBeenCalledWith(expect.any(String), expect.any(Buffer), expect.objectContaining({
    access: "public", contentType: "image/webp", token: "b",
  }));
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    phase: "image", model: "gpt-image-2-2026-04-21", priceModel: "gpt-image-2",
    usage: { inputTokens: 80, outputTokens: 158 },
  }));
});

it("makes at most two images per build", async () => {
  const generate = createOpeningAiImage({ chatId: "c", imageGenerations: true })!;
  for (let i = 0; i < MAX_AI_OPENING_IMAGES_PER_BUILD + 2; i++) await generate(request);
  expect(MAX_AI_OPENING_IMAGES_PER_BUILD).toBe(2);
  expect(mocks.generate).toHaveBeenCalledTimes(2);
});

it("returns nothing on a refusal or failure, so the fallback stays", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const generate = createOpeningAiImage({ chatId: "c", imageGenerations: true })!;
  mocks.generate.mockRejectedValueOnce(new ImageModerationError("blocked"));
  await expect(generate(request)).resolves.toBeNull();
  mocks.generate.mockRejectedValueOnce(new Error("timeout"));
  await expect(generate(request)).resolves.toBeNull();
  expect(mocks.put).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
  warn.mockRestore();
});

it("never asks for faces, people in focus, text or brands", () => {
  const prompt = buildOpeningImagePrompt(request);
  expect(prompt).toContain("Subject: Bilverkstad med verktygsvagn.");
  expect(prompt).toContain("No faces and no person as the main subject.");
  expect(prompt).toContain("No text, letters, signs, logos or brand names");
  expect(prompt).toContain("Avoid: people.");
  expect(openingImageFormat(1440, 900)).toBe("landscape");
  expect(openingImageFormat(375, 500)).toBe("portrait");
  expect(openingImageFormat(800, 800)).toBe("square");
});
