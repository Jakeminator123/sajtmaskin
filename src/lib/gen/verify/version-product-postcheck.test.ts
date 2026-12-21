import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  acquire: vi.fn(), renew: vi.fn(), release: vi.fn(), presence: vi.fn(),
  version: vi.fn(), chat: vi.fn(), session: vi.fn(), lookup: vi.fn(), claim: vi.fn(), commit: vi.fn(),
  crawl: vi.fn(), begin: vi.fn(), finish: vi.fn(), remove: vi.fn(), abandon: vi.fn(), verdict: vi.fn(),
  policySkip: vi.fn(), hero: vi.fn(), telemetry: vi.fn(), summary: vi.fn(), storedDesignPlan: vi.fn(),
  replacePart: vi.fn(),
}));
vi.mock("@/lib/db/chat-repository/messages", () => ({ replaceVersionMessageUiPart: mocks.replacePart }));
vi.mock("@/lib/db/services/generation-telemetry", () => ({
  getVersionHeroChoice: mocks.hero, getTelemetryForVersion: mocks.telemetry,
}));
vi.mock("@/lib/config", () => ({ FEATURES: { f2ProductPostcheck: true } }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  acquireVersionLease: mocks.acquire, renewVersionLease: mocks.renew, releaseVersionLease: mocks.release,
  leaseTableExists: mocks.presence, getVersionById: mocks.version, getChat: mocks.chat,
}));
vi.mock("@/lib/db/chat-repository/versions", () => ({ readStoredVersionDesignPlan: mocks.storedDesignPlan }));
vi.mock("@/lib/db/services/product-postcheck-runs", () => ({
  claimProductPostcheckRun: mocks.claim, lookupProductPostcheckRun: mocks.lookup,
  normalizeProductPostcheckMutationRevision: (value: number | null | undefined) => value ?? 0,
}));
vi.mock("@/lib/db/services/version-errors", () => ({
  commitProductPostcheckResult: mocks.commit, storeProductPostcheckPolicySkip: mocks.policySkip,
  getLatestEngineVersionErrorLogForCategory: mocks.summary,
}));
vi.mock("@/lib/db/services/live-review-runs", () => ({
  isLiveReviewHeldContext: (value: unknown) => value && typeof value === "object" &&
    ["chatId", "versionId", "filesRevision", "holderRunId"].every(key => typeof (value as Record<string, unknown>)[key] === "string"),
  deleteLiveReviewScreenshotUrls: mocks.remove, abandonLiveReviewRun: mocks.abandon,
}));
vi.mock("@/lib/gen/preview/session-store", () => ({ getActivePreviewSessionAsync: mocks.session }));
vi.mock("@/lib/gen/preview/tier2-config", () => ({ getPreviewHostBaseUrl: () => null }));
vi.mock("@/lib/logging/event-bus", () => ({ emit: vi.fn() }));
vi.mock("@/lib/gen/verify/tier3-readiness", () => ({ readProductPostcheckVerdictForVersion: mocks.verdict }));
vi.mock("@/lib/openclaw/live-review-access", () => ({ isLiveReviewEnabled: () => true }));
vi.mock("./product-postcheck", () => ({ runProductPostcheck: mocks.crawl }));
vi.mock("./live-review-session", () => ({ beginLiveReviewSession: mocks.begin, finishLiveReviewSession: mocks.finish }));
vi.mock("./live-review", () => ({
  LIVE_REVIEW_TOTAL_TIMEOUT_MS: 90_000, summarizeBrief: () => "",
}));
import { runHeldVersionProductPostcheck, runVersionProductPostcheck } from "./version-product-postcheck";
import { PILOT_EVIDENCE_REVISION } from "./live-review-types";
import { FEATURES } from "@/lib/config";
import { buildVersionDesignPlanPart, type DesignPlan } from "@/lib/builder/design-plan";
import { verdictFromProductPostcheckResult } from "./product-postcheck-verdict";
import { FOCUS_POINT_MARKER } from "@/lib/builder/focus-point-prompt";
import { sketchReceiptPart, type SketchBuildReceiptV1 } from "./sketch-receipt";
function setF2ProductPostcheck(value: boolean) {
  Object.defineProperty(FEATURES, "f2ProductPostcheck", { value, configurable: true });
}
const held = { chatId: "c1", versionId: "v1", filesRevision: "rev1", holderRunId: "holder1" };
const input = { chatId: "c1", versionId: "v1", userId: "user1", previewUrl: "https://client.example" };
const version = { id: "v1", chat_id: "c1", files_revision: "rev1", files_json: "[]", version_number: 1 };
const session = { versionId: "v1", filesRevision: "rev1", previewSessionId: "ps1", lifecycleToken: "life1",
  mutationRevision: 2, previewUrl: "https://session.example" };
