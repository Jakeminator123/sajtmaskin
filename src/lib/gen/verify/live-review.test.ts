import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetServerEnvCacheForTests } from "@/lib/env";
import type { DesignPlan } from "@/lib/builder/design-plan";

const generateObject = vi.hoisted(() => vi.fn());
const createDirectModel = vi.hoisted(() => vi.fn((_modelId: string) => ({ id: "mock-model" })));
const uploadBlob = vi.hoisted(() => vi.fn());
/** Isolated single-model fixture. Manifest contracts test the production policy. */
const liveReviewManifest = vi.hoisted(() => ({
  defaultModel: "gpt-6.2-sol",
  fallbackModels: [] as string[],
  visionModels: ["gpt-6.2-sol", "gpt-6.2-astra"] as string[],
  reasoningEffort: "medium",
}));

vi.mock("ai", () => ({ generateObject }));
vi.mock("@/lib/builder/direct-model", () => ({ createDirectModel }));
vi.mock("@/lib/ai-models/load-manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai-models/load-manifest")>();
  return {
    ...actual,
    getAiModelsManifest: () => ({
      ...actual.getAiModelsManifest(),
      workloads: [{ id: "live_review", ...liveReviewManifest }],
    }),
    getWorkloadDefaultModelFromManifest: () => liveReviewManifest.defaultModel,
    getWorkloadFallbackModelsFromManifest: () => [...liveReviewManifest.fallbackModels],
    getWorkloadReasoningEffortFromManifest: () => liveReviewManifest.reasoningEffort,
  };
});
vi.mock("@/lib/vercel/blob-service", () => ({ uploadBlob }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: vi.fn() }));

import { recordLlmUsage } from "@/lib/observability/llm-usage";
import {
  LIVE_REVIEW_ATTEMPT_TIMEOUT_MS,
  LIVE_REVIEW_TOTAL_TIMEOUT_MS,
  liveReviewJpegFilename,
  assembleReviewBundle,
  describeScreenshotCoverage,
  hasCurrentScreenshots,
  isAttachableScreenshotUrl,
  isChatFollowUpVersion,
  isLiveReviewEnabled,
  listChangedFiles,
  maybeAttachLiveReview,
  parseReviewDecision,
  persistLiveReviewJpeg,
  pickPreviousVersionInChat,
  pickUserRequest,
  resolveLiveReviewModelIds,
  resolveUserRequestForVersion,
  reviewScreenshotContentParts,
  runLiveReview,
  screenshotViewportCoverage,
  shouldRunLiveReview,
  summarizeBrief,
} from "./live-review";

const tennPlan: DesignPlan = {
  revision: "a".repeat(64), origin: "version", composition: null, excludedCapabilities: ["booking"],
  site: "Tenn & Ton", primaryAction: null, routes: ["/"], assets: [],
  sectionDecisions: [{
    action: "preserve", aspect: "typography", route: "/", section: "Tjänster",
    description: "Behåll typografin utanför öppningssektionen.", evidence: "Lämna övriga sektioners innehåll och form orörda.",
    direction: null,
  }],
};

function pilotBundle(screenshots: Parameters<typeof assembleReviewBundle>[0]["screenshots"]) {
  return assembleReviewBundle({
    versionId: "tenn-v4", parentVersionId: "tenn-v3", briefSummary: "An unrelated latest brief",
    userRequest: "Förädla bara startsidans öppningssektion", changedFiles: ["app/page.tsx"],
    screenshots, findings: [], domSummary: null, designPlan: tennPlan,
    pilot: { route: "/", functionStatus: "passed", comparePrevious: true },
  });
}

