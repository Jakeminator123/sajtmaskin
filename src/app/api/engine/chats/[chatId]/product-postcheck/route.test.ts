import { beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/config";
import type { CustomerRenderReceipt } from "@/lib/gen/verify/customer-render-evidence";
import type { HeroMediaCheck } from "@/lib/gen/verify/hero-media-check";
import { buildProductPostcheckLogItems } from "@/lib/gen/verify/product-postcheck-verdict";
import { POST } from "./route";

const getVersion = vi.hoisted(() => vi.fn());
const getRequestUserId = vi.hoisted(() => vi.fn(async () => "user_1"));
const runProductPostcheck = vi.hoisted(() => vi.fn());
const getVersionHeroChoice = vi.hoisted(() => vi.fn());
const emitBusEvent = vi.hoisted(() => vi.fn());
const beginLiveReviewSession = vi.hoisted(() => vi.fn());
const finishLiveReviewSession = vi.hoisted(() => vi.fn());
const setLlmUsageContext = vi.hoisted(() => vi.fn());
const getActivePreviewSessionAsync = vi.hoisted(() => vi.fn());
const abandonLiveReviewRun = vi.hoisted(() => vi.fn());
const deleteLiveReviewScreenshotUrls = vi.hoisted(() => vi.fn());
const getPreviewHostBaseUrl = vi.hoisted(() => vi.fn((): string | null => null));
const waitForProductPostcheckPreviewRunning = vi.hoisted(() => vi.fn());
const readProductPostcheckPreviewProbe = vi.hoisted(() => vi.fn());
const claimProductPostcheckRun = vi.hoisted(() => vi.fn());
const commitProductPostcheckResult = vi.hoisted(() => vi.fn());
const getLatestEngineVersionErrorLogForCategory = vi.hoisted(() => vi.fn());
const storeProductPostcheckPolicySkip = vi.hoisted(() => vi.fn());
const lookupProductPostcheckRun = vi.hoisted(() => vi.fn());
const acquireVersionLease = vi.hoisted(() => vi.fn());
const renewVersionLease = vi.hoisted(() => vi.fn());
const releaseVersionLease = vi.hoisted(() => vi.fn());
const leaseTableExists = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/chat-repository-pg", () => ({
  acquireVersionLease, renewVersionLease, releaseVersionLease, leaseTableExists,
  getVersionById: async () => { const value = await getVersion(); return value ? { chat_id: "chat_1", ...value.version } : null; },
  getChat: async () => ({ id: "chat_1", messages: [], ...(await getVersion())?.chat }),
}));
vi.mock("@/lib/db/services/version-errors", () => ({
  commitProductPostcheckResult, getLatestEngineVersionErrorLogForCategory, storeProductPostcheckPolicySkip,
}));
const readProductPostcheckVerdictForVersion = vi.hoisted(() => vi.fn());

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) =>
    handler(),
}));

vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest: async (...args: unknown[]) => {
    const value = await getVersion(...args);
    return value ? { ...value, chat: { id: "chat_1", messages: [], ...value.chat }, version: { chat_id: "chat_1", ...value.version } } : null;
  },
  getRequestUserId,
}));

vi.mock("@/lib/observability/llm-usage", () => ({
  runWithLlmUsageContext: (_ctx: unknown, fn: () => unknown) => fn(),
  setLlmUsageContext,
  safeUsageOwnerId: async (lookup: () => Promise<string | null>) => lookup(),
}));

vi.mock("@/lib/db/services/generation-telemetry", () => ({ getVersionHeroChoice }));

vi.mock("@/lib/gen/verify/product-postcheck", () => ({
  runProductPostcheck,
}));

vi.mock("@/lib/gen/verify/live-review", () => ({
  pickUserRequest: () => "",
  summarizeBrief: () => "",
  LIVE_REVIEW_TOTAL_TIMEOUT_MS: 90_000,
}));

vi.mock("@/lib/openclaw/live-review-access", () => ({
  isLiveReviewEnabled: () => false,
}));

vi.mock("@/lib/gen/verify/live-review-session", () => ({
  beginLiveReviewSession,
  finishLiveReviewSession,
}));

vi.mock("@/lib/logging/event-bus", () => ({
  emit: emitBusEvent,
}));

vi.mock("@/lib/gen/preview/session-store", () => ({
  getActivePreviewSessionAsync,
}));

vi.mock("@/lib/gen/preview/tier2-config", () => ({
  getPreviewHostBaseUrl,
}));

vi.mock("@/lib/gen/verify/product-postcheck-preview-wait", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/verify/product-postcheck-preview-wait")>();
  return {
    ...actual,
    waitForProductPostcheckPreviewRunning,
    readProductPostcheckPreviewProbe,
  };
});

vi.mock("@/lib/db/services/live-review-runs", () => ({
  abandonLiveReviewRun,
  deleteLiveReviewScreenshotUrls,
  isLiveReviewHeldContext: (value: unknown) => Boolean(value && typeof value === "object" &&
    ["chatId", "versionId", "filesRevision", "holderRunId"].every(key => typeof (value as Record<string, unknown>)[key] === "string")),
}));

vi.mock("@/lib/integrations/tier3-readiness-gate", () => ({
  readProductPostcheckVerdictForVersion,
}));