const clean = { ok: true, skipped: false, skippedReason: null, warnings: [], warningCount: 0, productBlocked: false,
  routesChecked: 1, durationMs: 3, checkedUrl: session.previewUrl, screenshots: null, domSummary: null };
function mockInstalledMenuSource(filesRevision = "rev1") {
  const planRevision = "a".repeat(64);
  mocks.version.mockResolvedValue({ ...version, message_id: "result" });
  mocks.chat.mockResolvedValue({ id: "c1", messages: [{
    id: "result", chat_id: "c1", role: "assistant", ui_parts: [
      buildVersionDesignPlanPart("v1", { revision: planRevision, origin: "customer", composition: null,
        routes: ["/meny"], site: null, primaryAction: null, sectionDecisions: [], excludedCapabilities: [], assets: [] }),
      { type: "version-accepted-registry-source", versionId: "v1", filesRevision,
        kind: "ui-recipe", origin: "sajtmaskin", id: "@sajtmaskin/restaurant-menu-tabs",
        planRevision, baseVersionId: "previous", baseFilesRevision: "b".repeat(32), route: "/meny", section: "Meny" },
    ],
  }] });
}
const plan: DesignPlan = {
  revision: "a".repeat(64), origin: "customer", composition: null, site: null, primaryAction: null,
  routes: ["/besok"], excludedCapabilities: [], assets: [],
  sectionDecisions: [{
    action: "change", aspect: "typography", route: "/besok/", section: "Om oss",
    description: "Använd serif här.", evidence: "Använd serif här.", direction: null,
  }],
};
beforeEach(() => {
  vi.resetAllMocks(); vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.version.mockResolvedValue(version); mocks.chat.mockResolvedValue({ id: "c1", messages: [] });
  mocks.session.mockResolvedValue(session); mocks.presence.mockResolvedValue("exists");
  mocks.lookup.mockResolvedValue({ kind: "unclaimed" }); mocks.acquire.mockResolvedValue({ runId: "holder1" });
  mocks.renew.mockResolvedValue(true); mocks.release.mockResolvedValue(undefined);
  mocks.claim.mockResolvedValue({ kind: "acquired", runId: "product1", claimGeneration: 1, owner: "user1" });
  mocks.begin.mockResolvedValue({ captureEnabled: true, allowed: true, claim: null, earlyResult: null });
  mocks.finish.mockResolvedValue({ status: "skipped", reason: "no_screenshots" });
  mocks.crawl.mockImplementation(async () => ({ ...clean }));
  mocks.commit.mockResolvedValue({ status: "stored", logs: [] });
  mocks.remove.mockResolvedValue(undefined); mocks.abandon.mockResolvedValue(undefined);
  mocks.verdict.mockResolvedValue({ verdict: "pending" });
  setF2ProductPostcheck(true);
  mocks.hero.mockResolvedValue(undefined);
  mocks.telemetry.mockResolvedValue([]);
  mocks.policySkip.mockResolvedValue({ status: "stored", logs: [{ id: "policy1" }] });
  mocks.replacePart.mockResolvedValue(true);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
describe("wrapper and held core", () => {
  it.each(["desktop-only", "desktop-and-mobile"])("holds a source-installed menu until both views prove it (%s)", async (coverage) => {
    mockInstalledMenuSource();
    const complete = coverage === "desktop-and-mobile";
    mocks.crawl.mockResolvedValue({ ...clean, customerRender: {
      status: complete ? "passed" : "unverified",
      checks: [
        { kind: "accepted_registry_section", route: "/meny", viewport: "desktop", status: "present" },
        { kind: "accepted_registry_section", route: "/meny", viewport: "mobile", status: complete ? "present" : "unobserved" },
      ],
    } });
    const response = await runVersionProductPostcheck(input);
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ customerRenderPlan: expect.objectContaining({
      checks: expect.arrayContaining([expect.objectContaining({ kind: "accepted_registry_section", routes: ["/meny"] })]),
    }) }));
    expect(response).toMatchObject({ kind: "result", result: { skipped: !complete,
      skippedReason: complete ? null : "accepted_registry_section_unverified" },
    });
    expect(verdictFromProductPostcheckResult(response.kind === "result" ? response.result : null))
      .toBe(complete ? "passed" : "pending");
  });
  it.each(["stale source", "disabled browser"])("cannot approve an accepted menu without bound render evidence (%s)", async (reason) => {
    mockInstalledMenuSource(reason === "stale source" ? "obsolete" : "rev1");
    if (reason === "disabled browser") setF2ProductPostcheck(false);
    const response = await runVersionProductPostcheck(input);
    expect(response).toMatchObject({ kind: "result", result: { skipped: true,
      skippedReason: "accepted_registry_section_unverified",
    } });
    expect(mocks.policySkip).not.toHaveBeenCalled();
    expect(verdictFromProductPostcheckResult(response.kind === "result" ? response.result : null)).toBe("pending");
  });
  it.each(["product1", "another-run"])("only replays the pilot result for the product claim (%s)", async (verificationRunId) => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const liveReview = {
      status: "skipped", reason: "pilot_incomplete_views",
      pilot: { evidenceRevision: PILOT_EVIDENCE_REVISION, route: "/", designRevision: "a".repeat(64), functionStatus: "passed",
        designStatus: "unverified", viewports: ["desktop"] },
    };
    mocks.lookup.mockResolvedValue({ kind: "settled", runId: "product1", status: "passed" });
    mocks.verdict.mockResolvedValue({ verdict: "passed" });
    mocks.summary.mockResolvedValue({ meta: {
      verificationRunId, attestedPreviewSessionId: "ps1", attestedLifecycleToken: "life1",
      attestedFilesRevision: "rev1", liveReview,
    } });
    const outcome = await runVersionProductPostcheck(input);
    expect(outcome.kind === "result" && outcome.result.liveReview)
      .toEqual(verificationRunId === "product1" ? liveReview : undefined);
    expect(mocks.crawl).not.toHaveBeenCalled();
  });

  it.each(["product1", "another-run"])("replays only the ordinary receipt from the same run (%s)", async (verificationRunId) => {
    const customerRender = { status: "unverified", checks: [], beforeRevision: null, routesWithOpeningHours: [], behaviors: [
      { kind: "motion", route: "/", status: "passed" }, { kind: "control", route: "/", status: "unverified" },
    ] };
    mocks.lookup.mockResolvedValue({ kind: "settled", runId: "product1", status: "passed" });
    mocks.verdict.mockResolvedValue({ verdict: "passed" });
    mocks.summary.mockResolvedValue({ meta: {
      verificationRunId, attestedPreviewSessionId: "ps1", attestedLifecycleToken: "life1",
      attestedFilesRevision: "rev1", customerRender,
    } });
    const result = await runVersionProductPostcheck(input);
    expect(result.kind === "result" && result.result.customerRender)
      .toEqual(verificationRunId === "product1" ? customerRender : undefined);
    expect(mocks.summary).toHaveBeenCalledWith("v1", "product_postcheck.summary");
    expect(mocks.crawl).not.toHaveBeenCalled();
  });

  it.each(["generated", "restore"] as const)("uses the exact %s version's own stored plan and route", async (editKind) => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("SAJTMASKIN_LIVE_REVIEW_PILOT_CHAT_IDS", "c0, c1, c2");
    mocks.begin.mockResolvedValue({ captureEnabled: true, allowed: true, pilotGranted: true, claim: null, earlyResult: null });
    const restored = editKind === "restore";
    const versionNumber = restored ? 2 : 1;
    mocks.version.mockResolvedValue({ ...version, edit_kind: editKind, version_number: versionNumber, message_id: "result" });
    mocks.chat.mockResolvedValue({ id: "c1", orchestration_snapshot: { customerIntentVersionId: "future" }, messages: [
      { id: "result", chat_id: "c1", role: "assistant", ui_parts: [buildVersionDesignPlanPart("v1", plan)] },
      { id: "future", chat_id: "c1", role: "assistant", ui_parts: [buildVersionDesignPlanPart("v2", { ...plan, revision: "b".repeat(64) })] },
    ] });
    mocks.crawl.mockResolvedValue({ ...clean, pilotFunctionStatus: "passed" });

    await runVersionProductPostcheck(input);
    expect(mocks.begin).toHaveBeenCalledWith(expect.objectContaining({ pilotRequested: true }));
    expect(mocks.storedDesignPlan).not.toHaveBeenCalled();
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ liveReviewPilotRoute: "/besok" }));
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      designPlan: plan, briefSummary: "", pilot: {
        route: "/besok", functionStatus: "passed", comparePrevious: restored,
      },
    }));
  });

  it.each(["verified", "stale", "unavailable"] as const)(
    "loads only the exact revision-bound design for a message-less F3 pilot (%s)",
    async (storage) => {
      vi.stubEnv("VERCEL_ENV", "preview");
      vi.stubEnv("SAJTMASKIN_LIVE_REVIEW_PILOT_CHAT_IDS", "c1");
      mocks.begin.mockResolvedValue({ captureEnabled: true, allowed: true, pilotGranted: true, claim: null, earlyResult: null });
      mocks.version.mockResolvedValue({ ...version, lifecycle_stage: "integrations", message_id: null,
        parent_version_id: "design-parent", version_number: 2 });
      if (storage === "unavailable") mocks.storedDesignPlan.mockRejectedValue(new Error("offline"));
      else mocks.storedDesignPlan.mockResolvedValue(storage === "verified" ? plan : null);

      await runVersionProductPostcheck(input);

      expect(mocks.storedDesignPlan).toHaveBeenCalledExactlyOnceWith("c1", "v1", "rev1");
      expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({
        liveReviewPilotRoute: storage === "verified" ? "/besok" : "/",
      }));
      expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        designPlan: storage === "verified" ? plan : null,
      }));
    },
  );

  it("does not substitute an older plan for a restore missing its own version binding", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("SAJTMASKIN_LIVE_REVIEW_PILOT_CHAT_IDS", "c1");
    mocks.begin.mockResolvedValue({ captureEnabled: true, allowed: true, pilotGranted: true, claim: null, earlyResult: null });
    mocks.version.mockResolvedValue({ ...version, edit_kind: "restore", version_number: 2, message_id: "restored" });
    mocks.chat.mockResolvedValue({ id: "c1", messages: [
      { id: "restored", role: "assistant", ui_parts: [buildVersionDesignPlanPart("older", plan)] },
    ] });

    await runVersionProductPostcheck(input);

    expect(mocks.storedDesignPlan).not.toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ designPlan: null }));
  });

  it("uses unverified when a cached review lacks fresh pilot function evidence", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("SAJTMASKIN_LIVE_REVIEW_PILOT_CHAT_IDS", "c1");
    mocks.begin.mockResolvedValue({ captureEnabled: false, allowed: true, pilotGranted: true, claim: null, earlyResult: null });
    mocks.crawl.mockResolvedValue({ ...clean, customerRender: { status: "passed" } });

    await runVersionProductPostcheck(input);

    expect(mocks.finish).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      pilot: expect.objectContaining({ functionStatus: "unverified" }),
    }));
  });

  it.each([
    { environment: "preview", ids: "", pilotGranted: true, requested: false },
    { environment: "preview", ids: "c10, c2", pilotGranted: true, requested: false },
    { environment: "preview", ids: "c1", pilotGranted: false, requested: true },
    { environment: "production", ids: "c1", pilotGranted: true, requested: false },
  ])("keeps ordinary review without specialized pilot capture (%j)", async ({ environment, ids, pilotGranted, requested }) => {
    vi.stubEnv("VERCEL_ENV", environment);
    vi.stubEnv("SAJTMASKIN_LIVE_REVIEW_PILOT_CHAT_IDS", ids);
    mocks.begin.mockResolvedValue({ captureEnabled: true, allowed: true, pilotGranted, claim: null, earlyResult: null });
    mocks.version.mockResolvedValue({ ...version, lifecycle_stage: "integrations", message_id: null,
      parent_version_id: "design-parent", version_number: 2 });
    await runVersionProductPostcheck(input);
    expect(mocks.begin).toHaveBeenCalledWith(expect.objectContaining({ pilotRequested: requested }));
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ captureEnabled: true, liveReviewAllowed: true }));
    expect(mocks.crawl.mock.calls[0]?.[0]).not.toHaveProperty("liveReviewPilotRoute");
    expect(mocks.finish.mock.calls[0]?.[1]).not.toHaveProperty("pilot");
    expect(mocks.storedDesignPlan).not.toHaveBeenCalled();
  });
  it.each(["prior-revision", "unrelated-revision"])("requires an attested predecessor summary (%s) for preserved hours", async (attestedFilesRevision) => {
    const before = { route: "/kontakt", viewport: "mobile", observedHours: [{ value: "09:00:17:00", weekdays: [0] }] };
    mocks.version.mockImplementation(async (id: string) => id === "parent"
      ? { ...version, id: "parent", files_revision: "prior-revision" }
      : { ...version, version_number: 2, message_id: "u2" });
    mocks.chat.mockResolvedValue({ id: "c1", messages: [
      { id: "u2", role: "user", content: "Behåll öppettiderna på /kontakt." },
    ] });
    mocks.telemetry.mockResolvedValue([{ meta: { customerRenderSource: { versionId: "parent", filesRevision: "prior-revision" } } }]);
    mocks.summary.mockResolvedValue({ meta: { attestedFilesRevision, customerRender: { routesWithOpeningHours: [before] } } });

    expect(await runVersionProductPostcheck(input)).toMatchObject({ kind: "result" });
    expect(mocks.summary).toHaveBeenCalledWith("parent", "product_postcheck.summary");
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({
      customerRenderPlan: expect.objectContaining({ checks: [{ kind: "preserved_opening_hours", routes: ["/kontakt"] }] }),
      customerRenderBefore: attestedFilesRevision === "prior-revision"
        ? { filesRevision: "prior-revision", routesWithOpeningHours: [before] } : undefined,
    }));
  });

  it("checks preview health for an unpinned quick edit without replaying the previous build order", async () => {
    const order = { id: "order-old", role: "user", content: "Behåll öppettiderna på /kontakt.", created_at: "2026-12-01T10:00:00Z" };
    const receipt = { id: "quick-edit", role: "assistant", content: "Direktändring: rubriken uppdaterad." };
    mocks.version.mockResolvedValue({
      ...version, edit_kind: "quick_edit", version_number: 2, message_id: receipt.id, created_at: "2026-12-01T11:00:00Z",
    });
    mocks.chat.mockResolvedValue({ id: "c1", messages: [order, receipt] });

    expect(await runVersionProductPostcheck(input)).toMatchObject({
      kind: "result", result: { skipped: false, productBlocked: false },
    });
    expect(mocks.crawl).toHaveBeenCalledOnce();
    expect(mocks.crawl.mock.calls[0][0]).not.toHaveProperty("customerRenderPlan");
    expect(mocks.crawl.mock.calls[0][0]).not.toHaveProperty("customerRenderBefore");
  });

  it("keeps live data outstanding on the F2 receipt when the browser check is skipped", async () => {
    mocks.version.mockResolvedValue({ ...version, message_id: "result",
      files_json: JSON.stringify([{ path: "lib/stocks.ts", content: "export const demoQuotes = [90];" }]) });
    mocks.chat.mockResolvedValue({ id: "c1", messages: [
      { id: "u", role: "user", content: "Visa aktiekurser i realtid." },
      { id: "result", role: "assistant", content: "Design" },
    ] });
    mocks.crawl.mockResolvedValue({ ...clean, skipped: true, skippedReason: "playwright_unavailable" });
    expect(await runVersionProductPostcheck(input)).toMatchObject({
      kind: "result", result: { productBlocked: false, customerRender: { status: "unverified",
        behaviors: [{ kind: "live_market_data", route: null, status: "unverified" }] } },
    });
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({
      customerRenderPlan: expect.objectContaining({ marketData: "demo_only" }),
    }));
  });

  it("uses the marked route and SVG from the order pinned to this file revision", async () => {
    const previewUrl = session.previewUrl + "/12345678-4321-4abc-8012-bbbbbbbbbbbb";
    mocks.session.mockResolvedValue({ ...session, previewUrl });
    const content = (title: string, route: string) => `Ändra omslaget så det står "${title}".
${FOCUS_POINT_MARKER}
Källa: ${previewUrl}
- Punkt 1: x=40%, y=25%, viewport=1000x800
  - Slutlig capture-URL: ${previewUrl}${route}
  - CSS-selector: #cover > svg > path`;
    mocks.version.mockResolvedValue({ ...version, version_number: 2, message_id: "result" });
    mocks.chat.mockResolvedValue({ id: "c1", messages: [
      { id: "current-order", role: "user", content: content("Ny våg", "/galleri") },
      { id: "result", role: "assistant", content: "Kontroll pågår" },
      { id: "future-order", role: "user", content: content("Annan titel", "/annat") },
    ] });
    mocks.crawl.mockResolvedValue({ ...clean, skipped: true, skippedReason: "playwright_unavailable" });
    expect(await runVersionProductPostcheck(input)).toMatchObject({
      kind: "result", result: { customerRender: { status: "unverified", behaviors: [
        { kind: "illustration_text", route: "/galleri", status: "unverified" },
      ] } },
    });
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({
      previewUrl, filesRevision: "rev1", customerRenderPlan: expect.objectContaining({
        focusedIllustration: expect.objectContaining({
          route: "/galleri", target: expect.objectContaining({ text: "Ny våg" }),
        }),
      }),
    }));
  });

  it("retries the same revision after a failed order read without acquiring a product claim or storing a clean pass", async () => {
    const heroChoice = { kind: "none" };
    mocks.hero.mockRejectedValueOnce(new Error("transient order read")).mockResolvedValueOnce(heroChoice);
    expect(await runVersionProductPostcheck(input)).toEqual({ kind: "unavailable", code: "claim_unavailable" });
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.crawl).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledWith("v1", "holder1");

    const heroMediaCheck = { requested: heroChoice, status: "mismatch" };
    mocks.crawl.mockResolvedValueOnce({ ...clean, heroMediaCheck });
    expect(await runVersionProductPostcheck(input)).toMatchObject({ kind: "result", result: {
      heroMediaCheck, storageReceipt: { status: "stored", versionId: "v1", filesRevision: "rev1" },
    } });
    expect(mocks.claim).toHaveBeenCalledOnce();
    expect(mocks.claim).toHaveBeenCalledWith(expect.objectContaining({ requireHeroReceipt: true }));
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ heroChoice }));
  });
  it("does not acquire a claim if the revision changed while reading the order", async () => {
    mocks.hero.mockImplementationOnce(async () => {
      mocks.version.mockResolvedValue({ ...version, files_revision: "rev2" });
      return { kind: "none" };
    });
    expect(await runVersionProductPostcheck(input)).toMatchObject({ result: { skippedReason: "preview_superseded" } });
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it("reads the order for the exact version and keeps a skipped browser unverified", async () => {
    const heroChoice = { kind: "video", placement: "after-title", url: "https://media.example/clip.mp4" };
    mocks.hero.mockResolvedValue(heroChoice);
    mocks.crawl.mockResolvedValue({ ...clean, skipped: true, skippedReason: "playwright_unavailable" });
    const result = await runVersionProductPostcheck(input);
    expect(mocks.hero).toHaveBeenCalledWith("v1", "rev1");
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ heroChoice }));
    expect(result).toMatchObject({ result: { heroMediaCheck: { status: "unverified", source: "unavailable", requested: heroChoice } } });
    expect(mocks.commit).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({
      heroMediaCheck: expect.objectContaining({ status: "unverified", observed: null })
    }) }));
  });
  it("real OFF stores a revision-bound receipt without a lease, preview, browser or LR", async () => {
    setF2ProductPostcheck(false);
    expect(await runVersionProductPostcheck(input)).toMatchObject({ kind: "result", result: {
      skippedReason: "feature_disabled", storageReceipt: { status: "stored", versionId: "v1", filesRevision: "rev1" } } });
    expect(mocks.policySkip).toHaveBeenCalledWith({ chatId: "c1", versionId: "v1", expectedFilesRevision: "rev1" });
    expect(mocks.acquire).not.toHaveBeenCalled(); expect(mocks.session).not.toHaveBeenCalled();
    expect(mocks.crawl).not.toHaveBeenCalled(); expect(mocks.begin).not.toHaveBeenCalled();
  });
  it("OFF rejects arbitrary request revision and unscoped version before policy write", async () => {
    setF2ProductPostcheck(false);
    expect(await runVersionProductPostcheck({ ...input, filesRevision: "forged" })).toMatchObject({ result: { skippedReason: "preview_superseded" } });
    mocks.version.mockResolvedValue({ ...version, chat_id: "other" });
    expect(await runVersionProductPostcheck(input)).toEqual({ kind: "not_found" });
    expect(mocks.policySkip).not.toHaveBeenCalled();
  });
  it("OFF persistence failure cannot fabricate a storage receipt", async () => {
    setF2ProductPostcheck(false);
    mocks.hero.mockResolvedValue(undefined);
  mocks.policySkip.mockResolvedValue({ status: "contention", logs: [] });
    expect(await runVersionProductPostcheck(input)).toEqual({ kind: "unavailable", code: "claim_unavailable" });
  });
  it.each(["busy", "settled"])("pure %s replay takes no lease/claim/browser/LR", async kind => {
    mocks.lookup.mockResolvedValue({ kind, runId: "winner", claimGeneration: 2, status: kind === "busy" ? "running" : "passed" });
    mocks.verdict.mockResolvedValue({ verdict: kind === "busy" ? "pending" : "passed" });
    await runVersionProductPostcheck(input);
    expect(mocks.acquire).not.toHaveBeenCalled(); expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.crawl).not.toHaveBeenCalled(); expect(mocks.begin).not.toHaveBeenCalled();
  });
  it("acquires, re-reads, claims, commits, and releases while HTTP stays outside the core", async () => {
    const result = await runVersionProductPostcheck(input);
    expect(result).toMatchObject({ kind: "result", result: { skipped: false, verificationRunId: "product1" } });
    expect(mocks.acquire.mock.invocationCallOrder[0]).toBeLessThan(mocks.claim.mock.invocationCallOrder[0]);
    expect(mocks.version.mock.invocationCallOrder.some(order => order > mocks.acquire.mock.invocationCallOrder[0] && order < mocks.claim.mock.invocationCallOrder[0])).toBe(true);
    expect(mocks.begin).toHaveBeenCalledWith(expect.objectContaining({ held, deadlineAt: expect.any(Number) }));
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ previewUrl: session.previewUrl }));
    expect(mocks.commit).toHaveBeenCalledWith(expect.objectContaining({ held, claim: expect.objectContaining({ runId: "product1" }) }));
    expect(mocks.release).toHaveBeenCalledWith("v1", "holder1");
  });
  it("held deterministic import policy cannot reach capture, reservation, critic or LR claim", async () => {
    const result = await runHeldVersionProductPostcheck({ ...input, held, deadlineAt: Date.now() + 280_000, liveReviewPolicy: "disabled" });
    expect(result).toMatchObject({ kind: "result", result: { skipped: false } });
    expect(mocks.begin).not.toHaveBeenCalled(); expect(mocks.finish).not.toHaveBeenCalled();
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ captureEnabled: false, liveReviewAllowed: false }));
    expect(mocks.commit).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ attestation: {
      previewSessionId: "ps1", lifecycleToken: "life1", filesRevision: "rev1" } }) }));
    expect(mocks.acquire).not.toHaveBeenCalled(); expect(mocks.release).not.toHaveBeenCalled();
  });
  it.each(["false", "throw"])("renew %s after crawl stops before paid review and canonical writes", async failure => {
    mocks.crawl.mockImplementation(async () => {
      if (failure === "false") mocks.renew.mockResolvedValue(false); else mocks.renew.mockRejectedValue(new Error("offline renewal"));
      return { ...clean };
    });
    const result = await runVersionProductPostcheck(input);
    expect(result).toMatchObject({ kind: "result", result: { skippedReason: "preview_superseded", attestation: null } });
    expect(mocks.finish).not.toHaveBeenCalled(); expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalled();
  });
  it.each(["revision", "session", "lifecycle", "mutation"])("target %s drift after crawl stops before critic/write", async failure => {
    mocks.crawl.mockImplementation(async () => {
      if (failure === "revision") mocks.version.mockResolvedValue({ ...version, files_revision: "rev2" });
      else mocks.session.mockResolvedValue({ ...session, ...(failure === "session" ? { previewSessionId: "ps2" } :
        failure === "lifecycle" ? { lifecycleToken: "life2" } : { mutationRevision: 3 }) });
      return { ...clean };
    });
    await runVersionProductPostcheck(input);
    expect(mocks.finish).not.toHaveBeenCalled(); expect(mocks.commit).not.toHaveBeenCalled();
  });
  it("denied atomic persistence never returns pass or release proof", async () => {
    mocks.commit.mockResolvedValue({ status: "superseded", logs: [] });
    expect(await runVersionProductPostcheck(input)).toMatchObject({ kind: "result", result: { skipped: true, attestation: null } });
  });
  it("persistence error is unavailable, never a successful result", async () => {
    mocks.commit.mockRejectedValue(new Error("rollback"));
    expect(await runVersionProductPostcheck(input)).toEqual({ kind: "unavailable", code: "claim_unavailable" });
    expect(mocks.release).toHaveBeenCalled();
  });
  it("late/exhausted deadline does not manufacture the old 8s crawl floor", async () => {
    const result = await runHeldVersionProductPostcheck({ ...input, held, deadlineAt: Date.now() + 10_001 });
    expect(result).toMatchObject({ kind: "result", result: { skipped: true } });
    expect(mocks.crawl).not.toHaveBeenCalled(); expect(mocks.finish).not.toHaveBeenCalled();
  });
  it("passes real remaining time, including persistence/release reserve, to crawl and critic", async () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    await runHeldVersionProductPostcheck({ ...input, held, deadlineAt: 280_000 });
    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 80_000 }));
    expect(mocks.begin).toHaveBeenCalledWith(expect.objectContaining({ deadlineAt: 270_000 }));
  });
  it("a critic error preserves deterministic blockers", async () => {
    mocks.crawl.mockResolvedValue({ ...clean, productBlocked: true, warnings: [{ code: "runtime_crash", message: "crash" }], warningCount: 1 });
    mocks.finish.mockRejectedValue(new Error("offline critic"));
    const result = await runVersionProductPostcheck(input);
    expect(result).toMatchObject({ kind: "result", result: { productBlocked: true, warningCount: 1 } });
  });
  it("expired/dead/missing lease prevents any new work", async () => {
    mocks.acquire.mockResolvedValue(null);
    expect(await runVersionProductPostcheck(input)).toEqual({ kind: "unavailable", code: "lease_unavailable" });
    expect(mocks.claim).not.toHaveBeenCalled(); expect(mocks.crawl).not.toHaveBeenCalled();
  });
});