describe("version-bound pilot review", () => {
  beforeEach(() => {
    generateObject.mockReset();
  });

  it("reports a working Tenn panel independently of a desktop typography regression", async () => {
    generateObject.mockResolvedValue({
      object: {
        verdict: "pass", confidence: 0.9, rationale: "Panelen fungerar och designen ser bevarad ut.",
        design: { status: "passed", observations: [
          { viewport: "desktop", evidence: "Tjänster och pris visas." },
          { viewport: "mobile", evidence: "Tjänster och pris visas." },
        ] },
      },
    });
    const bundle = pilotBundle({
      desktopUrl: "https://example.test/tenn-v4-d.jpg",
      mobileUrl: "https://example.test/tenn-v4-m.jpg",
      previousDesktopUrl: "https://example.test/tenn-v3-d.jpg",
      previousMobileUrl: "https://example.test/tenn-v3-m.jpg",
    });
    const before = { section: "Tjänster", label: "399 kr", family: "Fraunces, Georgia, serif", renderedFonts: ["Fraunces-Regular"] };
    bundle.previousTypography = { desktop: [before], mobile: [before] };
    bundle.pilot!.typography = { desktop: [{ ...before, renderedFonts: ["Inter-Regular"] }], mobile: [before] };
    const result = await runLiveReview(bundle);
    expect(result).toMatchObject({
      status: "completed", decision: { verdict: "advisory", design: { status: "mismatch", observations: [{
        viewport: "desktop", evidence: expect.stringMatching(/Fraunces.*Inter/),
      }] } }, pilot: {
        route: "/", designRevision: tennPlan.revision, functionStatus: "passed",
        designStatus: "mismatch", viewports: ["desktop", "mobile"],
      },
    });
    const prompt = generateObject.mock.calls[0]?.[0].messages[0].content[0].text;
    expect(prompt).toContain(tennPlan.revision);
    expect(prompt).toContain("Tjänster");
    expect(prompt).not.toContain("unrelated latest brief");
  });

  it("makes no model call with a missing current viewport", async () => {
    const result = await runLiveReview(pilotBundle({ desktopUrl: null, mobileUrl: "https://example.test/mobile.jpg" }));
    expect(result).toMatchObject({ status: "skipped", reason: "pilot_incomplete_views",
      pilot: { functionStatus: "passed", designStatus: "unverified", viewports: ["mobile"] } });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("does not mistake the same image URL for a pair of views", async () => {
    const screenshot = "https://example.test/desktop.jpg";
    await expect(runLiveReview(pilotBundle({ desktopUrl: screenshot, mobileUrl: screenshot })))
      .resolves.toMatchObject({ status: "skipped", reason: "pilot_incomplete_views" });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("cannot pass preservation without the baseline, even with agreement from the model", async () => {
    generateObject.mockResolvedValue({
      object: {
        verdict: "pass", confidence: 0.9, rationale: "Allt ser bra ut.",
        design: { status: "passed", observations: [
          { viewport: "desktop", evidence: "Tjänster syns." },
          { viewport: "mobile", evidence: "Tjänster syns." },
        ] },
      },
    });
    const result = await runLiveReview(pilotBundle({
      desktopUrl: "https://example.test/desktop.jpg", mobileUrl: "https://example.test/mobile.jpg",
    }));
    expect(result).toMatchObject({
      status: "completed", decision: { verdict: "advisory" }, pilot: { designStatus: "unverified" },
    });
  });

  it.each([
    { basis: "plan", sampled: false, designStatus: "unverified" },
    { basis: "preservation", sampled: false, designStatus: "unverified" },
    { basis: "plan", sampled: true, designStatus: "unverified" },
    { basis: "preservation", sampled: true, designStatus: "passed" },
  ])("holds protected type until compared at both widths (%j)", async ({ basis, sampled, designStatus }) => {
    generateObject.mockResolvedValue({
      object: {
        verdict: "pass", confidence: 0.9, rationale: "Tjänster visas.",
        design: { status: "passed", observations: [
          { viewport: "desktop", basis, evidence: "Samma text och form i Tjänster." },
          { viewport: "mobile", basis, evidence: "Samma text och form i Tjänster." },
        ] },
      },
    });
    const bundle = pilotBundle({
      desktopUrl: "https://example.test/tenn-current-d.jpg",
      mobileUrl: "https://example.test/tenn-current-m.jpg",
      previousDesktopUrl: "https://example.test/tenn-base-d.jpg",
      previousMobileUrl: "https://example.test/tenn-base-m.jpg",
    });
    const sample = { section: "Tjänster", label: "399 kr", family: "system-ui, sans-serif" };
    const measured = { ...sample, renderedFonts: ["SegoeUI"] };
    bundle.previousTypography = { desktop: [measured], mobile: [measured] };
    bundle.pilot!.typography = { desktop: [measured], mobile: [sampled ? measured : sample] };
    const result = await runLiveReview(bundle);
    expect(result).toMatchObject({
      status: "completed", decision: { verdict: designStatus === "passed" ? "pass" : "advisory" },
      pilot: { functionStatus: "passed", designStatus },
    });
    if (!sampled) {
      expect(result).toMatchObject({ decision: { rationale: expect.stringMatching(/renderade typsnitten/) } });
    }
  });
});

describe("isLiveReviewEnabled", () => {
  beforeEach(() => {
    resetServerEnvCacheForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetServerEnvCacheForTests();
  });

  it("är av som default", () => {
    vi.stubEnv("SAJTMASKIN_LIVE_REVIEW", "");
    resetServerEnvCacheForTests();
    expect(isLiveReviewEnabled()).toBe(false);
  });

  it("slås på av 1 eller true", () => {
    vi.stubEnv("SAJTMASKIN_LIVE_REVIEW", "1");
    resetServerEnvCacheForTests();
    expect(isLiveReviewEnabled()).toBe(true);
  });
});

describe("parseReviewDecision", () => {
  it("accepterar giltig modelloutput", () => {
    const decision = parseReviewDecision({
      verdict: "micro_fix",
      confidence: 0.7,
      rationale: "Hero är ljus trots att briefen bad om mörkt.",
      reasoning: "Skärmbilden visar vit bakgrund.",
      issues: [
        {
          severity: "high",
          evidence: "Desktop-skärmbilden är ljus.",
          target: "app/globals.css",
          suggestedOperation: "Byt till mörk bakgrund i hero.",
        },
      ],
    });
    expect(decision.verdict).toBe("micro_fix");
    expect(decision.issues).toHaveLength(1);
  });

  it("faller säkert vid trasig modelloutput", () => {
    expect(parseReviewDecision(null).verdict).toBe("advisory");
    expect(parseReviewDecision({ verdict: "explode" }).verdict).toBe("advisory");
    expect(parseReviewDecision({ verdict: "pass" }).confidence).toBe(0);
    expect(parseReviewDecision("not-json").issues).toEqual([]);
  });
});

describe("shouldRunLiveReview", () => {
  it("kör inte när flaggan är av, postcheck skippades eller preview inte bootade", () => {
    expect(
      shouldRunLiveReview({
        enabled: false,
        skipped: false,
        findings: [],
        isFollowUp: false,
      }).run,
    ).toBe(false);
    expect(
      shouldRunLiveReview({
        enabled: true,
        skipped: true,
        findings: [],
        isFollowUp: false,
      }).reason,
    ).toBe("postcheck_skipped");
    expect(
      shouldRunLiveReview({
        enabled: true,
        skipped: false,
        findings: [{ code: "preview_boot_page", message: "boot" }],
        isFollowUp: false,
      }).reason,
    ).toBe("preview_not_ready");
    expect(
      shouldRunLiveReview({
        enabled: true,
        skipped: false,
        findings: [{ code: "runtime_crash", message: "boom" }],
        isFollowUp: false,
      }).reason,
    ).toBe("runtime_crash");
  });

  it("hoppar över oläsbar preview även när postchecken inte blockerade", () => {
    expect(
      shouldRunLiveReview({
        enabled: true,
        skipped: false,
        findings: [{ code: "preview_probe_unreadable", message: "tom sida" }],
        isFollowUp: false,
      }).reason,
    ).toBe("preview_unreadable");
  });

  it("hoppar över follow-up utan sensorlarm men kör init och larmat follow-up", () => {
    expect(
      shouldRunLiveReview({
        enabled: true,
        skipped: false,
        findings: [],
        isFollowUp: true,
      }).reason,
    ).toBe("followup_no_sensor");
    expect(
      shouldRunLiveReview({
        enabled: true,
        skipped: false,
        findings: [],
        isFollowUp: false,
      }).run,
    ).toBe(true);
    expect(
      shouldRunLiveReview({
        enabled: true,
        skipped: false,
        findings: [{ code: "console_error", message: "x" }],
        isFollowUp: true,
      }).run,
    ).toBe(true);
  });
});

describe("follow-up signal", () => {
  it("treats version_number > 1 as a chat follow-up, not parent_version_id", () => {
    expect(isChatFollowUpVersion(1)).toBe(false);
    expect(isChatFollowUpVersion(2)).toBe(true);
    expect(isChatFollowUpVersion(null)).toBe(false);
  });

  it("picks the latest earlier version in the chat by version_number", () => {
    const previous = pickPreviousVersionInChat(
      [
        { id: "v3", version_number: 3 },
        { id: "v2", version_number: 2 },
        { id: "v1", version_number: 1 },
      ],
      { id: "v3", version_number: 3 },
    );
    expect(previous?.id).toBe("v2");
    expect(
      pickPreviousVersionInChat([{ id: "v1", version_number: 1 }], {
        id: "v1",
        version_number: 1,
      }),
    ).toBeNull();
  });
});

describe("bundle helpers", () => {
  it("plockar senaste riktiga användarprompten", () => {
    expect(
      pickUserRequest([
        { role: "user", content: "Bygg en mörk sajt" },
        { role: "assistant", content: "klart" },
        { role: "user", content: "AUTO-FIX REQUEST\nfixa" },
      ]),
    ).toBe("Bygg en mörk sajt");
  });
});

describe("resolveUserRequestForVersion", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  const chat_5efde3c4 = [
    {
      id: "u1",
      role: "user",
      content: "Bygg en mörk sajt för Jakob & Johan Stays",
      created_at: "2026-09-01T10:00:00.000Z",
    },
    {
      id: "a1",
      role: "assistant",
      content: "v1 klar",
      created_at: "2026-09-01T10:01:00.000Z",
    },
    {
      id: "u2",
      role: "user",
      content: "Prissektionen är otydlig — gör den mer konkret",
      created_at: "2026-09-01T11:00:00.000Z",
    },
    {
      id: "a2",
      role: "assistant",
      content: "v2 klar",
      created_at: "2026-09-01T11:01:00.000Z",
    },
  ];

  it("dömer sen resume av v1 mot v1:s user-turn, inte uppföljningens priskritik", () => {
    const picked = resolveUserRequestForVersion({
      messages: chat_5efde3c4,
      versionMessageId: "a1",
      versionCreatedAt: "2026-09-01T10:01:00.000Z",
      versionId: "v1",
    });
    expect(picked).toEqual({
      text: "Bygg en mörk sajt för Jakob & Johan Stays",
      source: "version_message_id",
    });
    expect(picked.text).not.toMatch(/[Pp]ris/);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("pinnar v2 till uppföljningens user-turn", () => {
    const picked = resolveUserRequestForVersion({
      messages: chat_5efde3c4,
      versionMessageId: "a2",
      versionCreatedAt: "2026-09-01T11:01:00.000Z",
      versionId: "v2",
    });
    expect(picked.source).toBe("version_message_id");
    expect(picked.text).toBe("Prissektionen är otydlig — gör den mer konkret");
  });

  it("faller till created_at när message_id saknas i listan", () => {
    const picked = resolveUserRequestForVersion({
      messages: chat_5efde3c4,
      versionMessageId: "missing-assistant",
      versionCreatedAt: "2026-09-01T10:01:00.000Z",
      versionId: "v1",
    });
    expect(picked).toEqual({
      text: "Bygg en mörk sajt för Jakob & Johan Stays",
      source: "version_created_at",
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("hoppar över AUTO-FIX även när den ligger före versionens assistant", () => {
    const picked = resolveUserRequestForVersion({
      messages: [
        { id: "u1", role: "user", content: "Bygg en mörk sajt", created_at: "2026-09-01T10:00:00Z" },
        {
          id: "u-fix",
          role: "user",
          content: "AUTO-FIX REQUEST\nfixa overlay",
          created_at: "2026-09-01T10:02:00Z",
        },
        { id: "a1", role: "assistant", content: "reparerad", created_at: "2026-09-01T10:03:00Z" },
      ],
      versionMessageId: "a1",
      versionCreatedAt: "2026-09-01T10:03:00Z",
      versionId: "v1",
    });
    expect(picked.text).toBe("Bygg en mörk sajt");
    expect(picked.source).toBe("version_message_id");
  });

  it("markerar latest-user-fallback synligt när versionsspärr saknas", () => {
    const picked = resolveUserRequestForVersion({
      messages: chat_5efde3c4,
      versionMessageId: null,
      versionCreatedAt: null,
      versionId: "v1",
    });
    expect(picked).toEqual({
      text: "Prissektionen är otydlig — gör den mer konkret",
      source: "latest_user_fallback",
      reason: "missing_version_pin",
    });
    expect(warnSpy).toHaveBeenCalledWith(
      "[live-review] userRequest fallback to latest user prompt",
      expect.objectContaining({ versionId: "v1", reason: "missing_version_pin" }),
    );
  });
});

describe("bundle helpers (files/brief)", () => {

  it("listar ändrade filer mot föräldern", () => {
    const current = JSON.stringify([
      { path: "app/page.tsx", content: "new" },
      { path: "app/layout.tsx", content: "same" },
    ]);
    const parent = JSON.stringify([
      { path: "app/page.tsx", content: "old" },
      { path: "app/layout.tsx", content: "same" },
      { path: "app/old.tsx", content: "gone" },
    ]);
    expect(listChangedFiles(current, parent).sort()).toEqual(["- app/old.tsx", "~ app/page.tsx"]);
  });

  it("sammanfattar briefen utan att kräva hela objektet", () => {
    expect(
      summarizeBrief({
        briefSummary: {
          projectTitle: "Nova",
          styleKeywords: ["mörk", "futuristisk"],
        },
        variantId: "dark-luxe",
      }),
    ).toContain("Nova");
  });

  it("sätter ihop ReviewBundle med felklasser", () => {
    const bundle = assembleReviewBundle({
      versionId: "v2",
      parentVersionId: "v1",
      userRequest: "gör den mörk",
      briefSummary: "mörk",
      changedFiles: ["~ app/page.tsx"],
      screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
      findings: [
        { code: "console_error", message: "Hydration failed" },
        { code: "hydration_dom_loss", message: "CTA försvann efter hydrering" },
        { code: "request_failed", message: "GET /x failed" },
        { code: "runtime_crash", message: "Next.js-felöverlägg visas." },
      ],
      domSummary: {
        title: "Nova",
        headings: ["Hero"],
        ctaLabels: ["Boka"],
        imageCount: 1,
        formCount: 0,
      },
    });
    expect(bundle.consoleErrors).toEqual([
      "Hydration failed",
      "CTA försvann efter hydrering",
    ]);
    expect(bundle.failedRequests).toEqual(["GET /x failed"]);
    expect(bundle.nextOverlayErrors).toEqual(["Next.js-felöverlägg visas."]);
  });
});

describe("persistLiveReviewJpeg", () => {
  it("uses separate keys for restored versions sharing the same file revision and for new capture attempts", () => {
    const base = { viewport: "desktop", versionId: "v1", filesRevision: "rev_a", captureId: "capture_a" } as const;
    expect(liveReviewJpegFilename(base)).toBe("live-review-desktop-v1-rev_a-capture_a.jpg");
    expect(liveReviewJpegFilename({ ...base, versionId: "v2" })).toBe("live-review-desktop-v2-rev_a-capture_a.jpg");
    expect(liveReviewJpegFilename({ ...base, captureId: "capture_b" })).toBe("live-review-desktop-v1-rev_a-capture_b.jpg");
  });

  it("retries the same capture at a stable, overwrite-safe pathname in the owning chat", async () => {
    const url = "https://abc.blob.vercel-storage.com/owner/projects/chat_1/media/live-review-desktop-v1-rev_a-capture_a.jpg";
    uploadBlob.mockResolvedValueOnce({ url }).mockResolvedValueOnce({ url });
    const capture = { buffer: Buffer.from("jpg"), userId: "owner", chatId: "chat_1", versionId: "v1",
      filesRevision: "rev_a", captureId: "capture_a", viewport: "desktop" } as const;
    await expect(persistLiveReviewJpeg(capture)).resolves.toBe(url);
    await expect(persistLiveReviewJpeg(capture)).resolves.toBe(url);
    const metadata = { userId: "owner", projectId: "chat_1", filename: "live-review-desktop-v1-rev_a-capture_a.jpg", allowOverwrite: true };
    expect(uploadBlob.mock.calls.slice(-2).map(([call]) => call)).toEqual([
      expect.objectContaining(metadata), expect.objectContaining(metadata),
    ]);
  });

  it("returnerar null när blob-uppladdning misslyckas", async () => {
    uploadBlob.mockRejectedValueOnce(new Error("nope"));
    await expect(
      persistLiveReviewJpeg({
        buffer: Buffer.from("jpg"),
        chatId: "chat_1",
        versionId: "v1",
        captureId: "capture_a",
        viewport: "desktop",
      }),
    ).resolves.toBeNull();
  });
});

function resetLiveReviewManifest() {
  liveReviewManifest.defaultModel = "gpt-6.2-sol";
  liveReviewManifest.fallbackModels = [];
  liveReviewManifest.visionModels = ["gpt-6.2-sol", "gpt-6.2-astra"];
  liveReviewManifest.reasoningEffort = "medium";
}

describe("resolveLiveReviewModelIds", () => {
  beforeEach(() => {
    resetLiveReviewManifest();
  });

  it("single-model configuration does not add Astra from visionModels", () => {
    expect(resolveLiveReviewModelIds()).toEqual(["gpt-6.2-sol"]);
    expect(resolveLiveReviewModelIds("gpt-6-astra")).toEqual(["gpt-6.2-astra"]);
    expect(resolveLiveReviewModelIds("openai/gpt-6-astra")).toEqual(["gpt-6.2-astra"]);
    expect(resolveLiveReviewModelIds("gpt-6-luna")).toEqual(["gpt-6.2-sol"]);
    expect(resolveLiveReviewModelIds("gpt-5.6-sol")).toEqual(["gpt-5.6-sol"]);
  });

  it("explicit test fixture: a declared fallback is still listed after the default", () => {
    liveReviewManifest.defaultModel = "gpt-6.2-astra";
    liveReviewManifest.fallbackModels = ["gpt-6.2-sol"];
    expect(resolveLiveReviewModelIds()).toEqual(["gpt-6.2-astra", "gpt-6.2-sol"]);
  });
});

describe("review timeouts", () => {
  it("uses a 45s per-attempt budget and a 90s chain cap", () => {
    expect(LIVE_REVIEW_ATTEMPT_TIMEOUT_MS).toBe(45_000);
    expect(LIVE_REVIEW_TOTAL_TIMEOUT_MS).toBe(90_000);
  });
});

describe("runLiveReview", () => {
  beforeEach(() => {
    resetLiveReviewManifest();
    generateObject.mockReset();
    createDirectModel.mockReset();
    createDirectModel.mockImplementation(() => ({ id: "mock-model" }));
    vi.mocked(recordLlmUsage).mockClear();
  });

  it("expired absolute deadline makes no provider call", async () => {
    const bundle = assembleReviewBundle({ versionId: "v1", parentVersionId: null, userRequest: "x", briefSummary: "",
      changedFiles: [], screenshots: { desktopUrl: "https://blob.example/own.jpg", mobileUrl: null }, findings: [], domSummary: null });
    const result = await runLiveReview(bundle, { deadlineAt: 0 });
    expect(result.status).toBe("skipped");
    expect(generateObject).not.toHaveBeenCalled();
  });

  it.each(["false", "throw"])("holder check %s prevents every model call", async failure => {
    const bundle = assembleReviewBundle({ versionId: "v1", parentVersionId: null, userRequest: "x", briefSummary: "",
      changedFiles: [], screenshots: { desktopUrl: "https://blob.example/own.jpg", mobileUrl: null }, findings: [], domSummary: null });
    const isTargetCurrent = vi.fn(async () => { if (failure === "throw") throw new Error("offline guard"); return false; });
    await expect(runLiveReview(bundle, { deadlineAt: Date.now() + 1_000, isTargetCurrent })).resolves.toMatchObject({ reason: "preview_superseded" });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("a fallback model cannot start after the holder was lost by the first attempt", async () => {
    liveReviewManifest.defaultModel = "gpt-6.2-astra";
    liveReviewManifest.fallbackModels = ["gpt-6.2-sol"];
    const bundle = assembleReviewBundle({ versionId: "v1", parentVersionId: null, userRequest: "x", briefSummary: "",
      changedFiles: [], screenshots: { desktopUrl: "https://blob.example/own.jpg", mobileUrl: null }, findings: [], domSummary: null });
    let current = true;
    generateObject.mockImplementationOnce(async () => { current = false; throw new Error("first model unavailable"); });
    const result = await runLiveReview(bundle, { deadlineAt: Date.now() + 1_000, isTargetCurrent: async () => current });
    expect(result).toMatchObject({ reason: "preview_superseded" });
    expect(generateObject).toHaveBeenCalledTimes(1);
  });

  it("stops before a fallback provider call when the durable slots have been consumed", async () => {
    liveReviewManifest.defaultModel = "gpt-6.2-astra";
    liveReviewManifest.fallbackModels = ["gpt-6.2-sol"];
    generateObject.mockRejectedValueOnce(new Error("model overloaded"));
    const bundle = assembleReviewBundle({
      versionId: "v1", parentVersionId: null, userRequest: "x", briefSummary: "",
      changedFiles: [], screenshots: { desktopUrl: "https://blob.example/own.jpg", mobileUrl: null },
      findings: [], domSummary: null,
    });
    const result = await runLiveReview(bundle, { reserveFallback: async () => "cost_capped" });
    expect(result).toMatchObject({ reason: "cost_capped" });
    expect(generateObject).toHaveBeenCalledTimes(1);
  });

  it("returnerar completed vid giltigt generateObject-svar", async () => {
    generateObject.mockResolvedValue({
      object: {
        verdict: "pass",
        confidence: 0.9,
        rationale: "Sajten följer briefen.",
        reasoning: "Mörk hero, samma CTA.",
        issues: [],
      },
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "mörk sajt",
        briefSummary: "mörk",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      expect(result.decision.verdict).toBe("pass");
      expect(result.modelId).toBe("gpt-6.2-sol");
    }
    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        maxOutputTokens: 8192,
        maxRetries: 0,
        system: expect.stringContaining("When interaction evidence is missing, mark the behavior unverified."),
        providerOptions: { openai: { strictJsonSchema: false, reasoningEffort: "medium" } },
        messages: [
          expect.objectContaining({
            content: expect.arrayContaining([
              expect.objectContaining({ type: "text" }),
              expect.objectContaining({ type: "image", image: expect.any(URL) }),
            ]),
          }),
        ],
      }),
    );
  });

  it("en riktig advisory-dom med confidence 0 och inga issues completar", async () => {
    // Samma form som SAFE_FALLBACK_DECISION men schema-giltig äkta output —
    // får inte formmatchas till invalid_model_output.
    generateObject.mockResolvedValue({
      object: {
        verdict: "advisory",
        confidence: 0,
        rationale: "Sidan ser rimlig ut men jag är osäker.",
        reasoning: "",
        issues: [],
      },
      usage: {},
    });
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      expect(result.decision.verdict).toBe("advisory");
      expect(result.decision.confidence).toBe(0);
    }
  });

  it("degraderar trasig modelloutput till skipped/invalid", async () => {
    generateObject.mockResolvedValue({
      object: { nope: true },
      usage: { inputTokens: 10, outputTokens: 4 },
    });
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(result).toMatchObject({ status: "skipped", reason: "invalid_model_output" });
    expect(vi.mocked(recordLlmUsage)).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        errorCode: "invalid_model_output",
        workload: "live_review",
      }),
    );
  });

  it("loggar createDirectModel-fel som ok:false även utan tokens", async () => {
    createDirectModel.mockImplementation(() => {
      throw new Error("OPENAI_API_KEY is required for OpenAI models.");
    });
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(result).toMatchObject({ status: "skipped", reason: "model_unavailable" });
    expect(vi.mocked(recordLlmUsage)).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        errorCode: "model_unavailable",
        usage: null,
      }),
    );
  });

  it("anropar inte modellen när bara relativa fallback-URL:er finns", async () => {
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "/api/blob/d.jpg", mobileUrl: "blob:local" },
        findings: [],
        domSummary: null,
      }),
    );
    expect(result).toMatchObject({ status: "skipped", reason: "no_screenshots" });
    expect(generateObject).not.toHaveBeenCalled();
    expect(createDirectModel).not.toHaveBeenCalled();
  });

  it("explicit testfixtur: provar fallback-modellen när default kastar vid createDirectModel", async () => {
    liveReviewManifest.defaultModel = "gpt-6.2-astra";
    liveReviewManifest.fallbackModels = ["gpt-6.2-sol"];
    createDirectModel.mockImplementationOnce(() => {
      throw new Error("OPENAI_API_KEY is required for OpenAI models.");
    });
    generateObject.mockResolvedValue({
      object: {
        verdict: "pass",
        confidence: 0.8,
        rationale: "Sajten följer briefen.",
        reasoning: "",
        issues: [],
      },
      usage: {},
    });
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(createDirectModel.mock.calls.map(([id]) => id)).toEqual(["gpt-6.2-astra", "gpt-6.2-sol"]);
    expect(result).toMatchObject({ status: "completed", modelId: "gpt-6.2-sol" });
  });

  it("explicit testfixtur: provar fallback-modellen när generateObject på default misslyckas", async () => {
    liveReviewManifest.defaultModel = "gpt-6.2-astra";
    liveReviewManifest.fallbackModels = ["gpt-6.2-sol"];
    generateObject
      .mockRejectedValueOnce(new Error("model overloaded"))
      .mockResolvedValueOnce({
        object: {
          verdict: "advisory",
          confidence: 0.4,
          rationale: "Fallback såg sidan.",
          reasoning: "",
          issues: [],
        },
        usage: {},
      });
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(generateObject).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ status: "completed", modelId: "gpt-6.2-sol" });
  });

  it("a default provider error does not silently switch to Luna", async () => {
    generateObject.mockRejectedValue(new Error("model overloaded"));
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(createDirectModel.mock.calls.map((call) => call[0])).toEqual(["gpt-6.2-sol"]);
    expect(generateObject).toHaveBeenCalledTimes(1);
    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        maxOutputTokens: 8192,
        providerOptions: { openai: { strictJsonSchema: false, reasoningEffort: "medium" } },
      }),
    );
    expect(result).toMatchObject({ status: "skipped", reason: "review_error" });
    expect(result.status).not.toBe("completed");
  });

  it("degraderar när alla modeller saknar nyckel", async () => {
    createDirectModel.mockImplementation(() => {
      throw new Error("OPENAI_API_KEY is required for OpenAI models.");
    });
    const result = await runLiveReview(
      assembleReviewBundle({
        versionId: "v1",
        parentVersionId: null,
        userRequest: "x",
        briefSummary: "",
        changedFiles: [],
        screenshots: { desktopUrl: "https://blob.example/d.jpg", mobileUrl: null },
        findings: [],
        domSummary: null,
      }),
    );
    expect(result).toMatchObject({ status: "skipped", reason: "model_unavailable" });
  });
});

