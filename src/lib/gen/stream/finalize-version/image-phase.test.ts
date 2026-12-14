// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serializeCodeProject } from "@/lib/gen/parser";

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

import { LEGACY_STOCK_PHOTO_FALLBACK, STOCK_PHOTO_FALLBACK } from "@/lib/gen/post-process/priority-stock-photo";
import { applyMaterializedPhotoCredits, runDeepImageMaterialization } from "./image-phase";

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

// FOTO (samordnarbeslut 2026-12-10): in the campaign's first build the draft's
// opening leads. No AI image is ordered, and no requested subject replaces the
// draft's photograph; the company's own opening photo still comes first.
describe("the campaign's first build", () => {
  const ownPhoto = {
    source: "customer-upload" as const, url: "https://blob.example/eget-kafe.jpg",
    desktop: { width: 1440, height: 900, position: "center" }, mobile: { width: 375, height: 500, position: "center" },
  };
  const imageLed = (selected: typeof ownPhoto | null = null) => ({
    designPlan: {
      composition: { direction: "image-led" }, sectionDecisions: [], assets: [],
      imagery: { opening: { route: "/", section: "hero", requestedSubject: "Kafé med nybryggt kaffe", selected, fallback: "graphic" } },
    },
  }) as never;
  const heroPhoto = serializeCodeProject([{
    path: "app/page.tsx", language: "tsx",
    content: 'export default function Page(){ return <main><section><h1>Kafé</h1><img src="/bilder/foto-1.webp" alt="Kaffe bryggs för hand genom ett filter." data-stock-photo-role="hero" /></section></main>; }',
  }]);

  it("orders no AI image, even with the switch on and a prefetching creator", async () => {
    await runDeepImageMaterialization({
      content: "<main />", maxReplacements: 4, chatId: "c", imageGenerations: true, openingAiImage: vi.fn(),
      campaignDraftOpening: true,
    });
    expect(mocks.materializeImages.mock.calls[0][1]).not.toHaveProperty("aiOpeningImage");
  });

  it("keeps the draft's hero photograph where an image-led plan asks for its subject", async () => {
    // Any other build: the requested subject takes the hero's place.
    await runDeepImageMaterialization({ content: heroPhoto, buildSpec: imageLed(), maxReplacements: 4, chatId: "c", imageGenerations: true });
    expect(mocks.materializeImages.mock.calls[0][0]).toContain("/placeholder.svg?role=hero");

    await runDeepImageMaterialization({
      content: heroPhoto, buildSpec: imageLed(), maxReplacements: 4, chatId: "c", imageGenerations: true, campaignDraftOpening: true,
    });
    const [content, options] = mocks.materializeImages.mock.calls[1];
    expect(content).toBe(heroPhoto);
    expect(options.openingImage.requestedSubject).toBeNull();
    expect(options).not.toHaveProperty("aiOpeningImage");
  });

  // FOTO F2: the image step keeps the start page's hero off Unsplash only here.
  it("tells the image step the draft's opening leads, and no other build", async () => {
    await runDeepImageMaterialization({ content: heroPhoto, maxReplacements: 4, chatId: "c", campaignDraftOpening: true });
    await runDeepImageMaterialization({ content: heroPhoto, maxReplacements: 4, chatId: "c" });
    expect(mocks.materializeImages.mock.calls[0][1]).toMatchObject({ draftOpening: true });
    expect(mocks.materializeImages.mock.calls[1][1]).not.toHaveProperty("draftOpening");
  });

  it("still puts the company's own opening photo first", async () => {
    await runDeepImageMaterialization({
      content: heroPhoto, buildSpec: imageLed(ownPhoto), maxReplacements: 4, chatId: "c", imageGenerations: true, campaignDraftOpening: true,
    });
    const [content, options] = mocks.materializeImages.mock.calls[0];
    expect(content).not.toContain('src="/bilder/foto-1.webp"');
    expect(content).toContain("/placeholder.svg?role=hero");
    expect(options.openingImage.selected.url).toBe(ownPhoto.url);
  });
});

// Omtag of pilot 2 (G1): a version saved with the unsized fallback gets the sized one on its next finalize.
describe("the fallback graphic saved before it had a size", () => {
  const page = serializeCodeProject([{ path: "app/page.tsx", language: "tsx",
    content: `const items = [{ src: "${LEGACY_STOCK_PHOTO_FALLBACK}", alt: "Studio", caption: "Exempelbild" }];\nexport default function Page() { return null; }\n` }]);

  it("is the current fallback after every finalize path's credit step", () => {
    const content = applyMaterializedPhotoCredits(page);
    expect(content).not.toContain(LEGACY_STOCK_PHOTO_FALLBACK);
    expect(content).toContain(STOCK_PHOTO_FALLBACK);
  });

  it("reaches the materializer as the current fallback", async () => {
    await runDeepImageMaterialization({ content: page, maxReplacements: 4 });
    const [sent] = mocks.materializeImages.mock.calls[0];
    expect(sent).not.toContain(LEGACY_STOCK_PHOTO_FALLBACK);
    expect(sent).toContain(STOCK_PHOTO_FALLBACK);
  });
});
