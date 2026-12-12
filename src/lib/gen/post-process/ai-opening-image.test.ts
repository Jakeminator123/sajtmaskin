// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  features: { aiOpeningImage: true },
  settings: { quality: "medium" as "low" | "medium", budgetOre: 1_500 },
  spent: vi.fn(),
  billing: vi.fn(),
  credentials: vi.fn(),
  generate: vi.fn(),
  put: vi.fn(),
  record: vi.fn(),
  context: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ FEATURES: mocks.features, AI_OPENING_IMAGE_SETTINGS: mocks.settings }));
vi.mock("@/lib/db/services/llm-usage", () => ({ sumChatImageCostMicroUsd: mocks.spent }));
vi.mock("@/lib/db/services/generation-billing", () => ({ getGenerationBillingSettings: mocks.billing }));
vi.mock("@vercel/blob", () => ({ put: mocks.put }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: mocks.record, getLlmUsageContext: mocks.context }));
vi.mock("@/lib/media/image-generation-provider", async (original) => ({
  ...await original<typeof import("@/lib/media/image-generation-provider")>(),
  getImageGenerationCredentials: mocks.credentials,
  generateOpenAiImage: mocks.generate,
}));

import { ImageModerationError } from "@/lib/media/image-generation-provider";
import {
  AI_OPENING_IMAGE_TIMEOUT_MS,
  AI_OPENING_IMAGE_UPLOAD_TIMEOUT_MS,
  buildOpeningImagePrompt,
  createOpeningAiImage,
  createOpeningAiImageSession,
  estimateOpeningImageCostMicroUsd,
  MAX_AI_OPENING_IMAGES_PER_BUILD,
  openingAiImageAvailable,
  openingImageFormat,
  openingImagePreference,
} from "./ai-opening-image";

const request = { subject: "Bilverkstad med verktygsvagn", avoid: "people", mood: "lugn", width: 1440, height: 900 };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.features.aiOpeningImage = true;
  mocks.settings.quality = "medium";
  mocks.settings.budgetOre = 1_500;
  mocks.spent.mockResolvedValue(0);
  mocks.billing.mockResolvedValue({ usdToSekOre: 1_000 });
  mocks.credentials.mockReturnValue({ apiKey: "k", blobToken: "b" });
  mocks.context.mockReturnValue({ userId: "owner" });
  mocks.generate.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), model: "gpt-image-2-2026-04-21", usage: { inputTokens: 80, outputTokens: 158 } });
  mocks.put.mockImplementation(async (path: string) => ({ url: "https://x.public.blob.vercel-storage.com/" + path }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("is off unless the flag, the customer's switch and the keys are all there", () => {
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })).toBeTypeOf("function");
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: false })).toBeUndefined();
  expect(createOpeningAiImage({ chatId: "c" })).toBeUndefined();
  expect(createOpeningAiImage({ imageGenerations: true })).toBeUndefined();
  mocks.credentials.mockReturnValueOnce(null);
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })).toBeUndefined();
  mocks.features.aiOpeningImage = false;
  expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })).toBeUndefined();
});

it("asks for the configured quality, stores the image and logs its cost on the site", async () => {
  const generate = createOpeningAiImage({ chatId: "chat-1", imageGenerations: true })!;
  await expect(generate(request)).resolves.toEqual({
    url: expect.stringMatching(/^https:\/\/x\.public\.blob\.vercel-storage\.com\/builds\/projects\/chat-1\/ai-images\/oppning-[0-9a-f]{32}\.webp$/),
    query: request.subject,
  });
  expect(mocks.generate).toHaveBeenCalledWith("k", expect.objectContaining({
    quality: "medium", format: "landscape", userId: "owner",
  }));
  expect(mocks.spent).toHaveBeenCalledExactlyOnceWith("chat-1");
  expect(mocks.put).toHaveBeenCalledWith(expect.any(String), expect.any(Buffer), expect.objectContaining({
    access: "public", contentType: "image/webp", token: "b",
  }));
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    phase: "image", model: "gpt-image-2-2026-04-21", priceModel: "gpt-image-2",
    chatId: "chat-1", usage: { inputTokens: 80, outputTokens: 158 },
    // SM-174: the Images API runs on Standard only, so the row names it instead of `unknown`.
    serviceTier: "default",
    meta: expect.objectContaining({ delivered: true, quality: "medium", kind: "opening-fallback" }),
  }));
  expect(mocks.record.mock.calls[0][0]).not.toHaveProperty("ok");
});