describe("hasCurrentScreenshots", () => {
  it("kräver http(s), inte relativ fallback", () => {
    expect(isAttachableScreenshotUrl("https://blob.example/d.jpg")).toBe(true);
    expect(isAttachableScreenshotUrl("http://localhost/d.jpg")).toBe(true);
    expect(isAttachableScreenshotUrl("/api/blob/d.jpg")).toBe(false);
    expect(isAttachableScreenshotUrl("not a url")).toBe(false);
    expect(hasCurrentScreenshots({ desktopUrl: "/rel.jpg", mobileUrl: null })).toBe(false);
    expect(
      hasCurrentScreenshots({ desktopUrl: "https://blob.example/d.jpg", mobileUrl: null }),
    ).toBe(true);
  });

  it("behandlar enbart mobil som ofullständig — inte båda viewportarna", () => {
    const mobileOnly = {
      desktopUrl: null,
      mobileUrl: "https://blob.example/m.jpg",
    };
    expect(hasCurrentScreenshots(mobileOnly)).toBe(true);
    expect(screenshotViewportCoverage(mobileOnly)).toEqual({
      hasDesktop: false,
      hasMobile: true,
      complete: false,
    });
    expect(describeScreenshotCoverage(mobileOnly)).toBe("mobile_only");
    expect(describeScreenshotCoverage({
      desktopUrl: "https://blob.example/d.jpg",
      mobileUrl: "https://blob.example/m.jpg",
    })).toBe("desktop+mobile");
  });

  it("labelar mobil-only så första bilden inte kan tas för desktop", () => {
    const parts = reviewScreenshotContentParts({
      desktopUrl: null,
      mobileUrl: "https://blob.example/m.jpg",
    });
    const texts = parts.filter((part) => part.type === "text").map((part) => part.text);
    expect(texts.some((text) => /desktop screenshot: MISSING/i.test(text))).toBe(true);
    expect(texts.some((text) => /^Current mobile screenshot:$/i.test(text))).toBe(true);
    const firstImageIndex = parts.findIndex((part) => part.type === "image");
    expect(firstImageIndex).toBeGreaterThan(0);
    expect(parts[firstImageIndex - 1]).toEqual({
      type: "text",
      text: "Current mobile screenshot:",
    });
    expect(parts.some((part) => part.type === "text" && /^Current desktop screenshot:$/.test(part.text))).toBe(
      false,
    );
  });
});

