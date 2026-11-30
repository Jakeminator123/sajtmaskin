// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { scope, readLogs, readChoice } = vi.hoisted(() => ({
  scope: vi.fn(),
  readLogs: vi.fn(),
  readChoice: vi.fn(),
}));
const findPrevious = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/version-hero-orders", () => ({ findPreviousHeroSource: findPrevious, getVersionHeroChoice: readChoice }));
vi.mock("@/lib/tenant", () => ({ getEngineVersionForChatByIdForRequest: scope }));
vi.mock("@/lib/db/services/version-errors", () => ({
  getEngineVersionErrorLogs: readLogs,
  createEngineVersionErrorLogs: vi.fn(),
  SERVER_REPAIR_BUDGET_LOG_CATEGORY: "server-repair:budget",
}));
vi.mock("@/lib/db/services/product-postcheck-runs", () => ({
  lookupProductPostcheckRun: vi.fn(),
  normalizeProductPostcheckMutationRevision: vi.fn(),
}));
vi.mock("@/lib/gen/preview/session-store", () => ({ getActivePreviewSessionAsync: vi.fn() }));

import { GET } from "./route";

const requested = {
  kind: "video",
  placement: "before-title",
  url: "https://example.test/film.mp4?token=private",
};
const order = { kind: "video", placement: "before-title" };

function read(withHero = true) {
  return GET(new Request("https://builder.test/error-log" + (withHero ? "?includeHero=1" : "")), {
    params: Promise.resolve({ chatId: "chat", versionId: "version" }),
  });
}

function result(revision: string, status = "verified", category = "product_postcheck.summary") {
  return {
    category,
    level: "info",
    message: "QA",
    meta: {
      attestedFilesRevision: revision,
      heroMediaCheck: {
        requested: { ...order, url: "https://example.test/film.mp4" },
        observed: { viewportWidth: 1280, hero: "marked", media: [{ kind: "video", controls: true, playbackAdvanced: true, visibleWidth: 320, visibleHeight: 180 }] },
        source: "responsive-browser",
        viewports: {
          desktop: { status },
          mobile: { status: "verified", observed: { viewportWidth: 375, hero: "semantic", media: [{ kind: "video", controls: true, playbackAdvanced: true, visibleWidth: 320, visibleHeight: 180 }] } },
        },
        status,
      },
    },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  scope.mockResolvedValue({ version: { id: "version", files_revision: "current", lifecycle_stage: "design" } });
  readLogs.mockResolvedValue([result("current")]);
  readChoice.mockResolvedValue(requested);
});

