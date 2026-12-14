import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolvePostFinalizeServerVerifyDecision,
  shouldTriggerPostFinalizeServerVerify,
} from "@/lib/gen/stream/post-finalize-policies";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { VersionPostchecksInput } from "@/lib/gen/verify/server-verify/verify-run";
import type { VersionPreviewReceipt } from "@/lib/gen/preview/ensure-version-preview";
import { buildTurnSummaryReceipt, composePersistedAssistantContent } from "@/lib/gen/stream/turn-summary";
import { warnLog } from "@/lib/utils/debug";
import type { GenerationChargeHooks } from "@/lib/api/engine/chats/credits-handler";
const emitBusEvent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging/event-bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logging/event-bus")>();
  return { ...actual, emit: (input: Parameters<typeof actual.emit>[0]) => {
    emitBusEvent(input);
    return actual.emit(input);
  } };
});
import { runOwnEngineStreamPostFinalize } from "./generation-stream-post-finalize";

const createEngineVersionErrorLogsMock = vi.hoisted(() =>
  vi.fn<(payloads: unknown[]) => Promise<void>>(async () => undefined),
);
const isServerVerifyEligible = vi.hoisted(() => vi.fn());
const runVersionPostchecksMock = vi.hoisted(() => vi.fn(async (_input: unknown): Promise<unknown> => ({ kind: "stop", reason: "starting", retryable: true })));
const getChat = vi.hoisted(() => vi.fn());
const updateVersionPreviewUrl = vi.hoisted(() => vi.fn());
const parseCodeProjectMock = vi.hoisted(() =>
  vi.fn((_src: string) => ({ files: [] as Array<{ path: string; content: string }> })),
);
const shouldStartOwnEnginePreview = vi.hoisted(() => vi.fn(() => false));
const logPreviewLifecycleTelemetryMock = vi.hoisted(() => vi.fn());
const startPreviewSessionMock = vi.hoisted(() => vi.fn());
const isTier2PreviewConfigured = vi.hoisted(() => vi.fn(() => false));
const getPreviewHostBaseUrl = vi.hoisted(() => vi.fn<() => string | null>(() => null));
const devLogAppend = vi.hoisted(() => vi.fn());
const formatSSEEventMock = vi.hoisted(() =>
  vi.fn((event: string, payload: unknown) => JSON.stringify({ event, payload })),
);

vi.mock("@/lib/db/chat-repository-pg", () => ({
  getChat,
  updateVersionPreviewUrl,
}));

vi.mock("@/lib/db/services/version-errors", () => ({
  createEngineVersionErrorLogs: createEngineVersionErrorLogsMock,
}));

const recordPreviewRuntimeOutcomeForVersion = vi.hoisted(() =>
  vi.fn<(versionId: string, previewSuccess: boolean) => Promise<void>>(async () => undefined),
);

vi.mock("@/lib/db/services/generation-telemetry", () => ({
  recordPreviewRuntimeOutcomeForVersion,
}));

vi.mock("@/lib/db/client", () => ({
  db: new Proxy({}, { get() { return vi.fn(); } }),
  dbConfigured: true,
}));

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend,
  devLogFinalizeSite: vi.fn(),
}));

vi.mock("@/lib/gen/preview/should-start-preview", () => ({
  shouldStartOwnEnginePreview,
  // SAJ-61 c4: post-finalize-policies imports the build-breaking gate
  // via this module. Tests don't exercise the gate themselves so the
  // mock returns false (no gate firing), preserving existing semantics.
  hasBuildBreakingVerifierFindings: () => false,
  isBuildBreakingFinding: () => false,
}));

vi.mock("@/lib/gen/parser", () => ({
  parseCodeProject: (src: string) => parseCodeProjectMock(src),
}));

vi.mock("@/lib/gen/preview/lifecycle-telemetry", () => ({
  logPreviewLifecycleTelemetry: logPreviewLifecycleTelemetryMock,
}));

vi.mock("@/lib/gen/preview/preview-session", () => ({
  startPreviewSession: startPreviewSessionMock,
}));

const pollAndApplyPreviewReadinessOutcomeMock = vi.hoisted(() =>
  vi.fn(async () => null),
);

vi.mock("@/lib/gen/preview/readiness-stamp", () => ({
  pollAndApplyPreviewReadinessOutcome: pollAndApplyPreviewReadinessOutcomeMock,
}));

vi.mock("@/lib/gen/stream/shared-own-engine-helpers", () => ({
  getUnsignaledDetectedIntegrations: vi.fn(() => []),
}));

vi.mock("@/lib/gen/version-manager", () => ({
  parseCodeFilesFromFilesJson: vi.fn(() => []),
}));

vi.mock("@/lib/gen/preview/tier2-config", () => ({
  isTier2PreviewConfigured,
  getPreviewHostBaseUrl,
}));

vi.mock("@/lib/gen/verify/server-verify", () => ({
  runVersionPostchecks: runVersionPostchecksMock,
  isServerVerifyEligible,
  triggerServerVerification: vi.fn(),
  triggerBuildErrorRepair: vi.fn(() => Promise.resolve()),
}));

const afterMock = vi.hoisted(() => vi.fn((_pending: Promise<unknown>) => {}));

vi.mock("next/server", () => ({
  after: afterMock,
}));

vi.mock("@/lib/streaming", () => ({
  formatSSEEvent: formatSSEEventMock,
}));

vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  warnLog: vi.fn(),
  errorLog: vi.fn(),
}));

const finalized = {
  version: { id: "ver_1" },
  messageId: "msg_1",
  previewUrl: null,
  tier2PreviewUrl: null,
  filesJson: "[]",
  contentForVersion: "",
  preflight: {
    previewBlocked: false,
    verificationBlocked: false,
    previewBlockingReason: null,
    previewStart: {
      canStartPreview: true,
      primaryPreviewTarget: "preview",
      shimBlocked: false,
      requiresEnvConfig: false,
      hasCriticalInstallRisk: false,
      hasCriticalCodeFailure: false,
      compatibilityPreviewAllowed: false,
      issueCounts: {
        code_structure_failure: 0,
        dependency_install_failure: 0,
        env_config_missing: 0,
        shim_preview_failure: 0,
        non_blocking_quality_warning: 0,
      },
      blockingCategories: [],
    },
  },
  rejectedShrinks: [],
  rejectedStructural: [],
  crossFileStubs: [],
} as const;

const billingOrderBuildSpec: BuildSpec = {
  buildIntent: "website",
  generationMode: "init",
  changeScope: "redesign",
  scaffoldId: null,
  routePlanSummary: "prompt:one-page:/",
  stylePack: "brand-led",
  qualityTarget: "standard",
  stage: "design",
  verificationPolicy: "fast",
  contextPolicy: "light",
  referenceCategories: [],
  forbiddenPatterns: [],
  tokenBudgets: {
    scaffoldChars: 36_000,
    refsChars: 12_000,
    systemContextChars: 48_000,
  },
};