describe("maybeAttachLiveReview", () => {
  beforeEach(() => {
    generateObject.mockReset();
    createDirectModel.mockReset();
    createDirectModel.mockImplementation(() => ({ id: "mock-model" }));
    vi.mocked(recordLlmUsage).mockClear();
  });

  it("skippar när båda skärmbilderna saknas", async () => {
    const result = await maybeAttachLiveReview({
      enabled: true,
      skipped: false,
      findings: [],
      screenshots: { desktopUrl: null, mobileUrl: null },
      domSummary: null,
      versionId: "v1",
      versionNumber: 1,
      filesJson: "[]",
      userRequest: "mörk sajt",
      briefSummary: "mörk",
    });
    expect(result).toMatchObject({ status: "skipped", reason: "no_screenshots" });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("skippar relativ fallback-URL som inte kan bli bilddel", async () => {
    const result = await maybeAttachLiveReview({
      enabled: true,
      skipped: false,
      findings: [],
      screenshots: { desktopUrl: "/live-review/d.jpg", mobileUrl: null },
      domSummary: null,
      versionId: "v1",
      versionNumber: 1,
      filesJson: "[]",
      userRequest: "mörk sajt",
      briefSummary: "mörk",
    });
    expect(result).toMatchObject({ status: "skipped", reason: "no_screenshots" });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("kör advisory live review på enbart mobil men påstår inte båda viewportarna", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    generateObject.mockResolvedValue({
      object: {
        verdict: "advisory",
        confidence: 0.4,
        rationale: "Bara mobilskottet fanns.",
        reasoning: "",
        issues: [],
      },
      usage: {},
    });
    const result = await maybeAttachLiveReview({
      enabled: true,
      skipped: false,
      findings: [],
      screenshots: { desktopUrl: null, mobileUrl: "https://blob.example/m.jpg" },
      domSummary: null,
      versionId: "v1",
      versionNumber: 1,
      filesJson: "[]",
      userRequest: "mörk sajt",
      briefSummary: "mörk",
    });
    expect(result.status).toBe("completed");
    expect(warnSpy).toHaveBeenCalledWith(
      "[live-review] desktop screenshot missing; continuing as incomplete viewport set",
      expect.objectContaining({ versionId: "v1", coverage: "mobile_only" }),
    );
    const content = generateObject.mock.calls[0]?.[0]?.messages?.[0]?.content as Array<{
      type: string;
      text?: string;
    }>;
    const prompt = content.find((part) => part.type === "text")?.text ?? "";
    expect(prompt).toMatch(/screenshotCoverage: mobile_only/);
    expect(prompt).toMatch(/incomplete; do not treat this as both viewports/);
    expect(content.some((part) => /desktop screenshot: MISSING/i.test(part.text ?? ""))).toBe(
      true,
    );
    warnSpy.mockRestore();
  });
});
