// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  requireMediaUploadProject: vi.fn(),
  getImageGenerationPrice: vi.fn(),
  getImageGenerationQuotes: vi.fn(),
  getImageGenerationCredentials: vi.fn(),
  orderImageGeneration: vi.fn(),
  rateLimitBuckets: [] as string[],
}));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db/services/media", () => ({ requireMediaUploadProject: mocks.requireMediaUploadProject }));
vi.mock("@/lib/db/services/transactions", () => ({ InsufficientCreditsError: class InsufficientCreditsError extends Error {} }));
vi.mock("@/lib/media/image-generation-cost", () => ({
  getImageGenerationPrice: mocks.getImageGenerationPrice,
  getImageGenerationQuotes: mocks.getImageGenerationQuotes,
}));
vi.mock("@/lib/media/image-generation-provider", () => ({
  getImageGenerationCredentials: mocks.getImageGenerationCredentials,
}));
vi.mock("@/lib/media/image-generation-service", () => ({ orderImageGeneration: mocks.orderImageGeneration }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, bucket: string, handler: () => Promise<Response>) => {
    mocks.rateLimitBuckets.push(bucket);
    return handler();
  },
}));

import { GET, POST } from "./route";
import { InsufficientCreditsError } from "@/lib/db/services/transactions";
import { ImageGenerationError } from "@/lib/media/image-generation-error";
import { MediaUploadPolicyError } from "@/lib/media/upload-policy-error";

const base = "http://localhost/api/media/image-generations";
const requestId = "17F20503-6C24-4C16-946B-35DBBCE2AF2F";
const order = { projectId: "site", prompt: " Verkstad ", format: "landscape", requestId, maxCredits: 1 };
const quotes = { landscape: 1, portrait: 1, square: 2 };
const result = { image: { id: "7", url: "https://x.public.blob.vercel-storage.com/a.webp", filename: "a.webp", mimeType: "image/webp" }, credits: 1 };

function create(data: object, contentType = "application/json") {
  return POST(new NextRequest(base, { method: "POST", headers: { "Content-Type": contentType }, body: JSON.stringify(data) }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rateLimitBuckets.length = 0;
  mocks.getCurrentUser.mockResolvedValue({ id: "owner" });
  mocks.getImageGenerationCredentials.mockReturnValue({ apiKey: "k", blobToken: "b" });
  mocks.getImageGenerationQuotes.mockResolvedValue(quotes);
  mocks.getImageGenerationPrice.mockResolvedValue({ credits: 1, providerCostOre: 48, billableOre: 96 });
  mocks.orderImageGeneration.mockResolvedValue(result);
});

describe("image generation API", () => {
  it("quotes every format for an owned site without caching", async () => {
    const response = await GET(new NextRequest(base + "?projectId=site"));
    await expect(response.json()).resolves.toEqual({ enabled: true, model: "gpt-image-2", quotes });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireMediaUploadProject).toHaveBeenCalledExactlyOnceWith("owner", "site");
  });

  it("reports a missing key or Blob token as disabled, server-side only", async () => {
    mocks.getImageGenerationCredentials.mockReturnValue(null);
    await expect((await GET(new NextRequest(base + "?projectId=site"))).json()).resolves.toMatchObject({ enabled: false });
    expect((await create(order)).status).toBe(503);
    expect(mocks.orderImageGeneration).not.toHaveBeenCalled();
  });

  it("rejects anonymous users and unowned sites", async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(null);
    expect((await create(order)).status).toBe(401);
    mocks.requireMediaUploadProject.mockRejectedValue(new MediaUploadPolicyError("Sajten hittades inte.", 404));
    expect((await GET(new NextRequest(base + "?projectId=other"))).status).toBe(404);
  });

  it.each([
    [{ ...order, format: "panorama" }],
    [{ ...order, prompt: "  " }],
    [{ ...order, prompt: "x".repeat(1001) }],
    [{ ...order, requestId: "not-a-uuid" }],
    [{ ...order, maxCredits: 0 }],
  ])("rejects an invalid order (%#)", async (body) => {
    expect((await create(body)).status).toBe(400);
    expect(mocks.orderImageGeneration).not.toHaveBeenCalled();
  });

  it("orders at the current price behind its own rate limit", async () => {
    const response = await create(order);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(result);
    expect(mocks.rateLimitBuckets).toEqual(["media:image-generation"]);
    expect(mocks.getImageGenerationPrice).toHaveBeenCalledWith("landscape");
    expect(mocks.orderImageGeneration).toHaveBeenCalledWith(
      "owner",
      { ...order, prompt: "Verkstad", requestId: requestId.toLowerCase() },
      1,
      { apiKey: "k", blobToken: "b" },
    );
    expect((await create(order, "text/plain")).status).toBe(400);
  });

  it("maps credits, refusals and unknown failures to clear answers", async () => {
    mocks.orderImageGeneration.mockRejectedValueOnce(new InsufficientCreditsError(1, 0));
    expect((await create(order)).status).toBe(402);

    mocks.orderImageGeneration.mockRejectedValueOnce(new ImageGenerationError("OpenAI:s innehållskontroll nekade bilden. Krediterna har återförts.", 422));
    const refused = await create(order);
    expect(refused.status).toBe(422);
    await expect(refused.json()).resolves.toEqual({ error: "OpenAI:s innehållskontroll nekade bilden. Krediterna har återförts." });

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.orderImageGeneration.mockRejectedValueOnce(new Error("sk-secret in provider body"));
    const failed = await create(order);
    expect(failed.status).toBe(503);
    expect(JSON.stringify(await failed.json())).not.toContain("secret");
    expect(error).toHaveBeenCalledExactlyOnceWith("[ImageGeneration] Request failed");
    error.mockRestore();
  });
});