it("gives the image 45 s and the upload 15 s, since both sit in the finalize's critical path", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const generate = createOpeningAiImage({ chatId: "c", imageGenerations: true })!;
  await generate(request);
  expect([AI_OPENING_IMAGE_TIMEOUT_MS, AI_OPENING_IMAGE_UPLOAD_TIMEOUT_MS]).toEqual([45_000, 15_000]);
  expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([45_000, 15_000]);
  expect(mocks.generate.mock.calls[0][1].signal).toBe(timeout.mock.results[0].value);
  expect(mocks.put.mock.calls[0][2].abortSignal).toBe(timeout.mock.results[1].value);
});

it("logs the paid image when the upload fails, but not as part of the customer's price", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.put.mockRejectedValueOnce(new Error("blob timeout"));
  const generate = createOpeningAiImage({ chatId: "c", imageGenerations: true })!;
  await expect(generate(request)).resolves.toBeNull();
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    phase: "image", usage: { inputTokens: 80, outputTokens: 158 },
    ok: false, errorCode: "blob_put_failed",
    meta: expect.objectContaining({ delivered: false }),
  }));
  warn.mockRestore();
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

it("uses the low quality when it is configured", async () => {
  mocks.settings.quality = "low";
  const generate = createOpeningAiImage({ chatId: "c", imageGenerations: true })!;
  await generate(request);
  expect(mocks.generate).toHaveBeenCalledWith("k", expect.objectContaining({ quality: "low" }));
});

it("stops at the site's budget in our cost before markup, counted from earlier images", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  // 15 kr at 10,00 kr/USD = 1 500 000 µUSD; a medium landscape image is estimated at 42 000 µUSD.
  expect(estimateOpeningImageCostMicroUsd("medium", "landscape")).toBe(42_000);
  mocks.spent.mockResolvedValue(1_500_000 - 42_000);
  await expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })!(request)).resolves.not.toBeNull();
  mocks.spent.mockResolvedValue(1_500_000 - 41_999);
  await expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })!(request)).resolves.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("converts the budget at the billing settings' exchange rate", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  // 15 kr at 10,50 kr/USD = floor(1 500 × 1 000 000 / 1 050) = 1 428 571 µUSD.
  mocks.billing.mockResolvedValue({ usdToSekOre: 1_050 });
  mocks.spent.mockResolvedValue(1_428_571 - 42_000);
  await expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })!(request)).resolves.not.toBeNull();
  mocks.spent.mockResolvedValue(1_428_571 - 41_999);
  await expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })!(request)).resolves.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("counts the build's own first image against the budget before a second", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.spent.mockResolvedValue(1_500_000 - 60_000);
  const generate = createOpeningAiImage({ chatId: "c", imageGenerations: true })!;
  await expect(generate(request)).resolves.not.toBeNull();
  await expect(generate(request)).resolves.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
  expect(mocks.spent).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("makes no image when the budget is zero or cannot be read", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.settings.budgetOre = 0;
  await expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })!(request)).resolves.toBeNull();
  mocks.settings.budgetOre = 1_500;
  mocks.spent.mockRejectedValue(new Error("db down"));
  await expect(createOpeningAiImage({ chatId: "c", imageGenerations: true })!(request)).resolves.toBeNull();
  expect(mocks.generate).not.toHaveBeenCalled();
  warn.mockRestore();
});

// BILD 2 B: one creator per build, shared by the prefetched image and finalize.
const prefetchRequest = { ...request, style: "photo" as const, reason: "missing-photo" as const };
const newSession = (signal?: AbortSignal) => createOpeningAiImageSession({ chatId: "c", imageGenerations: true, signal })!;

