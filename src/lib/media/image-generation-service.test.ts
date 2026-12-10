// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reserve: vi.fn(),
  refund: vi.fn(),
  deliver: vi.fn(),
  generate: vi.fn(),
  store: vi.fn(),
  cleanup: vi.fn(),
  save: vi.fn(),
}));
vi.mock("./image-generation-store", () => ({
  reserveImageGeneration: mocks.reserve,
  refundImageGeneration: mocks.refund,
  markImageGenerationDelivered: mocks.deliver,
}));
vi.mock("@/lib/db/services/media", () => ({ saveMediaLibraryItem: mocks.save }));
vi.mock("./image-generation-provider", async (original) => ({
  ...await original<typeof import("./image-generation-provider")>(),
  generateOpenAiImage: mocks.generate,
  storeGeneratedImage: mocks.store,
  cleanupGeneratedImage: mocks.cleanup,
}));

import { ImageModerationError } from "./image-generation-provider";
import {
  AI_GENERATED_MEDIA_TAG,
  IMAGE_FAILED_REFUNDED,
  IMAGE_IN_PROGRESS,
  IMAGE_MODERATION_REFUNDED,
  IMAGE_OTHER_SITE,
  IMAGE_REMOVED,
  IMAGE_STORAGE_REFUNDED,
  orderImageGeneration,
} from "./image-generation-service";
import { MediaUploadPolicyError } from "./upload-policy-error";

const requestId = "17f20503-6c24-4c16-946b-35dbbce2af2f";
const order = { projectId: "site", prompt: "Verkstad med verktyg", format: "landscape" as const, requestId, maxCredits: 1 };
const credentials = { apiKey: "key", blobToken: "token" };
const url = "https://x.public.blob.vercel-storage.com/owner/projects/site/media-library/bild-" + requestId + ".webp";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.reserve.mockResolvedValue({ kind: "new" });
  mocks.generate.mockResolvedValue({ bytes: new Uint8Array(4), model: "gpt-image-2-2026-04-21", usage: {} });
  mocks.store.mockResolvedValue({ filename: "bild-" + requestId + ".webp", url, path: "p", size: 4 });
  mocks.save.mockResolvedValue({ id: 77 });
  mocks.refund.mockResolvedValue(true);
});

it("draws credits, generates, stores and saves the image as AI-generated in the site's library", async () => {
  await expect(orderImageGeneration("owner", order, 1, credentials)).resolves.toEqual({
    image: { id: "77", url, filename: "bild-" + requestId + ".webp", mimeType: "image/webp" },
    credits: 1,
  });
  expect(mocks.reserve).toHaveBeenCalledWith("owner", order, 1);
  expect(mocks.generate).toHaveBeenCalledWith("key", expect.objectContaining({ quality: "medium", format: "landscape", userId: "owner" }));
  expect(mocks.save).toHaveBeenCalledWith(
    "owner", "bild-" + requestId + ".webp", "bild-" + requestId + ".webp", "p", "image/webp", 4, url,
    "site", "Verkstad med verktyg", [AI_GENERATED_MEDIA_TAG, "gpt-image-2-2026-04-21"],
    expect.any(Function),
  );
  // The delivery receipt is written inside the library write's transaction.
  const afterInsert = mocks.save.mock.calls[0][10] as (tx: unknown) => Promise<void>;
  await afterInsert("tx");
  expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith("tx", "owner", requestId);
  expect(mocks.refund).not.toHaveBeenCalled();
});

it("refunds and explains when OpenAI's moderation refuses the image", async () => {
  mocks.generate.mockRejectedValue(new ImageModerationError("blocked"));
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({
    message: IMAGE_MODERATION_REFUNDED, status: 422,
  });
  expect(mocks.refund).toHaveBeenCalledExactlyOnceWith("owner", requestId);
  expect(mocks.store).not.toHaveBeenCalled();
});

it("refunds a provider failure", async () => {
  mocks.generate.mockRejectedValue(new Error("OpenAI image request failed: 500"));
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({ message: IMAGE_FAILED_REFUNDED, status: 502 });
  expect(mocks.refund).toHaveBeenCalledExactlyOnceWith("owner", requestId);
});

it("removes the stored Blob and refunds when the library write fails", async () => {
  mocks.save.mockRejectedValue(new Error("db"));
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({ message: IMAGE_STORAGE_REFUNDED });
  expect(mocks.cleanup).toHaveBeenCalledWith("token", { userId: "owner", projectId: "site", filename: "bild-" + requestId + ".webp" });
  expect(mocks.refund).toHaveBeenCalledExactlyOnceWith("owner", requestId);

  mocks.save.mockRejectedValue(new MediaUploadPolicyError("Sajten har nått gränsen på 200 bilder och logotyper.", 400));
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({ status: 400 });
});

it("keeps a delivered image and its charge when the failure came after delivery", async () => {
  const lostAck = new Error("connection closed after commit");
  mocks.save.mockRejectedValue(lostAck);
  mocks.refund.mockResolvedValue(false);
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toBe(lostAck);
  expect(mocks.cleanup).not.toHaveBeenCalled();
});

it("never generates twice for a repeated order", async () => {
  const image = { id: "77", url, filename: "f", mimeType: "image/webp" };
  mocks.reserve.mockResolvedValueOnce({ kind: "done", image, credits: 1 });
  await expect(orderImageGeneration("owner", order, 1, credentials)).resolves.toEqual({ image, credits: 1 });
  mocks.reserve.mockResolvedValueOnce({ kind: "in_progress" });
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({
    status: 423, message: IMAGE_IN_PROGRESS,
  });
  mocks.reserve.mockResolvedValueOnce({ kind: "refunded" });
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({ status: 409 });
  mocks.reserve.mockResolvedValueOnce({ kind: "other_site" });
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({
    status: 409, message: IMAGE_OTHER_SITE,
  });
  mocks.reserve.mockResolvedValueOnce({ kind: "removed" });
  await expect(orderImageGeneration("owner", order, 1, credentials)).rejects.toMatchObject({
    status: 409, message: IMAGE_REMOVED,
  });
  expect(mocks.generate).not.toHaveBeenCalled();
  expect(mocks.refund).not.toHaveBeenCalled();
});