// Do not `importOriginal` this module: it loads `@/lib/db/client` at import
// time, and `test:ci` has no POSTGRES_URL (DB steps are a later job).
vi.mock("@/lib/db/services/product-postcheck-runs", () => ({
  claimProductPostcheckRun,
  lookupProductPostcheckRun,
  mapProductPostcheckResultToStatus: (result: {
    skipped: boolean;
    skippedReason: string | null;
    productBlocked: boolean;
  }) => {
    if (result.skippedReason === "preview_superseded") return "superseded";
    if (result.productBlocked) return "blocked";
    if (result.skipped) return "failed";
    return "passed";
  },
  normalizeProductPostcheckMutationRevision: (value: number | null | undefined) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0,
  productPostcheckResultFromSettledClaim: (params: {
    status: "passed" | "blocked" | "failed";
    runId: string;
    previewUrl: string;
    durationMs?: number | null;
    attestation?: {
      previewSessionId: string;
      lifecycleToken: string | null;
      filesRevision: string;
    } | null;
  }) => {
    const pointer = {
      verificationRunId: params.runId,
      activeRunId: params.runId,
      claimStatus: params.status,
    };
    if (params.status === "failed") {
      return {
        ok: true,
        skipped: true,
        skippedReason: "claim_settled",
        warnings: [],
        warningCount: 0,
        productBlocked: false,
        routesChecked: 0,
        durationMs: params.durationMs ?? 0,
        checkedUrl: params.previewUrl,
        screenshots: null,
        domSummary: null,
        attestation: null,
        ...pointer,
      };
    }
    return {
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: params.status === "blocked",
      routesChecked: 0,
      durationMs: params.durationMs ?? 0,
      checkedUrl: params.previewUrl,
      screenshots: null,
      domSummary: null,
      attestation: params.attestation ?? null,
      ...pointer,
    };
  },
}));