it("is off for the prefetch too unless the flag, the switch, the chat and the keys are there", () => {
  expect(createOpeningAiImageSession({ chatId: "c", imageGenerations: true })).toBeDefined();
  expect(createOpeningAiImageSession({ chatId: "c", imageGenerations: false })).toBeUndefined();
  expect(createOpeningAiImageSession({ imageGenerations: true })).toBeUndefined();
  mocks.features.aiOpeningImage = false;
  expect(createOpeningAiImageSession({ chatId: "c", imageGenerations: true })).toBeUndefined();
});

// AIBILDSPILL: a first build writes its prompt before its chat exists, so the
// prompt's check needs no chat. The image itself still needs one.
it("is available to the prompt without a chat, on the flag, the switch and the keys", () => {
  expect(openingAiImageAvailable({ imageGenerations: true })).toBe(true);
  expect(createOpeningAiImageSession({ imageGenerations: true })).toBeUndefined();
  expect(openingAiImageAvailable({ imageGenerations: false })).toBe(false);
  expect(openingAiImageAvailable({})).toBe(false);
  mocks.credentials.mockReturnValueOnce(null);
  expect(openingAiImageAvailable({ imageGenerations: true })).toBe(false);
  mocks.features.aiOpeningImage = false;
  expect(openingAiImageAvailable({ imageGenerations: true })).toBe(false);
});

it("hands finalize the prefetched image for the same subject and format, made once", async () => {
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await expect(session.generate({ ...prefetchRequest, width: 1600, avoid: "people, crowds" })).resolves.toEqual({
    url: expect.stringContaining("/ai-images/oppning-"), query: request.subject,
  });
  expect(mocks.generate).toHaveBeenCalledOnce();
  await session.settle();
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    phase: "image", meta: expect.objectContaining({ delivered: true, prefetched: true }),
  }));
  expect(mocks.record.mock.calls[0][0]).not.toHaveProperty("ok");
});

it("logs a prefetched image finalize never took as unused: in the site's cap, not in the price", async () => {
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await vi.waitFor(() => expect(mocks.put).toHaveBeenCalledOnce());
  await session.settle();
  expect(mocks.generate).toHaveBeenCalledOnce();
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    phase: "image", chatId: "c", usage: { inputTokens: 80, outputTokens: 158 },
    ok: false, errorCode: "opening_image_unused",
    meta: expect.objectContaining({ delivered: false, prefetched: true }),
  }));
  await session.settle();
  expect(mocks.record).toHaveBeenCalledOnce();
});

it("logs nothing at the end when there was no prefetched image or finalize took it", async () => {
  const plain = newSession();
  await plain.settle();
  plain.prefetch(Promise.resolve(null));
  await plain.settle();
  expect(mocks.generate).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
});

it("makes finalize's own image when the request differs from the prefetch, both under the same two-image cap", async () => {
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  const portrait = { ...prefetchRequest, width: 375, height: 500 };
  await expect(session.generate(portrait)).resolves.not.toBeNull();
  await expect(session.generate({ ...prefetchRequest, subject: "Annat motiv" })).resolves.toBeNull();
  expect(mocks.generate).toHaveBeenCalledTimes(2);
  expect(mocks.generate.mock.calls.map(([, call]) => call.format)).toEqual(["landscape", "portrait"]);
  await session.settle();
  expect(mocks.record.mock.calls.map(([row]) => row.errorCode ?? "delivered").sort()).toEqual(["delivered", "opening_image_unused"]);
});

it("reserves the prefetched image in the site's budget before finalize asks for another", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.spent.mockResolvedValue(1_500_000 - 60_000);
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await expect(session.generate({ ...prefetchRequest, width: 800, height: 800 })).resolves.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
  expect(mocks.spent).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("gives a failed prefetch's reservation back, so finalize can still make its own image", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const square = { ...prefetchRequest, width: 800, height: 800 };
  // Budget left for exactly one square image; the failed landscape prefetch must not hold any of it.
  mocks.spent.mockResolvedValue(1_500_000 - estimateOpeningImageCostMicroUsd("medium", "square"));
  mocks.generate.mockRejectedValueOnce(new Error("provider timeout"));
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  await expect(session.generate(square)).resolves.not.toBeNull();
  expect(mocks.generate).toHaveBeenCalledTimes(2);
  expect(mocks.generate.mock.calls[1][1].format).toBe("square");
  await session.settle();
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ meta: expect.objectContaining({ delivered: true }) }));
  warn.mockRestore();
});