function storedPolicyForTest(): Parameters<NonNullable<NonNullable<VersionPostchecksInput["notifications"]>["policy"]>>[0] {
  return { stage: "design", verificationPolicy: "standard",
    serverVerify: { run: false, reason: "design_preview_skip_verify" },
    preview: { canStartPreview: true, hasBuildBreakingFindings: false },
    postChecks: { willRunQualityGate: true, qualityGatePlanned: true, materializeImages: false } };
}
function notifyCorePreview(overrides: Partial<VersionPreviewReceipt>) {
  const input = runVersionPostchecksMock.mock.calls.at(-1)?.[0] as VersionPostchecksInput;
  input.notifications?.previewReady?.({ versionId: input.versionId, filesRevision: "rev_1",
    previewUrl: "https://preview.example", previewSessionId: "ps_1", lifecycleToken: "life_1",
    previewMode: "dev_only", fidelityTier: 2, runtimeReady: false, startOutcome: "recreated",
    bookkeepingRequired: true, ...overrides });
}
beforeEach(() => {
  runVersionPostchecksMock.mockReset().mockResolvedValue({ kind: "stop", reason: "starting", retryable: true });
  afterMock.mockReset(); formatSSEEventMock.mockClear();
});
describe("runOwnEngineStreamPostFinalize (stream recovery)", () => {
  beforeEach(() => {
    getChat.mockReset();
    updateVersionPreviewUrl.mockReset();
    parseCodeProjectMock.mockReset();
    parseCodeProjectMock.mockImplementation(() => ({ files: [] }));
    shouldStartOwnEnginePreview.mockReset();
    shouldStartOwnEnginePreview.mockReturnValue(false);
    logPreviewLifecycleTelemetryMock.mockReset();
    startPreviewSessionMock.mockReset();
    isTier2PreviewConfigured.mockReset();
    isTier2PreviewConfigured.mockReturnValue(false);
    getPreviewHostBaseUrl.mockReset();
    getPreviewHostBaseUrl.mockReturnValue(null);
    updateVersionPreviewUrl.mockResolvedValue(true);
    formatSSEEventMock.mockClear();
  });

  it.each([
    { label: "ordinary generation", blocked: false, recovered: false, ourFault: false, eligible: true, waived: false },
    { label: "preview blocker", blocked: true, recovered: false, ourFault: false, eligible: false, waived: false },
    { label: "stream recovery", blocked: false, recovered: true, ourFault: false, eligible: false, waived: false },
    // Ägarbeslut 2026-12-12: the stream decides the waiver; post-finalize
    // forwards it for a recovered version and for a version saved after the
    // provider's stream stopped early, and leaves campaign eligibility alone.
    { label: "stream recovery after our fault", blocked: false, recovered: true, ourFault: true, eligible: false, waived: true },
    { label: "a done after an interrupted provider stream", blocked: false, recovered: false, ourFault: true, eligible: true, waived: true },
    { label: "a blocked done after an interrupted provider stream", blocked: true, recovered: false, ourFault: true, eligible: false, waived: true },
  ])("establishes durable billing before emitting done for $label", async ({ blocked, recovered, ourFault, eligible, waived }) => {
    vi.mocked(warnLog).mockClear();
    const onDoneEmitted = vi.fn();
    const commitCredits = vi.fn(async (_target?: unknown, hooks?: GenerationChargeHooks) => {
      expect(formatSSEEventMock.mock.calls.some(([event]) => event === "done")).toBe(false);
      expect(onDoneEmitted).not.toHaveBeenCalled();
      // The charge wrote a fresh marker with the waiver.
      hooks?.onStreamInterruptionWaiver?.(true);
    });

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: { ...finalized, preflight: { ...finalized.preflight, previewBlocked: blocked } } as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits,
      buildSpec: billingOrderBuildSpec,
      onDoneEmitted,
      recoveredAfterStreamAbort: recovered,
      interruptedByOurFault: ourFault,
    });

    expect(commitCredits).toHaveBeenCalledWith(
      {
        chatId: "chat_1",
        versionId: "ver_1",
        campaignGenerationEligible: eligible,
        ...(waived && { interruptedByOurFault: true }),
        // N2 on #2230: a recovered version that was not our fault closes its order.
        ...(recovered && !ourFault && { recoveredAfterStreamAbort: true }),
      },
      {
        onSettlementNotice: expect.any(Function),
        ...(waived && { onStreamInterruptionWaiver: expect.any(Function) }),
      },
    );
    expect(formatSSEEventMock.mock.calls.some(([event]) => event === "done")).toBe(true);
    expect(onDoneEmitted).toHaveBeenCalledTimes(1);
    // The waiver does not check completeness; one line per waived version
    // tells its kind, so the share of each can be measured.
    const waiverLines = vi.mocked(warnLog).mock.calls.filter(([, message]) => message === "Version waived after our fault");
    expect(waiverLines).toEqual(waived
      ? [["engine", "Version waived after our fault", {
          chatId: "chat_1",
          versionId: "ver_1",
          waiver: recovered ? "recovered_partial" : "saved_after_incomplete_stream",
          previewBlocked: blocked,
          repairOfExistingVersion: false,
        }]]
      : []);
  });

  // F07: finalize failed the version on preflight hard errors, so the order
  // has no delivered version; the commit records the rejection. A version our
  // own interruption waived is already free and gets no verdict.
  // A recovered version the stream failed (Avbryt, a cut answer) is not judged.
  it.each([
    { label: "an ordinary build", ourFault: false, recovered: false, verdict: true },
    { label: "a version our interruption waived", ourFault: true, recovered: false, verdict: false },
    { label: "a recovered version the stream failed", ourFault: false, recovered: true, verdict: false },
    { label: "a recovered version our interruption waived", ourFault: true, recovered: true, verdict: false },
  ])("passes the preflight rejection to the charge for $label", async ({ ourFault, recovered, verdict }) => {
    const commitCredits = vi.fn(async () => undefined);
    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: { ...finalized, version: { ...finalized.version, verification_state: "failed" } } as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits,
      buildSpec: billingOrderBuildSpec,
      interruptedByOurFault: ourFault,
      recoveredAfterStreamAbort: recovered,
    });
    const [target] = commitCredits.mock.calls[0] as unknown as [Record<string, unknown>];
    if (verdict) expect(target).toMatchObject({ versionId: "ver_1", qualityGateVerdict: "rejected" });
    else expect(target).not.toHaveProperty("qualityGateVerdict");
    // N2 on #2230: only the recovered version that was not our fault closes its order.
    if (recovered && !ourFault) expect(target).toMatchObject({ recoveredAfterStreamAbort: true });
    else expect(target).not.toHaveProperty("recoveredAfterStreamAbort");
  });

  it("passes no verdict for a version finalize did not fail", async () => {
    const commitCredits = vi.fn(async () => undefined);
    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits,
      buildSpec: billingOrderBuildSpec,
    });
    const [target] = commitCredits.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(target).not.toHaveProperty("qualityGateVerdict");
  });

  // Granskningsfynd på #2201: a repair in place of a version that already has
  // a marker, and a campaign marker, get no waiver, so they get no line.
  it.each([
    { label: "a repair in place of a version with a marker", repairPassIndex: 1 },
    { label: "a campaign marker", repairPassIndex: 0 },
  ])("writes no waiver line when the charge wrote no waiver: $label", async ({ repairPassIndex }) => {
    vi.mocked(warnLog).mockClear();
    const commitCredits = vi.fn(async (_target?: unknown, hooks?: GenerationChargeHooks) => {
      hooks?.onStreamInterruptionWaiver?.(false);
    });

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits,
      buildSpec: billingOrderBuildSpec,
      interruptedByOurFault: true,
      repairPassIndex,
    });

    expect(commitCredits).toHaveBeenCalledOnce();
    expect(vi.mocked(warnLog).mock.calls.filter(([, message]) => message === "Version waived after our fault")).toEqual([]);
  });

  it("H03: carries the settlement's balance notice on done, and omits it when there is none", async () => {
    const notice = {
      balance: -10,
      writtenOffCredits: 8,
      message: "Bygget kostade mer än saldot räckte till. Saldot är nu -10 credits och 8 credits har skrivits av. Fyll på innan nästa bygge.",
    };
    const run = (commitCredits: Parameters<typeof runOwnEngineStreamPostFinalize>[0]["commitCredits"]) =>
      runOwnEngineStreamPostFinalize({
        sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
        chatId: "chat_1",
        finalized: finalized as never,
        accumulatedContent: "prefix",
        toolSignaledProviders: new Set(),
        engineStartedAt: Date.now(),
        requestDeadlineEpochMs: 1_700_000_900_000,
        commitCredits,
        buildSpec: billingOrderBuildSpec,
      });
    const donePayload = () =>
      formatSSEEventMock.mock.calls.filter(([event]) => event === "done").at(-1)?.[1] as
        | Record<string, unknown>
        | undefined;

    await run(async (_target, hooks) => {
      hooks?.onSettlementNotice?.(notice);
    });
    expect(donePayload()).toMatchObject({ versionId: "ver_1", creditNotice: notice });

    formatSSEEventMock.mockClear();
    await run(async () => {});
    expect(donePayload()).toBeDefined();
    expect(donePayload()).not.toHaveProperty("creditNotice");
  });

  it("L4 PR G: carries the saved sketch receipt on done, and omits it when the version has none", async () => {
    const sketchReceipt = { type: "sketch-build-receipt", receipt: { v: 1 } };
    const run = (extra: Record<string, unknown>) =>
      runOwnEngineStreamPostFinalize({
        sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
        chatId: "chat_1",
        finalized: { ...finalized, ...extra } as never,
        accumulatedContent: "prefix",
        toolSignaledProviders: new Set(),
        engineStartedAt: Date.now(),
        requestDeadlineEpochMs: 1_700_000_900_000,
        commitCredits: async () => {},
        buildSpec: billingOrderBuildSpec,
      });
    const donePayload = () =>
      formatSSEEventMock.mock.calls.filter(([event]) => event === "done").at(-1)?.[1] as
        | Record<string, unknown>
        | undefined;

    await run({ sketchReceipt });
    expect(donePayload()).toMatchObject({ versionId: "ver_1", sketchReceipt });

    formatSSEEventMock.mockClear();
    await run({});
    expect(donePayload()).toBeDefined();
    expect(donePayload()).not.toHaveProperty("sketchReceipt");
  });

  it("does not emit done when the durable billing marker cannot be established", async () => {
    const onDoneEmitted = vi.fn();
    await expect(
      runOwnEngineStreamPostFinalize({
        sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
        chatId: "chat_1",
        finalized: finalized as never,
        accumulatedContent: "prefix",
        toolSignaledProviders: new Set(),
        engineStartedAt: Date.now(),
        requestDeadlineEpochMs: 1_700_000_900_000,
        commitCredits: async () => {
          throw new Error("marker unavailable");
        },
        buildSpec: billingOrderBuildSpec,
        onDoneEmitted,
      }),
    ).rejects.toThrow("marker unavailable");

    expect(formatSSEEventMock.mock.calls.some(([event]) => event === "done")).toBe(false);
    expect(onDoneEmitted).not.toHaveBeenCalled();
  });

  it("streams the same pending verifier notice as persistence before done", async () => {
    const explanation = "Jag har byggt en landningssida med hero och tjänster för Acme.";
    const detail = "Headerlänken till priser saknar fortfarande mål.";
    const rebuilt = '```tsx file="app/page.tsx"\nexport default function Page() { return null; }\n```';
    const message = composePersistedAssistantContent({
      rawContent: `${explanation}\n\n${rebuilt}`,
      rebuiltContent: rebuilt,
      ...buildTurnSummaryReceipt({
        generationMode: "init",
        files: [{ path: "app/page.tsx", content: "export default function Page() { return null; }" }],
        unresolvedFindings: [{ id: "navigation-placeholder-actions", detail }],
      }),
    });

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: { ...finalized, turnSummary: message.turnSummary } as never,
      accumulatedContent: explanation,
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: billingOrderBuildSpec,
    });

    const events = formatSSEEventMock.mock.calls;
    const index = events.findIndex(([name]) => name === "turn-summary");
    expect(index).toBeGreaterThanOrEqual(0);
    expect(events[index]).toEqual(["turn-summary", { text: message.turnSummary }]);
    expect(index).toBeLessThan(events.findIndex(([name]) => name === "done"));
    expect(message.turnSummary).toContain(detail);
    expect(message.turnSummary).not.toContain(explanation);
    expect(message.content.trimEnd().endsWith(message.turnSummary as string)).toBe(true);
  });

  it("parses accumulatedContent when recovery flag is set and saved files are empty", async () => {
    const marker = "RECOVERY_PARSE_MARKER";
    parseCodeProjectMock.mockImplementation((src: string) =>
      src.includes(marker)
        ? { files: [{ path: "app/page.tsx", content: "export default function Page(){return null}" }] }
        : { files: [] },
    );

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: `prefix ${marker}`,
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "fast",
        contextPolicy: "light",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
      },
      recoveredAfterStreamAbort: true,
    });

    expect(parseCodeProjectMock.mock.calls.some((c) => String(c[0]).includes(marker))).toBe(true);
  });

  it("logs structured tier-2 preview readiness telemetry with policy context", async () => {
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(true);
    getPreviewHostBaseUrl.mockReturnValue("https://vm-fly-jakem.fly.dev");
    getChat.mockResolvedValue({ project_id: "proj_1" });
    startPreviewSessionMock.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example",
        previewSessionId: "ps_1",
        previewMode: "dev_only",
        fidelityTier: 2,
        startOutcome: "recreated",
        // Fresh/recreated boot: only QUEUED — telemetry must say
        // `preview_url_handoff`, never the runtime-up `preview_ready` (M#pv1).
        runtimeReady: false,
        tier2Meta: { tier2Provider: "preview_host" },
      },
    });

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now() - 250,
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "premium",
        stage: "integrations",
        verificationPolicy: "standard",
        contextPolicy: "heavy",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 80_000,
          refsChars: 40_000,
          systemContextChars: 160_000,
        },
      },
    });

    // Runtime start/readback/persistence are proven at the actual core and preview owner.
    notifyCorePreview({ runtimeReady: false, startOutcome: "recreated" });
    expect(runVersionPostchecksMock).toHaveBeenCalledWith(expect.objectContaining({
      chatId: "chat_1", versionId: "ver_1", entry: "initial", deadlineEpochMs: 1_700_000_900_000,
    }));
    expect(startPreviewSessionMock).not.toHaveBeenCalled();
    // Queued boot (runtimeReady:false) → the URL handoff is logged under the
    // honest `preview_url_handoff` kind; the runtime-up `preview_ready` event
    // must NOT be written for a boot that is only queued (M#pv1, PR #377 r4).
    expect(logPreviewLifecycleTelemetryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "preview_url_handoff",
        chatId: "chat_1",
        versionId: "ver_1",
        previewSessionId: "ps_1",
        previewMode: "dev_only",
        fidelityTier: 2,
        lifecycleStage: "integrations",
        verificationPolicy: "standard",
        startOutcome: "recreated",
        msSinceEngineStart: expect.any(Number),
      }),
    );
    expect(logPreviewLifecycleTelemetryMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "preview_ready" }),
    );
    expect(updateVersionPreviewUrl).not.toHaveBeenCalled();
  });

  it("logs preview_ready (runtime-up) and runtimeConfirmed:true SSE only for a resume-verified session", async () => {
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(true);
    getChat.mockResolvedValue({ project_id: "proj_1" });
    startPreviewSessionMock.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example",
        previewSessionId: "ps_1",
        previewMode: "dev_only",
        fidelityTier: 2,
        startOutcome: "resumed",
        runtimeReady: true,
        tier2Meta: { tier2Provider: "preview_host" },
      },
    });

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "followUp",
        changeScope: "copy",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "light",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
      },
    });
    notifyCorePreview({ runtimeReady: true, startOutcome: "resumed" });

    expect(logPreviewLifecycleTelemetryMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "preview_ready", versionId: "ver_1" }),
    );
    expect(logPreviewLifecycleTelemetryMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "preview_url_handoff" }),
    );
    // The SSE carries the honest boot state either way.
    expect(formatSSEEventMock).toHaveBeenCalledWith(
      "preview-ready",
      expect.objectContaining({ runtimeConfirmed: true }),
    );
  });

  it("emits the preview-ready SSE with runtimeConfirmed:false for a queued boot (URL handoff preserved)", async () => {
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(true);
    getChat.mockResolvedValue({ project_id: "proj_1" });
    startPreviewSessionMock.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example",
        previewSessionId: "ps_1",
        previewMode: "dev_only",
        fidelityTier: 2,
        startOutcome: "recreated",
        runtimeReady: false,
        tier2Meta: { tier2Provider: "preview_host" },
      },
    });

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "followUp",
        changeScope: "copy",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "light",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
      },
    });
    notifyCorePreview({ runtimeReady: false });

    // The client's URL handoff must survive: the SSE is still emitted with
    // the previewUrl — only the honest boot-state flag differs.
    expect(formatSSEEventMock).toHaveBeenCalledWith(
      "preview-ready",
      expect.objectContaining({
        previewUrl: "https://preview.example",
        runtimeConfirmed: false,
      }),
    );
  });

  // Regression (prod chat 4314362f, 2026-07-02): the previewUrl persist used
  // to be fire-and-forget, and on serverless the function froze right after
  // the stream closed — the un-awaited UPDATE died and the version row kept
  // `preview_url = NULL` despite a successful preview-ready. The write must
  // complete before runOwnEngineStreamPostFinalize resolves.
  it("tracks server completion until fenced persistence settles (actual persist await is proven in core tests)", async () => {
    let finish!: () => void; let persisted = false;
    runVersionPostchecksMock.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => { persisted = true; resolve({ kind: "stop", reason: "starting", retryable: true }); };
    }));
    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} }, chatId: "chat_1", finalized: finalized as never,
      accumulatedContent: "prefix", toolSignaledProviders: new Set(), engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000, commitCredits: async () => {}, buildSpec: billingOrderBuildSpec,
    });
    expect(persisted).toBe(false);
    const pending = afterMock.mock.calls[0][0]; let done = false;
    void pending.then(() => { done = true; });
    await Promise.resolve(); expect(done).toBe(false);
    finish(); await pending;
    expect(persisted).toBe(true); expect(done).toBe(true);
    expect(updateVersionPreviewUrl).not.toHaveBeenCalled();
  });
  it("does not throw when previewUrl persistence fails", async () => {
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(true);
    getChat.mockResolvedValue({ project_id: "proj_1" });
    startPreviewSessionMock.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example",
        previewSessionId: "ps_1",
        previewMode: "dev_only",
        fidelityTier: 2,
        startOutcome: "resumed",
        tier2Meta: { tier2Provider: "preview_host" },
      },
    });
    updateVersionPreviewUrl.mockRejectedValue(new Error("db down"));

    runVersionPostchecksMock.mockResolvedValueOnce({ kind: "stop", reason: "preview_persist_failed", retryable: true });
    await expect(
      runOwnEngineStreamPostFinalize({
        sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
        chatId: "chat_1",
        finalized: finalized as never,
        accumulatedContent: "prefix",
        toolSignaledProviders: new Set(),
        engineStartedAt: Date.now(),
        requestDeadlineEpochMs: 1_700_000_900_000,
        commitCredits: async () => {},
        buildSpec: {
          buildIntent: "website",
          generationMode: "followUp",
          changeScope: "copy",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "light",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
        },
      }),
    ).resolves.toBeUndefined();
    await expect(afterMock.mock.calls[0][0]).resolves.toMatchObject({ kind: "stop", reason: "preview_persist_failed" });
    expect(updateVersionPreviewUrl).not.toHaveBeenCalled();
  });

  it("F2-mute layer 4: drops detected-integrations SSE in fidelity2 (design)", async () => {
    const helpers = await import("@/lib/gen/stream/shared-own-engine-helpers");
    const mockedDetect = vi.mocked(helpers.getUnsignaledDetectedIntegrations);
    mockedDetect.mockReturnValueOnce([
      {
        key: "stripe",
        name: "Stripe",
        provider: "stripe",
        intent: "env_vars",
        envVars: ["STRIPE_SECRET_KEY"],
        status: "Kräver konfiguration",
      },
    ]);
    const enqueued: string[] = [];
    const safeEnqueue = (data: Uint8Array) => {
      enqueued.push(new TextDecoder().decode(data));
    };

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "import Stripe from 'stripe'",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
    });

    expect(formatSSEEventMock).not.toHaveBeenCalledWith(
      "integration",
      expect.anything(),
    );
    expect(devLogAppend).not.toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({ type: "engine.integration_signals" }),
    );
  });

  it("F2-mute layer 4: emits detected-integrations SSE in fidelity3 (integrations)", async () => {
    const helpers = await import("@/lib/gen/stream/shared-own-engine-helpers");
    const mockedDetect = vi.mocked(helpers.getUnsignaledDetectedIntegrations);
    mockedDetect.mockReturnValueOnce([
      {
        key: "stripe",
        name: "Stripe",
        provider: "stripe",
        intent: "env_vars",
        envVars: ["STRIPE_SECRET_KEY"],
        status: "Kräver konfiguration",
      },
    ]);

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "import Stripe from 'stripe'",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "premium",
        stage: "integrations",
        verificationPolicy: "standard",
        contextPolicy: "heavy",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 80_000,
          refsChars: 40_000,
          systemContextChars: 160_000,
        },
      },
    });

    expect(formatSSEEventMock).toHaveBeenCalledWith(
      "integration",
      expect.objectContaining({
        items: expect.arrayContaining([expect.objectContaining({ key: "stripe" })]),
      }),
    );
    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({
        type: "engine.integration_signals",
        integrations: ["stripe"],
      }),
    );
  });

  it("emits done with previewPending + previewUrlHint, but no previewUrl", async () => {
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(false);
    getPreviewHostBaseUrl.mockReturnValue("https://vm-fly-jakem.fly.dev");

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
    });

    expect(formatSSEEventMock).toHaveBeenCalledWith(
      "done",
      expect.objectContaining({
        chatId: "chat_1",
        versionId: "ver_1",
        previewUrl: null,
        shimPreviewUrl: null,
        previewPending: true,
        previewUrlHint: "https://vm-fly-jakem.fly.dev/chat_1",
      }),
    );
  });

  // U#77: a preview-host base URL with a path prefix (e.g. a reverse-proxy
  // mount at /preview/) must keep that prefix — the chatId is appended to the
  // existing path, not to the bare origin. A trailing slash is normalized and
  // query/hash are stripped so the hint is a clean per-chat URL.
  it("preserves the preview-host base path (prefix) in previewUrlHint (U#77)", async () => {
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(false);
    getPreviewHostBaseUrl.mockReturnValue("https://host.example/prefix/?token=abc#frag");

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
    });

    expect(formatSSEEventMock).toHaveBeenCalledWith(
      "done",
      expect.objectContaining({
        chatId: "chat_1",
        versionId: "ver_1",
        previewUrl: null,
        shimPreviewUrl: null,
        previewPending: true,
        previewUrlHint: "https://host.example/prefix/chat_1",
      }),
    );
  });

  // plan-02 / STATUS-02: cross-file-import-checker stubs (run-2 in
  // STATUS-01 — coffee-cup-3d.tsx → ./coffee-cup-scene auto-stubbed).
  // Pre-fix the user saw a green "Promoted" badge with no signal that
  // the 3D component was a hollow shell. Now each stub lands as a
  // `warning`-level row in `engine_version_error_logs` under category
  // `merge:cross-file-stub` and surfaces in `VersionDiagnosticsDialog`.
  it("emits warning-level diagnostic row per cross-file-import-checker stub", async () => {
    createEngineVersionErrorLogsMock.mockReset();
    createEngineVersionErrorLogsMock.mockResolvedValue(undefined);
    const finalizedWithStubs = {
      ...finalized,
      crossFileStubs: [
        {
          sourceFile: "components/coffee-cup-3d.tsx",
          missingImport: "./coffee-cup-scene",
          stubFile: "components/coffee-cup-scene.tsx",
        },
        {
          sourceFile: "components/feature-grid.tsx",
          missingImport: "./feature-card",
          stubFile: "components/feature-card.tsx",
        },
      ],
    };

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalizedWithStubs as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "fast",
        contextPolicy: "light",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
      },
      repairPassIndex: 0,
    });

    expect(createEngineVersionErrorLogsMock).toHaveBeenCalledTimes(1);
    const firstCall = createEngineVersionErrorLogsMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const payloads = firstCall![0] as unknown as Array<{
      chatId: string;
      versionId: string;
      level: string;
      category: string;
      message: string;
      meta: Record<string, unknown>;
    }>;
    expect(payloads).toHaveLength(3);
    expect(payloads[0].level).toBe("warning");
    expect(payloads[0].category).toBe("merge:cross-file-stub");
    expect(payloads[0].message).toContain("./coffee-cup-scene");
    expect(payloads[0].message).toContain("components/coffee-cup-3d.tsx");
    expect(payloads[0].meta).toMatchObject({
      sourceFile: "components/coffee-cup-3d.tsx",
      missingImport: "./coffee-cup-scene",
      stubFile: "components/coffee-cup-scene.tsx",
      repairPassIndex: 0,
    });
    expect(payloads[1].meta).toMatchObject({
      sourceFile: "components/feature-grid.tsx",
      missingImport: "./feature-card",
    });
    expect(payloads[2].category).toBe("merge:cross-file-stub-3d-capability");
    expect(payloads[2].message).toContain("3D-fil stubbed utan visual-3d capability");
    expect(payloads[2].meta).toMatchObject({
      sourceFile: "components/coffee-cup-3d.tsx",
      missingImport: "./coffee-cup-scene",
      requestedCapabilities: [],
    });

    // The same stub list is also surfaced on the `done` SSE so the
    // builder-shell can render a "1 fil saknades och stubbades" hint
    // before the diagnostics dialog is opened.
    expect(formatSSEEventMock).toHaveBeenCalledWith(
      "done",
      expect.objectContaining({
        crossFileStubs: expect.arrayContaining([
          expect.objectContaining({ missingImport: "./coffee-cup-scene" }),
        ]),
      }),
    );
  });

  it("skips extra 3d capability warning when visual-3d is already requested", async () => {
    createEngineVersionErrorLogsMock.mockReset();
    createEngineVersionErrorLogsMock.mockResolvedValue(undefined);
    const finalizedWithStubs = {
      ...finalized,
      requestedCapabilities: ["visual-3d"],
      crossFileStubs: [
        {
          sourceFile: "components/coffee-cup-3d.tsx",
          missingImport: "./coffee-cup-scene",
          stubFile: "components/coffee-cup-scene.tsx",
        },
      ],
    };

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalizedWithStubs as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "fast",
        contextPolicy: "light",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
      },
      repairPassIndex: 0,
    });

    expect(createEngineVersionErrorLogsMock).toHaveBeenCalledTimes(1);
    const payloads = createEngineVersionErrorLogsMock.mock.calls[0]?.[0] as Array<{
      category: string;
    }>;
    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.category).toBe("merge:cross-file-stub");
  });

  it("emits rewire diagnostics without saying a stub was created", async () => {
    createEngineVersionErrorLogsMock.mockReset();
    createEngineVersionErrorLogsMock.mockResolvedValue(undefined);
    const finalizedWithRewire = {
      ...finalized,
      crossFileStubs: [
        {
          sourceFile: "components/flying-drum-overlay.tsx",
          missingImport: "@/components/three-canvas",
          stubFile: "components/three-canvas-shell",
          rewireTarget: "components/three-canvas-shell",
          rewireImportSpec: "@/components/three-canvas-shell",
        },
      ],
    };

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalizedWithRewire as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "fast",
        contextPolicy: "light",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
      },
      repairPassIndex: 0,
    });

    expect(createEngineVersionErrorLogsMock).toHaveBeenCalledTimes(1);
    const payloads = createEngineVersionErrorLogsMock.mock.calls[0]?.[0] as Array<{
      category: string;
      message: string;
      meta: Record<string, unknown>;
    }>;
    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.category).toBe("merge:cross-file-rewire");
    expect(payloads[0]?.message).toContain("pekades om");
    expect(payloads[0]?.message).not.toContain("auto-stubbade");
    expect(payloads[0]?.meta).toMatchObject({
      rewireTarget: "components/three-canvas-shell",
      rewireImportSpec: "@/components/three-canvas-shell",
      stubFile: "components/three-canvas-shell",
    });
  });

  it("does not emit warning rows when there are no cross-file stubs", async () => {
    createEngineVersionErrorLogsMock.mockReset();
    createEngineVersionErrorLogsMock.mockResolvedValue(undefined);

    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "fast",
        contextPolicy: "light",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
      },
    });

    expect(createEngineVersionErrorLogsMock).not.toHaveBeenCalled();
  });
});

