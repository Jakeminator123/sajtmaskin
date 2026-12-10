// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  hasVideoGenerationStorage: vi.fn(),
  getCurrentUser: vi.fn(),
  requireMediaUploadProject: vi.fn(),
  getVideoGenerationPrice: vi.fn(),
  getVideoGenerationQuotes: vi.fn(),
  getVideoGenerationCredentials: vi.fn(),
  getVideoGenerationJob: vi.fn(),
  listVideoGenerationJobs: vi.fn(),
  listDueVideoGenerationIds: vi.fn(),
  orderVideoGeneration: vi.fn(),
  startVideoGenerationWorker: vi.fn(),
  advanceVideoGeneration: vi.fn(),
}));
vi.mock("next/server", async (original) => ({
  ...await original<typeof import("next/server")>(),
  after: mocks.after,
}));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/db/services/media", () => ({
  hasVideoGenerationStorage: mocks.hasVideoGenerationStorage,
  requireMediaUploadProject: mocks.requireMediaUploadProject,
}));
vi.mock("@/lib/db/services/transactions", () => ({ InsufficientCreditsError: class extends Error {} }));
vi.mock("@/lib/media/video-generation-cost", () => ({
  getVideoGenerationPrice: mocks.getVideoGenerationPrice,
  getVideoGenerationQuotes: mocks.getVideoGenerationQuotes,
}));
vi.mock("@/lib/media/video-generation-provider", () => ({
  getVideoGenerationCredentials: mocks.getVideoGenerationCredentials,
}));
vi.mock("@/lib/media/video-generation-store", () => ({
  getVideoGenerationJob: mocks.getVideoGenerationJob,
  listVideoGenerationJobs: mocks.listVideoGenerationJobs,
  listDueVideoGenerationIds: mocks.listDueVideoGenerationIds,
  orderVideoGeneration: mocks.orderVideoGeneration,
}));
vi.mock("@/lib/media/video-generation-runner", () => ({
  startVideoGenerationWorker: mocks.startVideoGenerationWorker,
  advanceVideoGeneration: mocks.advanceVideoGeneration,
}));
vi.mock("@/lib/media/image-generation-store", () => ({
  refundStaleImageGenerations: async () => ({ checked: 0, refunded: 0, errors: 0 }),
}));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

import { GET, POST } from "./route";
import { GET as reconcile } from "./reconcile/route";
import { GET as readJob } from "./[id]/route";
import { MediaUploadPolicyError } from "@/lib/media/upload-policy-error";
import { getVideoGenerationCredentials as readCredentials } from "@/lib/media/video-generation-config";

const id = "ed18f13e-422c-4e4d-9c56-76fe6f8a2550";
const requestId = "17f20503-6c24-4c16-946b-35dbbce2af2f";
const base = "http://localhost/api/media/video-generations";
const job = { id, projectId: "site", status: "pending", credits: 2 };
const quote = { credits: 2, creditsWithSourceImage: 2, durationSeconds: 5, model: "gen4_turbo", requiresSourceImage: true };
const quotes = [
  quote,
  { credits: 4, creditsWithSourceImage: 4, durationSeconds: 4, model: "veo3.1_fast", requiresSourceImage: false },
  { credits: 6, creditsWithSourceImage: 6, durationSeconds: 5, model: "gen4.5", requiresSourceImage: false },
  { credits: 1, creditsWithSourceImage: 2, durationSeconds: 5, model: "grok_imagine_1_5_lite", requiresSourceImage: false },
];
const order = { projectId: "site", sourceMediaId: "1", prompt: "Camera moves", maxCredits: 2, requestId };