describe("scoped hero receipt", () => {
  it("shows the current checked order and omits the customer's signed URL", async () => {
    const data = await (await read()).json();
    expect(readChoice).toHaveBeenCalledWith("version", "current");
    expect(data.summary.heroCorrectionRevision).toBe("current");
    expect(data.summary.heroReceipt).toEqual({
      requested: order, status: "verified", viewports: { desktop: "verified", mobile: "verified" },
      detail: "Webbläsaren spelade upp den valda videon före rubriken med inbyggda kontroller.",
    });
    expect(JSON.stringify(data)).not.toContain("token=private");
  });

  it.each([
    ["current", "mismatch", "product_postcheck.summary", "mismatch"],
    ["old", "verified", "product_postcheck.summary", "unverified"],
    ["current", "verified", "product_postcheck.skipped", "unverified"],
  ])(
    "honors the stored revision and category (%s %s %s)",
    async (revision, raw, category, expected) => {
      readLogs.mockResolvedValue([result(revision, raw, category)]);
      const data = await (await read()).json();
      expect(data.summary.heroReceipt).toMatchObject({ requested: order, status: expected });
      if (expected === "mismatch") expect(data.summary.heroReceipt.viewports).toEqual({ desktop: "mismatch", mobile: "verified" });
    },
  );

  it("offers a named older choice without inventing an order or QA verdict on this version", async () => {
    scope.mockResolvedValue({ chat: { id: "owned" }, version: { id: "v2", version_number: 2, files_revision: "r2", lifecycle_stage: "design" } });
    readChoice.mockResolvedValue(undefined);
    const source = { versionId: "v1", filesRevision: "r1", versionNumber: 1 };
    findPrevious.mockResolvedValue(source);
    const { summary } = await (await read()).json();
    expect(findPrevious).toHaveBeenCalledWith("owned", { versionId: "v2", filesRevision: "r2" });
    expect(summary).toMatchObject({ heroCorrectionSource: source, heroCorrectionRevision: "r2", heroReceipt: { requested: null, status: "unverified" } });
  });
  it("never suggests an older choice on a failed own-order read and recovers on the next GET", async () => {
    scope.mockResolvedValue({ chat: { id: "owned" }, version: { id: "v2", version_number: 2, files_revision: "r2", lifecycle_stage: "design" } });
    readChoice.mockRejectedValueOnce(new Error("transient")).mockResolvedValueOnce(requested);
    findPrevious.mockResolvedValue({ versionId: "v1", filesRevision: "r1", versionNumber: 1 });
    const failed = await read();
    expect(failed.status).toBe(503);
    expect(failed.headers.get("Retry-After")).toBeTruthy();
    expect(await failed.json()).toMatchObject({ retryable: true });
    expect(findPrevious).not.toHaveBeenCalled();
    const recovered = await read();
    expect(recovered.status).toBe(200);
    const { summary } = await recovered.json();
    expect(summary.heroReceipt.requested).toEqual(order);
    expect(summary.heroCorrectionSource).toBeUndefined();
    expect(findPrevious).not.toHaveBeenCalled();
  });
  it("distinguishes unavailable history from an absent previous order", async () => {
    scope.mockResolvedValue({ chat: { id: "owned" }, version: { id: "v2", version_number: 2, files_revision: "r2", lifecycle_stage: "design" } });
    readChoice.mockResolvedValue(undefined);
    findPrevious.mockRejectedValueOnce(new Error("history offline")).mockResolvedValueOnce(undefined);
    expect((await read()).status).toBe(503);
    const result = await (await read()).json();
    expect(result.summary.heroReceipt).toEqual({ requested: null, status: "unverified" });
    expect(result.summary.heroCorrectionSource).toBeUndefined();
  });
  it("cannot mark a different or missing order as verified", async () => {
    readChoice
      .mockResolvedValueOnce({ ...requested, url: "https://example.test/other.mp4" })
      .mockResolvedValueOnce({ kind: "none" })
      .mockResolvedValueOnce(undefined);
    expect((await (await read()).json()).summary.heroReceipt).toEqual({
      requested: order,
      status: "unverified",
    });
    expect((await (await read()).json()).summary.heroReceipt).toEqual({
      requested: { kind: "none" },
      status: "unverified",
    });
    expect((await (await read()).json()).summary.heroReceipt).toEqual({
      requested: null,
      status: "unverified",
    });
  });

  it("explains a missing playback control only on the matching revision", async () => {
    const failed = result("current", "mismatch");
    const check = { ...failed.meta.heroMediaCheck, reason: "controls_missing", viewports: {
      ...failed.meta.heroMediaCheck.viewports, desktop: { status: "mismatch", reason: "controls_missing" },
    } };
    readLogs.mockResolvedValue([{ ...failed, meta: { ...failed.meta, heroMediaCheck: check } }]);
    expect((await (await read()).json()).summary.heroReceipt.detail).toContain("Dator – Videon saknar inbyggda uppspelningskontroller");
    readLogs.mockResolvedValue([{ ...failed, meta: { attestedFilesRevision: "older", heroMediaCheck: check } }]);
    expect((await (await read()).json()).summary.heroReceipt.detail).toBeUndefined();
  });

  it("preserves the existing lightweight read and refuses a foreign chat/version before any lookup", async () => {
    expect((await (await read(false)).json()).summary).not.toHaveProperty("heroReceipt");
    expect(readChoice).not.toHaveBeenCalled();
    readLogs.mockClear();
    scope.mockResolvedValue(null);
    expect((await read()).status).toBe(404);
    expect(readLogs).not.toHaveBeenCalled();
    expect(readChoice).not.toHaveBeenCalled();
  });
});