describe("shouldTriggerPostFinalizeServerVerify", () => {
  beforeEach(() => {
    isServerVerifyEligible.mockReset();
    isServerVerifyEligible.mockReturnValue(true);
    devLogAppend.mockReset();
  });

  it("skips background verify for fast follow-up policy", () => {
    expect(
      shouldTriggerPostFinalizeServerVerify({
        buildSpec: {
          buildIntent: "website",
          generationMode: "followUp",
          changeScope: "copy",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "fast",
          contextPolicy: "light",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
        },
        finalized: finalized as never,
      }),
    ).toBe(false);
  });

  it("allows verify when stage is fidelity3 (F3 lifecycle stage)", () => {
    expect(
      shouldTriggerPostFinalizeServerVerify({
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "premium",
          stage: "integrations",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 48_000,
            refsChars: 24_000,
            systemContextChars: 96_000,
          },
        },
        finalized: finalized as never,
      }),
    ).toBe(true);
  });

  it("allows verify on repair pass even when F2 lifecycle would normally skip", () => {
    expect(
      shouldTriggerPostFinalizeServerVerify({
        buildSpec: {
          buildIntent: "website",
          generationMode: "followUp",
          changeScope: "copy",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "light",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
        },
        finalized: finalized as never,
        repairPassIndex: 1,
      }),
    ).toBe(true);
  });

  it("skips verify for clean fidelity2 init even when preview reports non-blocking warnings", () => {
    const finalizedWithWarnings = {
      ...finalized,
      preflight: {
        ...finalized.preflight,
        issueCount: 1,
        errorCount: 0,
        warningCount: 1,
        previewStart: {
          ...finalized.preflight.previewStart,
          issueCounts: {
            ...finalized.preflight.previewStart.issueCounts,
            non_blocking_quality_warning: 2,
          },
        },
      },
    };
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 48_000,
            refsChars: 24_000,
            systemContextChars: 96_000,
          },
        },
        finalized: finalizedWithWarnings as never,
      }),
    ).toEqual({
      run: false,
      reason: "design_preview_skip_verify",
    });
  });

  it("still runs verify for clean fidelity3 init flows", () => {
    const finalizedClean = {
      ...finalized,
      preflight: {
        ...finalized.preflight,
        issueCount: 0,
        errorCount: 0,
        warningCount: 0,
      },
    };
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "premium",
          stage: "integrations",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 48_000,
            refsChars: 24_000,
            systemContextChars: 96_000,
          },
        },
        finalized: finalizedClean as never,
      }),
    ).toEqual({
      run: true,
      reason: "policy_match",
    });
  });

  it("skips low-risk standard website flows when nothing indicates extra verify value", () => {
    expect(
      shouldTriggerPostFinalizeServerVerify({
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 48_000,
            refsChars: 24_000,
            systemContextChars: 96_000,
          },
        },
        finalized: finalized as never,
      }),
    ).toBe(false);
  });

  it("reports why background verify is skipped for low-risk standard flows", () => {
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 48_000,
            refsChars: 24_000,
            systemContextChars: 96_000,
          },
        },
        finalized: finalized as never,
      }),
    ).toEqual({
      run: false,
      reason: "design_preview_skip_verify",
    });
  });

  it("runs diagnostic-only server-verify for an F2 design init when verification is blocked (WP2 build-breaking path)", () => {
    // WP2: in F2 a build-breaking verifier finding is the only thing that sets
    // `verificationBlocked: true` (product-quality findings stay advisory in
    // runner.ts). When it IS set, the design-preview fast-skip must not apply —
    // we still run server-verify in diagnostic-only mode so the render-dead
    // code is surfaced (never green when dead), without auto-promoting.
    const finalizedBlocked = {
      ...finalized,
      preflight: {
        ...finalized.preflight,
        verificationBlocked: true,
      },
    };
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 48_000,
            refsChars: 24_000,
            systemContextChars: 96_000,
          },
        },
        finalized: finalizedBlocked as never,
      }),
    ).toEqual({
      run: true,
      reason: "diagnostic_only_verification_blocked",
      diagnosticOnly: true,
    });
  });

  // M#vlane1 — single verify-lane per F2 version. Before this fix an F2
  // follow-up scheduled a second server-owned verify lane whenever preview
  // reported non-blocking warnings, racing the client quality-gate lane on the
  // same version row (prod double-lease/promote-timeout incident 2026-07-13).
  it("skips background verify for a clean fidelity2 FOLLOW-UP (client lane owns F2)", () => {
    const finalizedCleanFollowUp = {
      ...finalized,
      preflight: {
        ...finalized.preflight,
        errorCount: 0,
      },
    };
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "followUp",
          changeScope: "copy",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "light",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
        },
        finalized: finalizedCleanFollowUp as never,
      }),
    ).toEqual({
      run: false,
      reason: "design_preview_skip_verify",
    });
  });

  it("skips background verify for a fidelity2 FOLLOW-UP with only advisory warnings (prod incident 2026-07-13 core regression)", () => {
    const finalizedAdvisoryFollowUp = {
      ...finalized,
      preflight: {
        ...finalized.preflight,
        errorCount: 0,
        previewStart: {
          ...finalized.preflight.previewStart,
          issueCounts: {
            ...finalized.preflight.previewStart.issueCounts,
            non_blocking_quality_warning: 2,
          },
        },
      },
    };
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "followUp",
          changeScope: "copy",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "light",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
        },
        finalized: finalizedAdvisoryFollowUp as never,
      }),
    ).toEqual({
      run: false,
      reason: "design_preview_skip_verify",
    });
  });

  it("runs diagnostic-only server-verify for a fidelity2 FOLLOW-UP when verification is blocked (unchanged)", () => {
    const finalizedBlockedFollowUp = {
      ...finalized,
      preflight: {
        ...finalized.preflight,
        verificationBlocked: true,
      },
    };
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "followUp",
          changeScope: "copy",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "light",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
        },
        finalized: finalizedBlockedFollowUp as never,
      }),
    ).toEqual({
      run: true,
      reason: "diagnostic_only_verification_blocked",
      diagnosticOnly: true,
    });
  });

  it("still runs background verify for a fidelity2 FOLLOW-UP repair pass (repair lane unchanged)", () => {
    expect(
      resolvePostFinalizeServerVerifyDecision({
        buildSpec: {
          buildIntent: "website",
          generationMode: "followUp",
          changeScope: "copy",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "light",
          referenceCategories: [],
          forbiddenPatterns: [],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
        },
        finalized: finalized as never,
        repairPassIndex: 1,
      }),
    ).toEqual({
      run: true,
      reason: "policy_match",
    });
  });
});

