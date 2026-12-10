// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  materializeImages: vi.fn(),
  credentials: vi.fn(),
}));
vi.mock("@/lib/config", async (original) => {
  const config = await original<typeof import("@/lib/config")>();
  return { ...config, FEATURES: { ...config.FEATURES, aiOpeningImage: true } };
});
vi.mock("@/lib/media/image-generation-provider", async (original) => ({
  ...await original<typeof import("@/lib/media/image-generation-provider")>(),
  getImageGenerationCredentials: mocks.credentials,
}));
vi.mock("@/lib/gen/post-process/image-materializer", async (original) => ({
  ...await original<typeof import("@/lib/gen/post-process/image-materializer")>(),
  materializeImages: mocks.materializeImages,
}));

import { runDeepImageMaterialization } from "./image-phase";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.credentials.mockReturnValue({ apiKey: "k", blobToken: "b" });
  mocks.materializeImages.mockImplementation(async (content: string) => ({
    content, replacedCount: 0, searchHitCount: 0, fallbackCount: 0, resolvedUrls: new Set(), credits: new Map(),
  }));
});

// Etapp B1: the customer's «AI-bilder» switch decides whether the image step
// may ask for an AI image, even with the flag and the keys in place.
it.each([false, undefined])("hands the image step no AI image when the switch is %s", async (imageGenerations) => {
  await runDeepImageMaterialization({ content: "<main />", maxReplacements: 4, chatId: "c", imageGenerations });
  expect(mocks.materializeImages).toHaveBeenCalledOnce();
  expect(mocks.materializeImages.mock.calls[0][1]).not.toHaveProperty("aiOpeningImage");
});

it("hands the image step an AI image when the switch is on", async () => {
  await runDeepImageMaterialization({ content: "<main />", maxReplacements: 4, chatId: "c", imageGenerations: true });
  expect(mocks.materializeImages.mock.calls[0][1].aiOpeningImage).toBeTypeOf("function");
});

// BILD 2 B: the build's creator with its prefetched image replaces this step's own.
it("hands the image step the build's prefetching creator when there is one", async () => {
  const openingAiImage = vi.fn();
  await runDeepImageMaterialization({ content: "<main />", maxReplacements: 4, chatId: "c", imageGenerations: true, openingAiImage });
  expect(mocks.materializeImages.mock.calls[0][1].aiOpeningImage).toBe(openingAiImage);
});

it("never uses the prefetching creator when the switch is off", async () => {
  await runDeepImageMaterialization({ content: "<main />", maxReplacements: 4, chatId: "c", imageGenerations: false, openingAiImage: vi.fn() });
  expect(mocks.materializeImages.mock.calls[0][1]).not.toHaveProperty("aiOpeningImage");
});