function req(body: unknown): Request {
  return new Request("http://localhost/api/engine/chats/chat_1/product-postcheck", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function setF2ProductPostcheck(value: boolean): void {
  (FEATURES as unknown as { f2ProductPostcheck: boolean }).f2ProductPostcheck = value;
}

describe("POST product-postcheck", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getVersionHeroChoice.mockResolvedValue(null);
    setF2ProductPostcheck(false);
    readProductPostcheckVerdictForVersion.mockResolvedValue({
      verdict: "pending",
      retryable: true,
    });
    beginLiveReviewSession.mockResolvedValue({
      captureEnabled: false,
      allowed: false,
      claim: null,
      earlyResult: { status: "skipped", reason: "flag_off" },
      chatId: "chat_1",
      versionId: "v1",
      filesRevision: null,
      userId: "user_1",
    });
    finishLiveReviewSession.mockImplementation(
      async (session: { earlyResult?: { status: string; reason: string } | null }) =>
        session.earlyResult ?? { status: "skipped", reason: "flag_off" },
    );
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      versionId: "v1",
      filesRevision: "rev_n",
      mutationRevision: 1,
      createdAt: 1,
      lastUsedAt: 1,
    });
    abandonLiveReviewRun.mockResolvedValue(undefined);
    deleteLiveReviewScreenshotUrls.mockResolvedValue(undefined);
    getPreviewHostBaseUrl.mockReturnValue(null);
    waitForProductPostcheckPreviewRunning.mockResolvedValue({
      ok: true,
      probe: {
        running: true,
        versionId: "v1",
        filesRevision: "rev_n",
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        mutationRevision: 1,
        previewUrl: "[REDACTED]/chat_1",
        readinessState: "ready",
        httpReady: true,
      },
    });
    readProductPostcheckPreviewProbe.mockResolvedValue({
      running: false,
      versionId: "v1",
      filesRevision: "rev_n",
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      mutationRevision: 1,
      previewUrl: "[REDACTED]/chat_1",
      readinessState: null,
      httpReady: null,
    });
    claimProductPostcheckRun.mockResolvedValue({
      kind: "acquired",
      runId: "run_test",
      claimGeneration: 1,
      owner: "user_1",
    });
    commitProductPostcheckResult.mockResolvedValue({ status: "stored", logs: [] });
    getLatestEngineVersionErrorLogForCategory.mockResolvedValue(null);
    storeProductPostcheckPolicySkip.mockResolvedValue({ status: "stored", logs: [{ id: "server_policy" }] });
    lookupProductPostcheckRun.mockResolvedValue({ kind: "unclaimed" });
    acquireVersionLease.mockResolvedValue({ runId: "holder_test" });
    renewVersionLease.mockResolvedValue(true);
    releaseVersionLease.mockResolvedValue(undefined);
    leaseTableExists.mockResolvedValue("exists");
    getVersion.mockResolvedValue({ chat: { id: "chat_1", messages: [] },
      version: { id: "v1", chat_id: "chat_1", files_revision: "rev_n", files_json: "[]" } });
  });

  it.each([
    ["chatId", "x".repeat(201), { versionId: "v1" }],
    ["versionId", "chat_1", { versionId: "x".repeat(201) }],
    ["previewUrl", "chat_1", { versionId: "v1", previewUrl: `https://example.com/${"x".repeat(4_097)}` }],
  ])("rejects an oversized %s before usage or version lookup", async (_field, chatId, body) => {
    const response = await POST(req(body), { params: Promise.resolve({ chatId }) });

    expect(response.status).toBe(400);
    expect(getRequestUserId).not.toHaveBeenCalled();
    expect(getVersion).not.toHaveBeenCalled();
  });

  it("feature flag off => auth + canonical server receipt, no Playwright/critic/claim", async () => {
    const res = await POST(req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(body.skippedReason).toBe("feature_disabled");
    expect(getVersion).toHaveBeenCalled();
    expect(storeProductPostcheckPolicySkip).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "v1", expectedFilesRevision: "rev_n" });
    expect(body.storageReceipt).toEqual({ status: "stored", versionId: "v1", filesRevision: "rev_n" });
    expect(beginLiveReviewSession).not.toHaveBeenCalled();
    expect(claimProductPostcheckRun).not.toHaveBeenCalled();
    expect(runProductPostcheck).not.toHaveBeenCalled();
  });

  it("feature flag off + null previewUrl => ingen degraded-emit (default-OFF prod tyst)", async () => {
    // The client calls this route unconditionally. `feature_disabled` returns
    // after auth and the canonical version receipt. Default-OFF must still
    // emit nothing — otherwise every version would show "degraded" (false-RED).
    const res = await POST(req({ versionId: "v1", previewUrl: null }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.skippedReason).toBe("feature_disabled");
    expect(getVersion).toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("saknad files_revision ⇒ skip preview_not_running, inte preview_superseded", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: null } });
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(body.skippedReason).toBe("preview_not_running");
    expect(waitForProductPostcheckPreviewRunning).not.toHaveBeenCalled();
    expect(runProductPostcheck).not.toHaveBeenCalled();
  });

  it("feature flag on + missing previewUrl => skipped + version.degraded (false-green guard)", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      previewUrl: "",
      versionId: "v1",
      filesRevision: "rev_n",
      createdAt: 1,
      lastUsedAt: 1,
    });
    const res = await POST(req({ versionId: "v1", previewUrl: null }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(body.skippedReason).toBe("missing_preview_url");
    expect(body.attestation).toEqual({
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      filesRevision: "rev_n",
    });
    // Scope now runs before the skip so a skipped DOM check is surfaced on the
    // version-status projection (cannot read as solid green).
    expect(getVersion).toHaveBeenCalled();
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.degraded",
        versionId: "v1",
        chatId: "chat_1",
        kind: "product_postcheck_skipped",
        meta: expect.objectContaining({
          skippedReason: "missing_preview_url",
          attestedPreviewSessionId: "ps_n",
          attestedLifecycleToken: "life_n",
          attestedFilesRevision: "rev_n",
        }),
      }),
    );
  });

  it("feature flag on + klienten skickar null men sessionen har URL => kör mot sessionens URL", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 8,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
    });
    const res = await POST(req({ versionId: "v1", previewUrl: null }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.skipped).toBe(false);
    expect(runProductPostcheck).toHaveBeenCalledWith(
      expect.objectContaining({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      }),
    );
    expect(body.checkedUrl).toBe("https://vm-fly-jakem.fly.dev/chat_1");
  });

  it("feature flag on + missing previewUrl + okänd version => 404, ingen emit", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue(null);
    const res = await POST(req({ versionId: "ghost", previewUrl: null }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(res.status).toBe(404);
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("feature flag on + preview URL men postcheck-skip => version.degraded (regression)", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: true,
      skippedReason: "playwright_unavailable",
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 5,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
    });
    const res = await POST(req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.degraded",
        kind: "product_postcheck_skipped",
        meta: expect.objectContaining({
          skippedReason: "playwright_unavailable",
          attestedPreviewSessionId: "ps_n",
          attestedLifecycleToken: "life_n",
          attestedFilesRevision: "rev_n",
        }),
      }),
    );
  });

  it("feature flag on + preview URL => kör server-helper efter version-scope-check", async () => {
    const heroChoice = { kind: "video", placement: "after-title", url: "https://media.example.com/hero.mp4" } as const;
    const heroMediaCheck: HeroMediaCheck = {
      status: "verified", source: "responsive-browser", reason: "matched", requested: heroChoice,
      observed: { hero: "marked", otherMedia: false, media: [{
        kind: "video", url: heroChoice.url, documentOrder: "after-title", visualOrder: "after-title",
        width: 1280, height: 720, duration: 10, ready: true, failed: false,
      }] },
    };
    const customerRender: CustomerRenderReceipt = {
      status: "passed", beforeRevision: null, routesWithOpeningHours: [{ route: "/", viewport: "desktop" }],
      checks: ["desktop", "mobile"].map((viewport) => ({
        kind: "opening_hours", route: "/", viewport: viewport as "desktop" | "mobile", status: "present",
      })),
    };
    getVersionHeroChoice.mockResolvedValue(heroChoice);
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({
      version: { id: "v1", version_number: 1, message_id: "u1", files_revision: "rev_n",
        files_json: JSON.stringify([{ path: "app/page.tsx", content: "export default function Page() {}" }]) },
      chat: { messages: [{
        id: "u1", role: "user", content: "Ändra öppettiderna för måndag från 09–17 till 10–18 på /.",
      }] },
    });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [{ code: "broken_anchor", message: "Anchor target saknas" }],
      warningCount: 1,
      productBlocked: false,
      durationMs: 10,
      heroMediaCheck,
      customerRender,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skipped).toBe(false);
    expect(body.warningCount).toBe(1);
    expect(getVersion).toHaveBeenCalled();
    expect(getVersionHeroChoice).toHaveBeenCalledWith("v1", "rev_n");
    expect(runProductPostcheck).toHaveBeenCalledWith({
      heroChoice,
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      verificationRunId: "run_test",
      // Budgeten räknas av från routens väggklocka, så en exakt siffra här är
      // en tidsbomb: assertionen höll bara så länge hela routen hann köra på
      // under en millisekund. Lås intervallet i stället för millisekunden.
      timeoutMs: expect.any(Number),
      captureEnabled: false,
      captureUserId: "user_1",
      filesRevision: "rev_n",
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      versionNumber: 1,
      liveReviewAllowed: false,
      customerRenderPlan: expect.objectContaining({
        checks: [{ kind: "opening_hours", value: "10:00:18:00", replaces: ["09:00:17:00"], weekdays: [0], routes: ["/"] }],
        knownRoutes: ["/"],
        unsupported: false,
      }),
      customerRenderBefore: undefined,
    });
    expect(claimProductPostcheckRun).toHaveBeenCalledWith(expect.objectContaining({ requireHeroReceipt: true }));
    expect(commitProductPostcheckResult).toHaveBeenCalledWith(expect.objectContaining({
      key: expect.objectContaining({ versionId: "v1", filesRevision: "rev_n", previewSession: "ps_n", lifecycleToken: "life_n" }),
      claim: expect.objectContaining({ runId: "run_test", claimGeneration: 1 }),
      result: expect.objectContaining({
        heroMediaCheck, customerRender, verificationRunId: "run_test",
        attestation: { filesRevision: "rev_n", previewSessionId: "ps_n", lifecycleToken: "life_n" },
      }),
    }));
    const savedResult = commitProductPostcheckResult.mock.calls[0][0].result;
    const summary = buildProductPostcheckLogItems(savedResult).find(({ category }) => category === "product_postcheck.summary");
    expect(summary?.meta).toMatchObject({
      heroMediaCheck, customerRender, attestedFilesRevision: "rev_n", attestedPreviewSessionId: "ps_n",
    });
    const { timeoutMs } = runProductPostcheck.mock.calls[0][0] as { timeoutMs: number };
    expect(timeoutMs).toBeGreaterThan(260_000);
    expect(timeoutMs).toBeLessThanOrEqual(270_000);
    expect(timeoutMs).toBeLessThanOrEqual(280_000);
  });

  it("feature flag on + productBlocked => version.degraded {product_postcheck_blocked}", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [
        { code: "mobile_menu_failed", message: "Mobilmeny kunde inte verifieras" },
        { code: "broken_anchor", message: "Anchor target saknas för #pris" },
        { code: "broken_anchor", message: "Anchor target saknas för #kontakt" },
        { code: "hydration_dom_loss", message: "SSR CTA försvann efter hydrering" },
      ],
      warningCount: 4,
      productBlocked: true,
      durationMs: 12,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
    });
    const res = await POST(req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.productBlocked).toBe(true);
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.degraded",
        versionId: "v1",
        chatId: "chat_1",
        kind: "product_postcheck_blocked",
        meta: expect.objectContaining({
          blockingCodes: expect.arrayContaining([
            "mobile_menu_failed",
            "broken_anchor",
            "hydration_dom_loss",
          ]),
          warningCount: 4,
          attestedPreviewSessionId: "ps_n",
          attestedLifecycleToken: "life_n",
          attestedFilesRevision: "rev_n",
        }),
      }),
    );
  });

  it("feature flag on + körde rent (ej blockerad) => ingen degraded-emit", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 8,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
    });
    await POST(req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("scope miss => 404", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue(null);
    const res = await POST(req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(res.status).toBe(404);
    expect(getVersionHeroChoice).not.toHaveBeenCalled();
    expect(runProductPostcheck).not.toHaveBeenCalled();
  });

  it("live review session + postcheck ok => attaches critic result without blocking", async () => {
    setF2ProductPostcheck(true);
    beginLiveReviewSession.mockResolvedValue({
      captureEnabled: true,
      allowed: true,
      claim: { kind: "acquired" },
      earlyResult: null,
      chatId: "chat_1",
      versionId: "v1",
      filesRevision: "rev_a",
      userId: "user_1",
    });
    getVersion.mockResolvedValue({
      version: { id: "v1", version_number: 1, files_json: "[]", files_revision: "rev_a" },
      chat: { messages: [], orchestration_snapshot: null },
    });
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_a",
      lifecycleToken: "life_a",
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      versionId: "v1",
      filesRevision: "rev_a",
      createdAt: 1,
      lastUsedAt: 1,
    });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 8,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
      domSummary: null,
    });
    finishLiveReviewSession.mockResolvedValue({
      status: "completed",
      decision: {
        verdict: "pass",
        confidence: 0.8,
        rationale: "Sajten följer briefen.",
        reasoning: "",
        issues: [],
      },
      durationMs: 12,
      modelId: "gpt-4o",
    });
    const res = await POST(req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(body.productBlocked).toBe(false);
    expect(body.liveReview.status).toBe("completed");
    expect(runProductPostcheck).toHaveBeenCalledWith(
      expect.objectContaining({
        captureEnabled: true,
        filesRevision: "rev_a",
        versionNumber: 1,
        liveReviewAllowed: true,
      }),
    );
    expect(finishLiveReviewSession).toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
    expect(setLlmUsageContext).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat_1", userId: "user_1" }),
    );
    expect(setLlmUsageContext).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: "v1" }),
    );
  });

  it("pinnar live-review-userRequest till versionens message_id och created_at", async () => {
    setF2ProductPostcheck(true);
    beginLiveReviewSession.mockResolvedValue({
      captureEnabled: true,
      allowed: true,
      claim: { kind: "acquired" },
      earlyResult: null,
      chatId: "chat_1",
      versionId: "v1",
      filesRevision: "rev_a",
      userId: "user_1",
    });
    const messages = [
      { id: "u1", role: "user", content: "Agentens omformulerade byggorder", created_at: "2026-09-01T10:00:00Z",
        ui_parts: [{ type: "sajtagent-build-order", originalCustomerPrompt: "Bygg en mörk sajt" }] },
      { id: "a1", role: "assistant", content: "v1 klar", created_at: "2026-09-01T10:01:00Z" },
      {
        id: "u2",
        role: "user",
        content: "Fixa prissektionen",
        created_at: "2026-09-01T11:00:00Z",
      },
    ];
    getVersion.mockResolvedValue({
      version: {
        chat_id: "chat_1",
        id: "v1",
        version_number: 1,
        files_json: "[]",
        files_revision: "rev_a",
        message_id: "a1",
        created_at: "2026-09-01T10:01:00Z",
      },
      chat: { messages, orchestration_snapshot: null },
    });
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_a",
      lifecycleToken: "life_a",
      previewUrl: "[REDACTED]/chat_1",
      versionId: "v1",
      filesRevision: "rev_a",
      createdAt: 1,
      lastUsedAt: 1,
    });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 8,
      checkedUrl: "[REDACTED]/chat_1",
      screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
      domSummary: null,
    });
    finishLiveReviewSession.mockResolvedValue({
      status: "completed",
      decision: {
        verdict: "pass",
        confidence: 0.8,
        rationale: "Sajten följer briefen.",
        reasoning: "",
        issues: [],
      },
      durationMs: 12,
      modelId: "gpt-4o",
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(res.status).toBe(200);
    expect(finishLiveReviewSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userRequest: "Bygg en mörk sajt",
        userRequestSource: "version_message_id",
      }),
    );
  });

  it("flag_off och grant_off skickar liveReviewAllowed: false till postcheck", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({
      version: { id: "v1", version_number: 1, files_revision: "rev_n" },
    });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 4,
      checkedUrl: "http://127.0.0.1:3000/chat_1",
      screenshots: null,
    });

    await POST(req({ versionId: "v1", previewUrl: "http://127.0.0.1:3000/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(runProductPostcheck).toHaveBeenCalledWith(
      expect.objectContaining({ liveReviewAllowed: false, captureEnabled: false }),
    );

    beginLiveReviewSession.mockResolvedValue({
      captureEnabled: false,
      allowed: false,
      claim: null,
      earlyResult: { status: "skipped", reason: "grant_off" },
      chatId: "chat_1",
      versionId: "v1",
      filesRevision: "rev_n",
      userId: "user_1",
    });
    runProductPostcheck.mockClear();
    await POST(req({ versionId: "v1", previewUrl: "http://127.0.0.1:3000/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    expect(runProductPostcheck).toHaveBeenCalledWith(
      expect.objectContaining({ liveReviewAllowed: false, captureEnabled: false }),
    );
  });

  it("discardar N när samma version ersätts av lifecycle/filesRevision N+1", async () => {
    setF2ProductPostcheck(true);
    getVersion
      .mockResolvedValueOnce({
        version: {
        chat_id: "chat_1",
          id: "v1",
          version_number: 1,
          files_json: "{\"app/page.tsx\":\"N\"}",
          files_revision: "rev_n",
        },
        chat: { messages: [], orchestration_snapshot: null },
      })
      .mockResolvedValue({
        version: {
        chat_id: "chat_1",
          id: "v1",
          version_number: 1,
          files_json: "{\"app/page.tsx\":\"N+1\"}",
          files_revision: "rev_n_plus_1",
        },
        chat: { messages: [], orchestration_snapshot: null },
      });
    getActivePreviewSessionAsync
      .mockResolvedValueOnce({
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_n",
      })
      .mockResolvedValue({
        previewSessionId: "ps_n_plus_1",
        lifecycleToken: "life_n_plus_1",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_n_plus_1",
      });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [{ code: "mobile_menu_failed", message: "N såg blockerad ut" }],
      warningCount: 1,
      productBlocked: true,
      durationMs: 12,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      routesChecked: 1,
      screenshots: { desktopUrl: "https://blob.example/n.jpg", mobileUrl: null },
    });

    const res = await POST(
      req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const body = await res.json();

    // The canonical reread detects this race before Chromium now; N is never
    // captured, so there are no newly created JPEGs to discard.
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(body).toEqual(
      expect.objectContaining({
        skipped: true,
        skippedReason: "preview_superseded",
        productBlocked: false,
        screenshots: null,
      }),
    );
    expect(finishLiveReviewSession).not.toHaveBeenCalled();
    expect(commitProductPostcheckResult).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "product_postcheck_blocked" }),
    );
  });

  it("godkänner en tokenlös legacy-session när revision och session förblir samma", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({
      version: { id: "v1", files_revision: "rev_legacy" },
    });
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_legacy",
      lifecycleToken: null,
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      versionId: "v1",
      filesRevision: "rev_legacy",
    });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 7,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      routesChecked: 1,
    });

    const res = await POST(
      req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const body = await res.json();

    expect(body.skipped).toBe(false);
    expect(runProductPostcheck).toHaveBeenCalledWith(
      expect.objectContaining({
        previewSessionId: "ps_legacy",
        lifecycleToken: null,
        filesRevision: "rev_legacy",
      }),
    );
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("L7 (b): host still starting ⇒ oattesterat preview_not_ready, ingen emit", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    waitForProductPostcheckPreviewRunning.mockResolvedValue({
      ok: false,
      reason: "preview_not_ready",
      lastProbe: {
        running: true,
        versionId: "v1",
        filesRevision: "rev_n",
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        mutationRevision: 1,
        previewUrl: "[REDACTED]/chat_1",
        readinessState: "starting",
        httpReady: false,
      },
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();

    expect(body.skipped).toBe(true);
    expect(body.skippedReason).toBe("preview_not_ready");
    expect(body.attestation).toBeNull();
    expect(body.productBlocked).toBe(false);
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("L7 (a)+(d)+(f): httpReady:false / timeout attesterar inte — preview_not_running släpper inte grinden", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    waitForProductPostcheckPreviewRunning.mockResolvedValue({
      ok: false,
      reason: "preview_not_ready",
      lastProbe: {
        running: true,
        versionId: "v1",
        filesRevision: "rev_n",
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        mutationRevision: 1,
        previewUrl: "[REDACTED]/chat_1",
        readinessState: "ready",
        httpReady: false,
      },
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();

    expect(body.skippedReason).toBe("preview_not_ready");
    expect(body.skippedReason).not.toBe("preview_not_running");
    expect(body.attestation).toBeNull();
    expect(body).not.toEqual(
      expect.objectContaining({
        attestation: expect.objectContaining({ previewSessionId: "ps_n" }),
      }),
    );
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("L7 (c): wait superseded on filesRevision ⇒ preview_superseded utan attest", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    waitForProductPostcheckPreviewRunning.mockResolvedValue({
      ok: false,
      reason: "preview_superseded",
      lastProbe: {
        running: true,
        versionId: "v1",
        filesRevision: "rev_stale",
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        mutationRevision: 1,
        previewUrl: "[REDACTED]/chat_1",
        readinessState: "ready",
        httpReady: true,
      },
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();

    expect(body.skippedReason).toBe("preview_superseded");
    expect(body.attestation).toBeNull();
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("sessionens previewUrl vinner över klientens på samma tillåtna host", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    waitForProductPostcheckPreviewRunning.mockResolvedValue({
      ok: true,
      probe: {
        running: true,
        versionId: "v1",
        filesRevision: "rev_n",
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        readinessState: "ready",
      },
    });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 8,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
    });

    const res = await POST(
      req({
        versionId: "v1",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1/stale",
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const body = await res.json();

    expect(runProductPostcheck).toHaveBeenCalledWith(
      expect.objectContaining({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      }),
    );
    expect(body.checkedUrl).toBe("https://vm-fly-jakem.fly.dev/chat_1");
    expect(body.skipped).toBe(false);
    expect(body.attestation).toEqual({
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      filesRevision: "rev_n",
    });
  });

  it("SM-077: icke-blockerande preview_boot_page attesteras inte och claim blir superseded", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [{ code: "preview_boot_page", message: "boot placeholder" }],
      warningCount: 1,
      productBlocked: false,
      durationMs: 12,
      checkedUrl: "[REDACTED]/chat_1",
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();

    expect(body.skipped).toBe(true);
    expect(body.skippedReason).toBe("preview_not_ready");
    expect(body.attestation).toBeNull();
    expect(body.productBlocked).toBe(false);
    expect(commitProductPostcheckResult).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.objectContaining({ skippedReason: "preview_not_ready", attestation: null }) }),
    );
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("L7 (e): full tupel ⇒ ready och postcheck körs", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 8,
      checkedUrl: "[REDACTED]/chat_1",
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();

    expect(waitForProductPostcheckPreviewRunning).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersionId: "v1",
        expectedFilesRevision: "rev_n",
        expectedPreviewSessionId: "ps_n",
        expectedLifecycleToken: "life_n",
      }),
    );
    expect(waitForProductPostcheckPreviewRunning.mock.calls[0]?.[0]).not.toHaveProperty(
      "expectedMutationRevision",
    );
    expect(body.skipped).toBe(false);
    expect(body.attestation).toEqual({
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      filesRevision: "rev_n",
    });
    expect(runProductPostcheck).toHaveBeenCalled();
    expect(claimProductPostcheckRun).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.objectContaining({
          versionId: "v1",
          filesRevision: "rev_n",
          previewSession: "ps_n",
          lifecycleToken: "life_n",
          mutationRevision: 1,
        }),
      }),
    );
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("(a) två samtidiga POST → en claim, ett browserjobb, andra claim_busy", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    claimProductPostcheckRun
      .mockResolvedValueOnce({
        kind: "acquired",
        runId: "run_winner",
        claimGeneration: 1,
        owner: "user_1",
      })
      .mockResolvedValueOnce({
        kind: "busy",
        runId: "run_winner",
        claimGeneration: 1,
        status: "running",
      });
    let releaseWinner: (() => void) | undefined;
    runProductPostcheck.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseWinner = () =>
            resolve({
              ok: true,
              skipped: false,
              skippedReason: null,
              warnings: [],
              warningCount: 0,
              productBlocked: false,
              durationMs: 8,
              checkedUrl: "[REDACTED]/chat_1",
              routesChecked: 1,
            });
        }),
    );

    const pending = [
      POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
        params: Promise.resolve({ chatId: "chat_1" }),
      }),
      POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
        params: Promise.resolve({ chatId: "chat_1" }),
      }),
    ];
    await vi.waitFor(() => {
      expect(claimProductPostcheckRun).toHaveBeenCalledTimes(2);
    });
    expect(runProductPostcheck).toHaveBeenCalledTimes(1);
    releaseWinner?.();
    const settled = await Promise.all(
      pending.map(async (p) => {
        const res = await p;
        return { status: res.status, body: await res.json() };
      }),
    );
    const busy = settled.find((item) => item.body.skippedReason === "claim_busy");
    const winner = settled.find((item) => item.body.skipped !== true);
    expect(winner?.status).toBe(200);
    expect(winner?.body.verificationRunId).toBe("run_winner");
    expect(busy?.status).toBe(200);
    expect(busy?.body.skippedReason).toBe("claim_busy");
    expect(busy?.body.verificationRunId).toBe("run_winner");
    expect(busy?.body.activeRunId).toBe("run_winner");
    expect(busy?.body.claimStatus).toBe("running");
    expect(busy?.body.attestation).toBeNull();
    expect(runProductPostcheck).toHaveBeenCalledTimes(1);
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("(b) DB-fel vid claim → 503 + Retry-After, ingen browser", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    claimProductPostcheckRun.mockResolvedValue({
      kind: "unavailable",
      reason: "db_error",
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("3");
    expect(body).toEqual({
      error: "Product postcheck claim unavailable (database error). Try again shortly.",
      code: "claim_unavailable",
      retryable: true,
      skipped: true,
      skippedReason: "claim_unavailable",
    });
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(beginLiveReviewSession).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("POST efter passed → samma resultat, 0 browserjobb", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    readProductPostcheckVerdictForVersion.mockResolvedValue({
      verdict: "passed",
      retryable: false,
    });
    lookupProductPostcheckRun.mockResolvedValue({
      kind: "settled",
      runId: "run_winner",
      claimGeneration: 2,
      status: "passed",
    });
    const customerRender = {
      status: "unverified",
      checks: [],
      beforeRevision: null,
      behaviors: [
        { kind: "motion", route: "/", status: "passed" },
        { kind: "control", route: "/projekt", status: "unverified" },
      ],
      routesWithOpeningHours: [],
    };
    getLatestEngineVersionErrorLogForCategory.mockResolvedValueOnce({ meta: {
      verificationRunId: "run_winner",
      attestedPreviewSessionId: "ps_n",
      attestedLifecycleToken: "life_n",
      attestedFilesRevision: "rev_n",
      customerRender,
    } });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skipped).toBe(false);
    expect(body.productBlocked).toBe(false);
    expect(body.verificationRunId).toBe("run_winner");
    expect(body.activeRunId).toBe("run_winner");
    expect(body.claimStatus).toBe("passed");
    expect(body.attestation).toEqual({
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      filesRevision: "rev_n",
    });
    expect(body.customerRender).toEqual(customerRender);
    expect(getLatestEngineVersionErrorLogForCategory).toHaveBeenCalledWith("v1", "product_postcheck.summary");
    expect(acquireVersionLease).not.toHaveBeenCalled();
    expect(claimProductPostcheckRun).not.toHaveBeenCalled();
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(beginLiveReviewSession).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalled();
    expect(readProductPostcheckVerdictForVersion).toHaveBeenCalledWith("v1", {
      claim: { status: "passed" },
    });
  });

  it("claim_busy + L2 passed → vinnarens dom, 0 browserjobb", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    readProductPostcheckVerdictForVersion.mockResolvedValue({
      verdict: "passed",
      retryable: false,
    });
    claimProductPostcheckRun.mockResolvedValue({
      kind: "busy",
      runId: "run_winner",
      claimGeneration: 1,
      status: "running",
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skipped).toBe(false);
    expect(body.productBlocked).toBe(false);
    expect(body.activeRunId).toBe("run_winner");
    expect(body).not.toHaveProperty("customerRender");
    expect(releaseVersionLease).toHaveBeenCalledWith("v1", "holder_test");
    expect(commitProductPostcheckResult).not.toHaveBeenCalled();
    expect(runProductPostcheck).not.toHaveBeenCalled();
  });

  it("settled + L2 blocked → productBlocked från verdikten, inte claim-raden", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    readProductPostcheckVerdictForVersion.mockResolvedValue({
      verdict: "blocked",
      retryable: false,
    });
    claimProductPostcheckRun.mockResolvedValue({
      kind: "settled",
      runId: "run_winner",
      claimGeneration: 2,
      status: "passed",
    });
    getLatestEngineVersionErrorLogForCategory.mockResolvedValueOnce({ meta: {
      verificationRunId: "run_winner",
      attestedPreviewSessionId: "ps_n",
      attestedLifecycleToken: "life_n",
      attestedFilesRevision: "rev_old",
      customerRender: { status: "passed", behaviors: [{ kind: "motion", route: "/", status: "passed" }] },
    } });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skipped).toBe(false);
    expect(body.productBlocked).toBe(true);
    expect(body.activeRunId).toBe("run_winner");
    expect(body).not.toHaveProperty("customerRender");
    expect(runProductPostcheck).not.toHaveBeenCalled();
  });

  it("L7 (f): även ett gammalt wait-skäl preview_not_running attesteras inte", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n" } });
    waitForProductPostcheckPreviewRunning.mockResolvedValue({
      ok: false,
      reason: "preview_not_running",
      lastProbe: {
        running: true,
        versionId: "v1",
        filesRevision: "rev_n",
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        mutationRevision: 1,
        previewUrl: "[REDACTED]/chat_1",
        readinessState: "starting",
        httpReady: false,
      },
    });

    const res = await POST(req({ versionId: "v1", previewUrl: "[REDACTED]/chat_1" }), {
      params: Promise.resolve({ chatId: "chat_1" }),
    });
    const body = await res.json();

    expect(body.skippedReason).toBe("preview_not_ready");
    expect(body.attestation).toBeNull();
    expect(emitBusEvent).not.toHaveBeenCalled();
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(claimProductPostcheckRun).not.toHaveBeenCalled();
  });

  it("discardar legacy-resultatet när samma session får lifecycle-token", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({
      version: { id: "v1", files_revision: "rev_legacy" },
    });
    getActivePreviewSessionAsync
      .mockResolvedValueOnce({
        previewSessionId: "ps_shared",
        lifecycleToken: null,
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_legacy",
      })
      .mockResolvedValue({
        previewSessionId: "ps_shared",
        lifecycleToken: "life_n_plus_1",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_legacy",
      });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 7,
      checkedUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      routesChecked: 1,
    });

    const res = await POST(
      req({ versionId: "v1", previewUrl: "https://vm-fly-jakem.fly.dev/chat_1" }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const body = await res.json();

    expect(body).toEqual(
      expect.objectContaining({
        skipped: true,
        skippedReason: "preview_superseded",
        productBlocked: false,
      }),
    );
    expect(emitBusEvent).not.toHaveBeenCalled();
  });

  it("client filesRevision that no longer matches DB → preview_superseded without attest", async () => {
    setF2ProductPostcheck(true);
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_n_plus_1" } });
    const res = await POST(
      req({
        versionId: "v1",
        previewUrl: "[REDACTED]/chat_1",
        filesRevision: "rev_n",
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const body = await res.json();
    expect(body).toEqual(
      expect.objectContaining({
        skipped: true,
        skippedReason: "preview_superseded",
        attestation: null,
      }),
    );
    expect(runProductPostcheck).not.toHaveBeenCalled();
    expect(waitForProductPostcheckPreviewRunning).not.toHaveBeenCalled();
  });

  it("skickar klientens exakta filesRevision till preview-wait", async () => {
    setF2ProductPostcheck(true);
    getPreviewHostBaseUrl.mockReturnValue("https://preview-host.example");
    getVersion.mockResolvedValue({ version: { id: "v1", files_revision: "rev_exact" } });
    waitForProductPostcheckPreviewRunning.mockResolvedValue({
      ok: true,
      probe: {
        running: true,
        versionId: "v1",
        filesRevision: "rev_exact",
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        previewUrl: "[REDACTED]/chat_1",
        readinessState: "ready",
      },
    });
    getActivePreviewSessionAsync.mockResolvedValue({
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      previewUrl: "[REDACTED]/chat_1",
      versionId: "v1",
      filesRevision: "rev_exact",
    });
    runProductPostcheck.mockResolvedValue({
      ok: true,
      skipped: false,
      skippedReason: null,
      warnings: [],
      warningCount: 0,
      productBlocked: false,
      durationMs: 8,
      checkedUrl: "[REDACTED]/chat_1",
    });

    await POST(
      req({
        versionId: "v1",
        previewUrl: "[REDACTED]/chat_1",
        filesRevision: "rev_exact",
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(waitForProductPostcheckPreviewRunning).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersionId: "v1",
        expectedFilesRevision: "rev_exact",
      }),
    );
  });
});