// Leverans 4 §5 B: the rendered sketch receipt is saved beside the static one and never decides the version.
describe("rendered sketch receipt", () => {
  const SKETCH: SketchBuildReceiptV1 = {
    v: 1, preparation: { id: "prep:1", revision: 1, digest: "d".repeat(64) }, checked: true,
    parts: [
      { id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p3", kind: "capability", title: "Galleri", route: "/galleri", item: null, static: "marked", use: "file_only",
        deferredBecause: null, dossierId: "gallery-lightbox" },
    ],
    effects: [],
    functions: [
      { id: "gallery-lightbox", label: "Bildgalleri med lightbox", use: "file_only" },
      { id: "calcom-booking", label: "Bokning", use: "used" },
    ],
    pinned: [], sourcesDigest: null,
  };
  function withSketchMessage() {
    mocks.version.mockResolvedValue({ ...version, message_id: "result" });
    mocks.chat.mockResolvedValue({ id: "c1", messages: [
      { id: "result", chat_id: "c1", role: "assistant", ui_parts: [sketchReceiptPart(SKETCH)] },
    ] });
  }
  const sketchRender = [
    { id: "p1", render: "present", desktop: "present", mobile: "present", reachable: true },
    { id: "p3", render: "missing", desktop: "missing", mobile: "missing", reachable: true },
  ];

  it("asks the browser for the sketch's parts and saves what it saw on the version's message, bound to the checked files", async () => {
    withSketchMessage();
    mocks.crawl.mockResolvedValue({ ...clean, sketchRender });
    const response = await runVersionProductPostcheck(input);

    expect(mocks.crawl).toHaveBeenCalledWith(expect.objectContaining({ sketchRenderPlan: {
      // The clicked gallery's part is looked for with its images (pilot 2).
      parts: [{ id: "p1", route: "/", item: null }, { id: "p3", route: "/galleri", item: null, content: "images" }], routes: ["/", "/galleri"],
    } }));
    expect(mocks.replacePart).toHaveBeenCalledTimes(1);
    const [write] = mocks.replacePart.mock.calls[0];
    expect(write).toMatchObject({ chatId: "c1", versionId: "v1", messageId: "result", filesRevision: "rev1",
      part: { type: "sketch-render-receipt", v: 1, versionId: "v1", filesRevision: "rev1", checked: true, parts: sketchRender } });
    expect(write.keepIf).toBeUndefined();
    // The file-only gallery is missing on the page; booking needs the customer's account (a hard dossier in the catalogue).
    expect(write.part.functions).toEqual([
      { id: "gallery-lightbox", render: "missing", needsSetup: false },
      { id: "calcom-booking", render: "unverified", needsSetup: true },
    ]);
    // Report only: the missing part neither blocks nor warns.
    expect(response).toMatchObject({ kind: "result", result: { productBlocked: false, warnings: [] } });
  });

  it("saves «not checked on the page» when the browser could not run, without failing or blocking the version", async () => {
    withSketchMessage();
    mocks.crawl.mockResolvedValue({ ...clean, skipped: true, skippedReason: "playwright_unavailable", routesChecked: 0 });
    const response = await runVersionProductPostcheck(input);

    const [write] = mocks.replacePart.mock.calls[0];
    expect(write.part).toMatchObject({ checked: false, reason: "playwright_unavailable" });
    expect(write.part.parts.every(({ render }: { render: string }) => render === "unverified")).toBe(true);
    // A run that could not read the site never replaces one that did, for the same files.
    expect(write.keepIf).toEqual({ type: "sketch-render-receipt", filesRevision: "rev1", checked: true });
    expect(response).toMatchObject({ kind: "result", result: { skipped: true, productBlocked: false } });
    expect(mocks.commit.mock.calls[0][0].result.productBlocked).toBe(false);
  });

  it("keeps the stored result when the receipt cannot be written", async () => {
    withSketchMessage();
    mocks.crawl.mockResolvedValue({ ...clean, sketchRender });
    mocks.replacePart.mockRejectedValue(new Error("db down"));
    const response = await runVersionProductPostcheck(input);
    expect(response).toMatchObject({ kind: "result", result: { productBlocked: false,
      storageReceipt: { status: "stored", versionId: "v1", filesRevision: "rev1" } } });
  });

  it("writes nothing for a version that was not built from a sketch", async () => {
    await runVersionProductPostcheck(input);
    expect(mocks.crawl).toHaveBeenCalledWith(expect.not.objectContaining({ sketchRenderPlan: expect.anything() }));
    expect(mocks.replacePart).not.toHaveBeenCalled();
  });
});