function create(data: object, contentType = "application/json") {
  return POST(new NextRequest(base, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: JSON.stringify(data),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCurrentUser.mockResolvedValue({ id: "owner" });
  mocks.getVideoGenerationPrice.mockResolvedValue({ quote, credits: 2, providerCostOre: 250, billableOre: 500 });
  mocks.getVideoGenerationQuotes.mockResolvedValue(quotes);
  mocks.getVideoGenerationCredentials.mockReturnValue({ apiKey: "test", blobToken: "test" });
  mocks.getVideoGenerationJob.mockResolvedValue(job);
  mocks.listVideoGenerationJobs.mockResolvedValue([job]);
  mocks.orderVideoGeneration.mockResolvedValue(id);
});

describe("video generation API", () => {
  it.each([
    [" ", "test-storage", { runway: true, blob: false }],
    ["test-provider", "", { runway: false, blob: true }],
    ["", "", { runway: true, blob: true }],
    ["test-provider", "test-storage", null],
  ] as const)("reports missing configuration to the server only (%#)", async (runway, blob, missing) => {
    vi.stubEnv("RUNWAY_API_KEY", runway);
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", blob);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      mocks.getVideoGenerationCredentials.mockImplementation(readCredentials);
      mocks.listVideoGenerationJobs.mockResolvedValue([]);
      const response = await GET(new NextRequest(base + "?projectId=site"));
      await expect(response.json()).resolves.toEqual({ enabled: missing === null, quotes, jobs: [] });
      if (missing) {
        expect(warn).toHaveBeenCalledExactlyOnceWith("[VideoGeneration] disabled", { missing });
      } else {
        expect(warn).not.toHaveBeenCalled();
      }
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("lists an owned site's jobs and stable quote even while generation is disabled", async () => {
    mocks.getVideoGenerationCredentials.mockReturnValue(null);
    mocks.hasVideoGenerationStorage.mockResolvedValue(true);
    const response = await GET(new NextRequest(base + "?projectId=site"));
    await expect(response.json()).resolves.toEqual({ enabled: false, quotes, jobs: [job] });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.requireMediaUploadProject).toHaveBeenCalledExactlyOnceWith("owner", "site");
    expect(mocks.listVideoGenerationJobs).toHaveBeenCalledExactlyOnceWith("owner", "site");
  });

  it("rejects anonymous POST and never reads or charges an unowned site's jobs", async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(null);
    expect((await create(order)).status).toBe(401);
    mocks.requireMediaUploadProject.mockRejectedValue(new MediaUploadPolicyError("Sajten hittades inte.", 404));
    expect((await GET(new NextRequest(base + "?projectId=other"))).status).toBe(404);
    expect((await readJob(new NextRequest(base + "/" + id + "?projectId=other"), {
      params: Promise.resolve({ id }),
    })).status).toBe(404);
    expect(mocks.listVideoGenerationJobs).not.toHaveBeenCalled();
    expect(mocks.getVideoGenerationJob).not.toHaveBeenCalled();
    expect(mocks.orderVideoGeneration).not.toHaveBeenCalled();
  });

  it("validates the stable request UUID and JSON before ordering", async () => {
    expect((await create({ ...order, requestId: "incorrect" })).status).toBe(400);
    expect((await create(order, "text/plain")).status).toBe(400);
    expect(mocks.orderVideoGeneration).not.toHaveBeenCalled();
  });

  it("refuses an invalid start image, an unknown model and an image-only model without a start image", async () => {
    const { sourceMediaId: _omitted, ...textOnly } = order;
    for (const body of [
      { ...order, sourceMediaId: "" },
      { ...order, sourceMediaId: null },
      { ...order, model: "gen3a_turbo" },
      // The dearer full Grok Imagine 1.5 is deliberately not an option.
      { ...order, model: "grok_imagine_1_5" },
      { ...textOnly, model: "grok_imagine_1_5" },
      { ...textOnly, model: "gen4_turbo" },
    ]) {
      expect((await create(body)).status).toBe(400);
    }
    expect(mocks.getVideoGenerationPrice).not.toHaveBeenCalled();
    expect(mocks.orderVideoGeneration).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("orders text to video without a start image at the chosen model's price", async () => {
    const { sourceMediaId: _omitted, ...textOnly } = order;
    const textPrice = { quote: quotes[1], credits: 4, providerCostOre: 400, billableOre: 800 };
    mocks.getVideoGenerationPrice.mockResolvedValue(textPrice);
    const response = await create({ ...textOnly, maxCredits: 4 });
    expect(response.status).toBe(202);
    expect(mocks.getVideoGenerationPrice).toHaveBeenCalledExactlyOnceWith("veo3.1_fast", false);
    expect(mocks.orderVideoGeneration).toHaveBeenCalledExactlyOnceWith(
      "owner", { ...textOnly, maxCredits: 4, model: "veo3.1_fast" }, textPrice, true,
    );

    mocks.orderVideoGeneration.mockClear();
    expect((await create({ ...textOnly, maxCredits: 4, model: "gen4.5" })).status).toBe(202);
    expect(mocks.getVideoGenerationPrice).toHaveBeenLastCalledWith("gen4.5", false);
    expect(mocks.orderVideoGeneration).toHaveBeenCalledExactlyOnceWith(
      "owner", { ...textOnly, maxCredits: 4, model: "gen4.5" }, textPrice, true,
    );
  });

  it("orders Grok Imagine 1.5 Lite with or without a start image at that input's price", async () => {
    const { sourceMediaId: _omitted, ...textOnly } = order;
    const textPrice = { quote: quotes[3], credits: 1, providerCostOre: 158, billableOre: 316 };
    mocks.getVideoGenerationPrice.mockResolvedValue(textPrice);
    const lite = "grok_imagine_1_5_lite";
    expect((await create({ ...textOnly, maxCredits: 1, model: lite })).status).toBe(202);
    expect(mocks.getVideoGenerationPrice).toHaveBeenLastCalledWith(lite, false);
    expect(mocks.orderVideoGeneration).toHaveBeenLastCalledWith(
      "owner", { ...textOnly, maxCredits: 1, model: lite }, textPrice, true,
    );

    const imagePrice = { quote: quotes[3], credits: 2, providerCostOre: 168, billableOre: 336 };
    mocks.getVideoGenerationPrice.mockResolvedValue(imagePrice);
    expect((await create({ ...order, model: lite })).status).toBe(202);
    expect(mocks.getVideoGenerationPrice).toHaveBeenLastCalledWith(lite, true);
    expect(mocks.orderVideoGeneration).toHaveBeenLastCalledWith(
      "owner", { ...order, model: lite }, imagePrice, true,
    );
  });

  it("authorizes one stored order and starts a background worker after responding", async () => {
    const response = await create({ ...order, sourceMediaId: 1, prompt: " " + order.prompt + " " });
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ job });
    expect(mocks.orderVideoGeneration).toHaveBeenCalledExactlyOnceWith(
      "owner", { ...order, model: "gen4_turbo" }, expect.objectContaining({ credits: 2 }), true,
    );
    expect(mocks.getVideoGenerationPrice).toHaveBeenCalledExactlyOnceWith("gen4_turbo", true);
    expect(mocks.getVideoGenerationJob).toHaveBeenCalledExactlyOnceWith("owner", "site", id);
    expect(mocks.startVideoGenerationWorker).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.startVideoGenerationWorker).toHaveBeenCalledExactlyOnceWith(id);
  });

  it("accepts exact int8 decimal IDs and rejects rounded or noncanonical inputs", async () => {
    const largest = "9223372036854775807";
    expect((await create({ ...order, sourceMediaId: largest })).status).toBe(202);
    expect(mocks.orderVideoGeneration).toHaveBeenCalledExactlyOnceWith(
      "owner", { ...order, sourceMediaId: largest, model: "gen4_turbo" }, expect.objectContaining({ credits: 2 }), true,
    );

    for (const invalid of [
      Number.MAX_SAFE_INTEGER + 1, 0, -1, 1.5, "01", "1e3", "2\n", "9223372036854775808",
    ]) {
      expect((await create({ ...order, sourceMediaId: invalid })).status).toBe(400);
    }
    expect(mocks.orderVideoGeneration).toHaveBeenCalledTimes(1);
  });

  it("returns a disabled quote and blocks new orders before touching an absent job table", async () => {
    mocks.getVideoGenerationCredentials.mockReturnValue(null);
    mocks.hasVideoGenerationStorage.mockResolvedValue(false);

    const response = await GET(new NextRequest(base + "?projectId=site"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ enabled: false, quotes, jobs: [] });
    expect(mocks.listVideoGenerationJobs).not.toHaveBeenCalled();

    expect((await create(order)).status).toBe(503);
    expect(mocks.orderVideoGeneration).not.toHaveBeenCalled();
  });

  it("requires the cron bearer secret and advances only due persisted jobs", async () => {
    vi.stubEnv("CRON_SECRET", "local-reconcile-secret");
    try {
      expect((await reconcile(new Request(base + "/reconcile"))).status).toBe(401);
      expect(mocks.listDueVideoGenerationIds).not.toHaveBeenCalled();
      mocks.listDueVideoGenerationIds.mockResolvedValue([id]);
      const response = await reconcile(new Request(base + "/reconcile", {
        headers: { Authorization: "Bearer local-reconcile-secret" },
      }));
      await expect(response.json()).resolves.toEqual({
        checked: 1, errors: 0, images: { checked: 0, refunded: 0, errors: 0 },
      });
      expect(mocks.advanceVideoGeneration).toHaveBeenCalledExactlyOnceWith(id);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("allows a refreshed job read to schedule the next persisted step", async () => {
    const response = await readJob(new NextRequest(base + "/" + id + "?projectId=site"), {
      params: Promise.resolve({ id }),
    });
    await expect(response.json()).resolves.toEqual({ job });
    await mocks.after.mock.calls[0][0]();
    expect(mocks.advanceVideoGeneration).toHaveBeenCalledExactlyOnceWith(id);
    expect(mocks.startVideoGenerationWorker).not.toHaveBeenCalled();
  });
});