describe("runOwnEngineStreamPostFinalize server verify policy logging", () => {
  beforeEach(() => {
    devLogAppend.mockReset();
    isServerVerifyEligible.mockReset();
    isServerVerifyEligible.mockReturnValue(true);
  });

  it("logs when background verify is skipped for a low-risk standard flow", async () => {
    runVersionPostchecksMock.mockImplementationOnce(async input => {
      (input as VersionPostchecksInput).notifications?.policy?.(storedPolicyForTest());
      return { kind: "stop", reason: "starting", retryable: true };
    });
    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: [],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
    });

    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({
        type: "server-verify.policy",
        run: false,
        reason: "design_preview_skip_verify",
        verificationPolicy: "design_preview_skip_verify",
      }),
    );
  });
});

// M#pv1 (honest preview_success): the confirmed preview RUNTIME outcome is
// stamped onto the telemetry row. `true` only on a runtime-ready receipt
// (resume-verified `running:true`); `false` on a session-start failure; and a
// freshly-QUEUED boot stays PENDING (no stamp) instead of a premature green.
describe("runOwnEngineStreamPostFinalize preview_success runtime outcome (M#pv1)", () => {
  const previewBuildSpec = {
    buildIntent: "website",
    generationMode: "init",
    changeScope: "redesign",
    scaffoldId: null,
    routePlanSummary: "prompt:one-page:/",
    stylePack: "brand-led",
    qualityTarget: "standard",
    stage: "design",
    verificationPolicy: "standard",
    contextPolicy: "normal",
    referenceCategories: [],
    forbiddenPatterns: [],
    tokenBudgets: {
      scaffoldChars: 48_000,
      refsChars: 24_000,
      systemContextChars: 96_000,
    },
  } as const;

  async function runPreview() {
    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: previewBuildSpec as never,
    });
  }

  beforeEach(() => {
    recordPreviewRuntimeOutcomeForVersion.mockClear();
    updateVersionPreviewUrl.mockReset();
    updateVersionPreviewUrl.mockResolvedValue(true);
    getChat.mockReset();
    getChat.mockResolvedValue({ project_id: "proj_1" });
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(true);
    startPreviewSessionMock.mockReset();
  });

  it("forwards confirmed runtime true without a duplicate wrapper stamp (actual core/helper stamping is retained)", async () => {
    await runPreview();
    notifyCorePreview({ runtimeReady: true, startOutcome: "resumed" });
    expect(formatSSEEventMock).toHaveBeenCalledWith("preview-ready", expect.objectContaining({ runtimeConfirmed: true }));
    expect(recordPreviewRuntimeOutcomeForVersion).not.toHaveBeenCalled();
  });
  it("leaves preview_success PENDING (no stamp) for a freshly-queued boot", async () => {
    startPreviewSessionMock.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example",
        previewSessionId: "ps_1",
        previewMode: "dev_only",
        fidelityTier: 2,
        startOutcome: "recreated",
        runtimeReady: false,
        tier2Meta: { tier2Provider: "preview_host" },
      },
    });

    await runPreview();
    notifyCorePreview({ runtimeReady: false });

    // No runtime-ready receipt yet → must NOT claim success (or failure).
    expect(formatSSEEventMock).toHaveBeenCalledWith("preview-ready", expect.objectContaining({ runtimeConfirmed: false }));
    expect(recordPreviewRuntimeOutcomeForVersion).not.toHaveBeenCalled();
  });

  it("forwards build failure without a shadow wrapper telemetry writer (actual held core stamps false)", async () => {
    await runPreview();
    const error = { stage: "preview-start" as const, message: "preview failed" };
    (runVersionPostchecksMock.mock.calls[0][0] as VersionPostchecksInput).notifications?.buildError?.(error);
    expect(formatSSEEventMock).toHaveBeenCalledWith("build-error", error);
    expect(recordPreviewRuntimeOutcomeForVersion).not.toHaveBeenCalled();
  });
  it("registers ONE tracked core promise and no detached readiness callback (actual late readiness is awaited in core)", async () => {
    await runPreview();
    expect(afterMock).toHaveBeenCalledTimes(1);
    expect(afterMock.mock.calls[0][0]).toBeInstanceOf(Promise);
    expect(afterMock.mock.calls.some(([pending]) => typeof pending === "function")).toBe(false);
    expect(pollAndApplyPreviewReadinessOutcomeMock).not.toHaveBeenCalled();
    await expect(afterMock.mock.calls[0][0]).resolves.toMatchObject({ kind: "stop", reason: "starting" });
  });
  it("does not start the readiness poll when after() throws", async () => {
    afterMock.mockReset();
    afterMock.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope");
    });
    pollAndApplyPreviewReadinessOutcomeMock.mockClear();
    startPreviewSessionMock.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example",
        previewSessionId: "ps_1",
        previewMode: "dev_only",
        fidelityTier: 2,
        startOutcome: "recreated",
        runtimeReady: false,
        tier2Meta: { tier2Provider: "preview_host" },
      },
    });

    await expect(runPreview()).resolves.toBeUndefined();
    expect(pollAndApplyPreviewReadinessOutcomeMock).not.toHaveBeenCalled();
  });
});