it("keeps the reservation of an image that was paid for but never uploaded", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.spent.mockResolvedValue(1_500_000 - estimateOpeningImageCostMicroUsd("medium", "square"));
  mocks.put.mockRejectedValueOnce(new Error("blob timeout"));
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await vi.waitFor(() => expect(mocks.record).toHaveBeenCalledOnce());
  await expect(session.generate({ ...prefetchRequest, width: 800, height: 800 })).resolves.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("treats a prefetch decision that fails as no prefetch", async () => {
  const session = newSession();
  session.prefetch(Promise.reject(new Error("search crashed")));
  await expect(session.generate(prefetchRequest)).resolves.not.toBeNull();
  await expect(session.settle()).resolves.toBeUndefined();
  expect(mocks.generate).toHaveBeenCalledOnce();
  expect(mocks.record.mock.calls[0][0].meta).not.toHaveProperty("prefetched");
});

it("lets a finalize that comes before the prefetch's decision wait for it instead of ordering its own", async () => {
  let decide!: (next: typeof prefetchRequest | null) => void;
  const session = newSession();
  session.prefetch(new Promise((resolve) => { decide = resolve; }));
  const asked = session.generate(prefetchRequest);
  await Promise.resolve();
  expect(mocks.generate).not.toHaveBeenCalled();
  decide(prefetchRequest);
  await expect(asked).resolves.not.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
});

it("gives finalize its own image when the prefetch decided against one", async () => {
  const session = newSession();
  session.prefetch(Promise.resolve(null));
  await expect(session.generate(prefetchRequest)).resolves.not.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
  expect(mocks.record.mock.calls[0][0].meta).not.toHaveProperty("prefetched");
});

it("stops the image call and the upload when the build is stopped", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const build = new AbortController();
  const session = newSession(build.signal);
  session.prefetch(Promise.resolve(prefetchRequest));
  await vi.waitFor(() => expect(mocks.put).toHaveBeenCalledOnce());
  const imageSignal = mocks.generate.mock.calls[0][1].signal as AbortSignal;
  const uploadSignal = mocks.put.mock.calls[0][2].abortSignal as AbortSignal;
  expect([imageSignal.aborted, uploadSignal.aborted]).toEqual([false, false]);
  build.abort();
  expect([imageSignal.aborted, uploadSignal.aborted]).toEqual([true, true]);
  // A build already stopped orders nothing more.
  await expect(session.generate({ ...prefetchRequest, width: 375, height: 500 })).resolves.toBeNull();
  expect(mocks.generate).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it("reads no budget and orders nothing once the build is stopped", async () => {
  const build = new AbortController();
  build.abort();
  const session = newSession(build.signal);
  await expect(session.generate(prefetchRequest)).resolves.toBeNull();
  expect(mocks.spent).not.toHaveBeenCalled();
  expect(mocks.generate).not.toHaveBeenCalled();
});

// The run releases its lock without waiting for the image, so a prefetch nobody
// took stops when the run ends: no image keeps running outside the site's cap
// while the customer's next build reads it.
const untilStopped = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));

it("stops a prefetched image still being made when the run ends", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.generate.mockImplementation((_key: string, call: { signal: AbortSignal }) => untilStopped(call.signal));
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await vi.waitFor(() => expect(mocks.generate).toHaveBeenCalledOnce());
  await session.settle();
  expect(mocks.generate.mock.calls[0][1].signal.aborted).toBe(true);
  expect(mocks.put).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.any(String), { reason: "run_ended" });
  warn.mockRestore();
});

it("stops a prefetched upload when the run ends, and logs the paid image outside the price", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.put.mockImplementation((_path: string, _bytes: Buffer, options: { abortSignal: AbortSignal }) => untilStopped(options.abortSignal));
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await vi.waitFor(() => expect(mocks.put).toHaveBeenCalledOnce());
  await session.settle();
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    ok: false, errorCode: "blob_put_failed", meta: expect.objectContaining({ prefetched: true }),
  }));
  warn.mockRestore();
});