// Prod incident 2026-07-13: three expired `running` leases in the job table.
// `triggerServerVerification` and `triggerBuildErrorRepair` both take a
// per-version lease and release it in a `finally`, but both are launched
// fire-and-forget from here. When the serverless invocation froze after the SSE
// stream closed, that `finally` never ran and the lease stayed `running` until
// expiry. `after()` hands the job to the platform so the invocation survives
// long enough to release it.
describe("runOwnEngineStreamPostFinalize keeps background jobs alive for lease release", () => {
  const verifyBuildSpec = {
    buildIntent: "website",
    generationMode: "init",
    changeScope: "redesign",
    scaffoldId: null,
    routePlanSummary: "prompt:one-page:/",
    stylePack: "brand-led",
    qualityTarget: "standard",
    stage: "integrations",
    verificationPolicy: "standard",
    contextPolicy: "normal",
    referenceCategories: [],
    forbiddenPatterns: [],
    tokenBudgets: {
      scaffoldChars: 48_000,
      refsChars: 24_000,
      systemContextChars: 96_000,
    },
  } as const;

  async function run(buildSpec: unknown) {
    await runOwnEngineStreamPostFinalize({
      sse: { enc: new TextEncoder(), safeEnqueue: () => {} },
      chatId: "chat_1",
      finalized: finalized as never,
      accumulatedContent: "prefix",
      toolSignaledProviders: new Set(),
      engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000,
      commitCredits: async () => {},
      buildSpec: buildSpec as never,
    });
  }

  beforeEach(async () => {
    afterMock.mockReset();
    afterMock.mockImplementation(() => {});
    isServerVerifyEligible.mockReset();
    isServerVerifyEligible.mockReturnValue(true);
    shouldStartOwnEnginePreview.mockReturnValue(false);
    isTier2PreviewConfigured.mockReturnValue(false);
    getChat.mockReset();
    getChat.mockResolvedValue({ project_id: "proj_1" });
    startPreviewSessionMock.mockReset();

    const serverVerify = await import("@/lib/gen/verify/server-verify");
    vi.mocked(serverVerify.triggerServerVerification).mockReset();
    vi.mocked(serverVerify.triggerServerVerification).mockResolvedValue(undefined);
    vi.mocked(serverVerify.triggerBuildErrorRepair).mockReset();
    vi.mocked(serverVerify.triggerBuildErrorRepair).mockResolvedValue(undefined as never);
  });

  it("registers the background verify with after() instead of dropping it", async () => {
    const serverVerify = await import("@/lib/gen/verify/server-verify");

    await run(verifyBuildSpec);

    expect(serverVerify.runVersionPostchecks).toHaveBeenCalledTimes(1);
    expect(afterMock).toHaveBeenCalledTimes(1);
    await expect(afterMock.mock.calls[0][0]).resolves.toMatchObject({ kind: "stop", reason: "starting" });
  });

  it("DB-hydrated authority replaces in-memory forwarding; never seed/regenerate bootstrap after commit", async () => {
    const serverVerify = await import("@/lib/gen/verify/server-verify");
    const { RepairLedger } = await import("@/lib/gen/autofix/llm-repair-gate");
    const ledger = new RepairLedger();
    const exportInvocations = vi.spyOn(ledger, "exportInvocations");
    const runWithLedger = () => runOwnEngineStreamPostFinalize({ sse: { enc: new TextEncoder(), safeEnqueue: () => {} }, chatId: "chat_1",
      finalized: { ...finalized, repairLedger: ledger, repairScopeId: "original:root" } as never,
      accumulatedContent: "prefix", toolSignaledProviders: new Set(), engineStartedAt: Date.now(),
      requestDeadlineEpochMs: 1_700_000_900_000, commitCredits: async () => {}, buildSpec: verifyBuildSpec as never });
    await runWithLedger();
    const request = vi.mocked(serverVerify.runVersionPostchecks).mock.calls[0][0];
    expect(request).not.toHaveProperty("repairBudgetSeed");
    expect(request).not.toHaveProperty("repairLedger");
    expect(request).not.toHaveProperty("repairScopeId");
    expect(request).toMatchObject({ chatId: "chat_1", versionId: "ver_1", entry: "initial", deadlineEpochMs: 1_700_000_900_000 });
    expect(exportInvocations).not.toHaveBeenCalled();
  });

  it("registers ONE core for build-error repair, not a parallel legacy dispatcher", async () => {
    const serverVerify = await import("@/lib/gen/verify/server-verify");
    shouldStartOwnEnginePreview.mockReturnValue(true);
    isTier2PreviewConfigured.mockReturnValue(true);
    startPreviewSessionMock.mockResolvedValue({
      ok: false,
      error: { stage: "preview-start", message: "host unreachable" },
    });

    await run({ ...verifyBuildSpec, stage: "design" });

    expect(serverVerify.runVersionPostchecks).toHaveBeenCalledTimes(1);
    expect(serverVerify.triggerBuildErrorRepair).not.toHaveBeenCalled();
    expect(afterMock).toHaveBeenCalledTimes(1);
    await expect(afterMock.mock.calls[0][0]).resolves.toMatchObject({ kind: "stop", reason: "starting" });
  });

  // Counter-test. The cheapest wrong way to stop a dropped job is to make the
  // call unconditional — but `after()` throws outside a request scope (scripts,
  // tests, cron). The job must still run there, and post-finalize must not
  // throw, otherwise this fix trades a stranded lease for a broken script.
  function verifierDoneEmits() {
    return emitBusEvent.mock.calls
      .map((call) => call[0] as { t?: string; outcome?: string; reason?: string; blocked?: boolean })
      .filter((event) => event.t === "version.verifier.done");
  }

  it("keeps F2 verify-skip non-terminal until planned postchecks settle", async () => {
    emitBusEvent.mockClear();
    let release!: (outcome: { kind: "stop"; reason: string; retryable: boolean }) => void;
    const gate = new Promise<{ kind: "stop"; reason: string; retryable: boolean }>((resolve) => { release = resolve; });
    runVersionPostchecksMock.mockImplementation(async (input) => {
      const request = input as VersionPostchecksInput;
      request.notifications?.policy?.(storedPolicyForTest());
      return gate as never;
    });
    await run({ ...verifyBuildSpec, stage: "design" });
    expect(verifierDoneEmits()).toEqual([
      expect.objectContaining({ outcome: "pending", reason: "postchecks_pending", blocked: false }),
    ]);
    release({ kind: "stop", reason: "starting", retryable: true });
    await runVersionPostchecksMock.mock.results[0]?.value;
    expect(verifierDoneEmits()).toEqual([
      expect.objectContaining({ outcome: "pending", reason: "postchecks_pending", blocked: false }),
    ]);
  });

  it("emits terminal skipped only after a settled F2 postcheck outcome", async () => {
    emitBusEvent.mockClear();
    runVersionPostchecksMock.mockImplementation(async (input) => {
      const request = input as VersionPostchecksInput;
      request.notifications?.policy?.({
        ...storedPolicyForTest(),
        postChecks: { willRunQualityGate: false, qualityGatePlanned: false, materializeImages: true },
      });
      return { kind: "continue", filesRevision: "rev_1", vmGatePassed: false, promoted: false, advisory: false };
    });
    await run({ ...verifyBuildSpec, stage: "design" });
    await runVersionPostchecksMock.mock.results[0]?.value;
    expect(verifierDoneEmits()).toEqual([
      expect.objectContaining({ outcome: "pending", reason: "postchecks_pending" }),
      expect.objectContaining({ outcome: "skipped", reason: "design_preview_skip_verify", blocked: false }),
    ]);
  });

  it("still emits terminal skipped immediately when no postcheck work remains", async () => {
    emitBusEvent.mockClear();
    runVersionPostchecksMock.mockImplementation(async (input) => {
      const request = input as VersionPostchecksInput;
      request.notifications?.policy?.({
        ...storedPolicyForTest(),
        preview: { canStartPreview: false, hasBuildBreakingFindings: false },
        postChecks: { willRunQualityGate: false, qualityGatePlanned: false, materializeImages: false },
      });
      return { kind: "stop", reason: "preview_blocked", retryable: false };
    });
    await run({ ...verifyBuildSpec, stage: "design" });
    await runVersionPostchecksMock.mock.results[0]?.value;
    expect(verifierDoneEmits()).toEqual([
      expect.objectContaining({ outcome: "skipped", reason: "design_preview_skip_verify" }),
    ]);
  });

  it("still runs the job when after() is unavailable (no request scope)", async () => {
    const serverVerify = await import("@/lib/gen/verify/server-verify");
    afterMock.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope");
    });

    await expect(run(verifyBuildSpec)).resolves.toBeUndefined();

    expect(serverVerify.runVersionPostchecks).toHaveBeenCalledTimes(1);
  });
});