it("orders no prefetched image when the run ended while the search still ran", async () => {
  let decide!: (next: typeof prefetchRequest | null) => void;
  const session = newSession();
  session.prefetch(new Promise((resolve) => { decide = resolve; }));
  const settled = session.settle();
  decide(prefetchRequest);
  await settled;
  expect(mocks.generate).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
});

it("orders no prefetched image when the run ended while the site's budget was being read", async () => {
  let readBudget!: (spent: number) => void;
  mocks.spent.mockReturnValue(new Promise((resolve) => { readBudget = resolve; }));
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await vi.waitFor(() => expect(mocks.spent).toHaveBeenCalledOnce());
  const settled = session.settle();
  readBudget(0);
  await settled;
  expect(mocks.generate).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
});

it("never stops finalize's own image at the end of the run", async () => {
  const session = newSession();
  session.prefetch(Promise.resolve(prefetchRequest));
  await expect(session.generate({ ...prefetchRequest, width: 375, height: 500 })).resolves.not.toBeNull();
  await session.settle();
  // The prefetch's signals stop with the run; finalize's own stay untouched.
  expect(mocks.generate.mock.calls.map(([, call]) => [call.format, call.signal.aborted])).toEqual([["landscape", true], ["portrait", false]]);
  expect(mocks.put.mock.calls.map(([, , options]) => options.abortSignal.aborted).sort()).toEqual([false, true]);
});

it.each([
  ["Tecknad trädgård med växthus", true, "illustrated"],
  ["Illustrated cozy bakery counter", true, "illustrated"],
  ["Hus i 3D-stil vid en sjö", true, "illustrated"],
  ["En AI-bild av en flytande ö", true, "photo"],
  ["Surrealistiskt kafé på månen", true, "photo"],
  ["Bilverkstad med verktygsvagn", false, "photo"],
  ["3D-skrivare i en verkstad", false, "photo"],
  ["Målerifirma som målar ett hus", false, "photo"],
  // The verb is not a style (review of #2126, finding 1).
  ["En bild som illustrerar vår frisörsalong", false, "photo"],
  ["Hero image illustrating a cozy cafe", false, "photo"],
  ["Illustration av en frisörsalong i pastell", true, "illustrated"],
  ["Illustrerad karta över skärgården", true, "illustrated"],
  ["Hus i 3D-illustration vid en sjö", true, "illustrated"],
  // Word boundaries: a style word inside another word is not a style.
  ["Bokhandel med animeserier", false, "photo"],
  ["Thai bilder på maten från köket", false, "photo"],
] as const)("decides from the subject alone whether a stock photo will do: %s", (subject, preferred, style) => {
  expect(openingImagePreference(subject)).toEqual({ preferred, style });
});

it("asks for an illustration in the named style, with the same rules", () => {
  const prompt = buildOpeningImagePrompt({ ...request, subject: "Tecknad trädgård", style: "illustrated" });
  expect(prompt).toMatch(/^Illustration for the opening section/);
  expect(prompt).not.toContain("Photorealistic");
  expect(prompt).toContain("No faces, no portraits and no person as the main subject.");
});

it("never asks for faces, people in focus, text or brands, even when the subject names people", () => {
  const prompt = buildOpeningImagePrompt({ ...request, subject: "Frisör som klipper en kund" });
  expect(prompt).toMatch(/^Photorealistic photo/);
  expect(prompt).toContain("Subject: Frisör som klipper en kund.");
  expect(prompt.indexOf("These rules override the subject:")).toBeGreaterThan(prompt.indexOf("Subject:"));
  expect(prompt).toContain("No faces, no portraits and no person as the main subject.");
  expect(prompt).toContain("If the subject names people, show their place, tools or hands instead.");
  expect(prompt).toContain("No text, letters, signs, logos or brand names");
  expect(prompt).toContain("Avoid: people.");
  expect(openingImageFormat(1440, 900)).toBe("landscape");
  expect(openingImageFormat(375, 500)).toBe("portrait");
  expect(openingImageFormat(800, 800)).toBe("square");
});
