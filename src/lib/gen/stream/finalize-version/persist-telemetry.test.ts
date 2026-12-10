import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSyntaxResult } from "./types";

// Fas 0: verifierar att persistTelemetryRecord skriver dossier-valen i
// `meta.selectedDossierIds` (endast när minst en dossier valdes) och att
// tomma/utelämnade listor inte förorenar meta.
const createGenerationTelemetryRecord = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/generation-telemetry", () => ({
  createGenerationTelemetryRecord,
}));

const { persistTelemetryRecord, readDeploymentStamp } = await import("./persist-telemetry");

type PersistParams = Parameters<typeof persistTelemetryRecord>[0];

function makeParams(overrides: Partial<PersistParams> = {}): PersistParams {
  return {
    chatId: "chat_1",
    versionId: "ver_1",
    resolvedScaffold: null,
    scaffoldSelection: null,
    model: "claude-opus-4-8",
    buildIntent: undefined,
    repairPassIndex: 0,
    runAutofix: true,
    syntaxResult: { fixerUsed: false } as unknown as FinalizeSyntaxResult,
    preflightErrors: [],
    preflightWarnings: [],
    hasPreviewBlockingPreflightErrors: false,
    hasVerificationBlockingErrors: false,
    previewBlockingReason: null,
    startedAt: Date.now(),
    streamMs: 0,
    preflightFileCount: 3,
    scaffoldRetry: null,
    finalizePath: { runDeepPath: true, reason: "default" },
    finalizeStepTelemetry: {},
    autoFixFixCount: 0,
    autoFixWarningCount: 0,
    autoFixDependencyCount: 0,
    autoFixRisk: { safeFixCount: 0, riskyFixCount: 0, riskyFixerIds: [] },
    verifierBlocked: false,
    verifierBlockingFindings: [],
    preflightIssueCount: 0,
    finalizedPreviewFileCount: 3,
    unresolvedImportFallbackUsed: false,
    orchestrationStreamMeta: null,
    ...overrides,
  };
}

describe("persistTelemetryRecord — dossier-val (Fas 0)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createGenerationTelemetryRecord.mockResolvedValue({ id: "tel_1" });
  });

  it("binds just the confirmed hero to the new follow-up version's written contents", async () => {
    const { resolveOrchestrationBase } = await import("@/lib/gen/orchestrate/resolve-base");
    const hero = { kind: "video", placement: "after-title", url: "https://assets.test/test.mp4" } as const;
    const { buildSpec } = await resolveOrchestrationBase({
      prompt: "Tillämpa mitt heroval på startsidan.", buildIntent: "website", scaffoldMode: "manual",
      scaffoldId: "landing-page", previousFilesCount: 2, generationMode: "followUp",
      initBuildChoices: { variantId: "old-variant", dossierIds: ["old-dossier"], heroChoice: { kind: "none" } },
      confirmedHeroCorrection: hero,
    }, { includeRemoteUiRecipes: false });
    expect(buildSpec.initBuildChoices).toEqual({ heroChoice: hero });
    const assessedFilesJson = JSON.stringify([{ path: "app/page.tsx", content: "<main/>" }]);
    await persistTelemetryRecord(makeParams({ versionId: "version_2", assessedFilesJson, buildSpec }));
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(expect.objectContaining({
      versionId: "version_2", assessedFilesJson, meta: expect.objectContaining({
        buildSpec: expect.objectContaining({ initBuildChoices: { heroChoice: hero } }),
      }),
    }));
  });

  it("attaches the requested source and composition to the saved version", async () => {
    const { resolveOrchestrationBase } = await import("@/lib/gen/orchestrate/resolve-base");
    const choices = {
      heroChoice: { kind: "video", placement: "after-title", url: "https://assets.test/mira.mp4" },
      variantId: "minimal-studio", dossierIds: ["native-video-embed"],
    } as const;
    const initBuildChoices = { ...choices, dossierIds: [...choices.dossierIds] };
    const { buildSpec } = await resolveOrchestrationBase({
      prompt: "Miras portfolio", buildIntent: "website", generationMode: "init", scaffoldMode: "off",
      embeddingScaffoldMatch: false, initBuildChoices,
    }, { includeRemoteUiRecipes: false });
    await persistTelemetryRecord(makeParams({ versionId: "ver_guided", buildSpec }));
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(expect.objectContaining({
      versionId: "ver_guided", meta: expect.objectContaining({
        buildSpec: expect.objectContaining({ initBuildChoices }),
      }),
    }));
  });

  it("skriver meta.selectedDossierIds när dossiers valdes", async () => {
    await persistTelemetryRecord(
      makeParams({ selectedDossierIds: ["stripe-checkout", "clerk-auth"] }),
    );
    expect(createGenerationTelemetryRecord).toHaveBeenCalledTimes(1);
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.selectedDossierIds).toEqual(["stripe-checkout", "clerk-auth"]);
  });

  it("utelämnar nyckeln helt när inga dossiers valdes (tom lista)", async () => {
    await persistTelemetryRecord(makeParams({ selectedDossierIds: [] }));
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta).not.toHaveProperty("selectedDossierIds");
  });

  it("skriver meta.buttonContrast bara när kontrollen hittade något (SM-135, rådgivande)", async () => {
    const finding = { file: "app/page.tsx", line: 7, tag: "Button", background: "variant default (bg-primary)", text: "variant default (text-primary-foreground)", ratio: 1.19 };
    await persistTelemetryRecord(makeParams({ buttonContrastFindings: [finding] }));
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta.buttonContrast).toEqual({
      threshold: 3,
      belowThreshold: 1,
      findings: [{ file: "app/page.tsx", line: 7, tag: "Button", ratio: 1.19 }],
    });
    await persistTelemetryRecord(makeParams({ buttonContrastFindings: [] }));
    expect(createGenerationTelemetryRecord.mock.calls[1][0].meta).not.toHaveProperty("buttonContrast");
  });

  it("utelämnar nyckeln när selectedDossierIds saknas", async () => {
    await persistTelemetryRecord(makeParams());
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta).not.toHaveProperty("selectedDossierIds");
  });

  // Plan 2026-12-08 §5.6, D2: säker standard och varför, bara när den gällde.
  it("skriver meta.interpretationFallback bara när orkestreringen föll till säker standard", async () => {
    await persistTelemetryRecord(makeParams({ orchestrationStreamMeta: { interpretationFallback: { reason: "timeout" } } }));
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta.interpretationFallback).toEqual({ reason: "timeout" });
    await persistTelemetryRecord(makeParams({ orchestrationStreamMeta: { variantId: "corporate-grid" } }));
    expect(createGenerationTelemetryRecord.mock.calls[1][0].meta).not.toHaveProperty("interpretationFallback");
  });
});

// Driftkartan 2026-12-10: staging och lokala byggen delar DEV-databasen, och
// vilken kod som byggde fanns bara i filloggen.
describe("persistTelemetryRecord — miljö och commit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    createGenerationTelemetryRecord.mockResolvedValue({ id: "tel_1" });
  });

  it("stämplar Vercels miljö och kort commit på raden", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "c335dd2523e5f1a7b9d0c4e6f8a2b4c6d8e0f1a3");
    await persistTelemetryRecord(makeParams());
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta.deployment).toEqual({ env: "preview", commit: "c335dd252" });
    vi.unstubAllEnvs();
  });

  it("utan Vercels variabler blir det local och ingen commit", async () => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    await persistTelemetryRecord(makeParams());
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta.deployment).toEqual({ env: "local" });
    vi.unstubAllEnvs();
  });

  it("sparar bara miljönamn och SHA, inget annat ur miljön", () => {
    expect(readDeploymentStamp({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_SHA: "ABCDEF1234567" })).toEqual({
      env: "production",
      commit: "abcdef123",
    });
    expect(readDeploymentStamp({ VERCEL_ENV: "development", VERCEL_GIT_COMMIT_SHA: "not a sha; secret=1" })).toEqual({ env: "local" });
    expect(readDeploymentStamp({ VERCEL_ENV: "my-custom-env" })).toEqual({ env: "local" });
  });
});

// Prod chat 92c84c88: sammanfogningen behöll gamla startsidan två gånger, och
// det gick bara att se i chattmeningen. Nu ska det gå att fråga efter med SQL.
describe("persistTelemetryRecord — filer där modellens version kastades", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createGenerationTelemetryRecord.mockResolvedValue({ id: "tel_1" });
  });

  it("skriver meta.mergeGuard med fil, skäl och vad som fällde den", async () => {
    await persistTelemetryRecord(
      makeParams({
        rejectedShrinks: [{ file: "lib/data.ts", previousSize: 4000, newSize: 900 }],
        rejectedStructural: [
          { file: "app/page.tsx", droppedElements: [{ kind: "video" }, { kind: "form" }] },
        ],
      }),
    );
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta.mergeGuard).toEqual({
      keptPreviousFiles: [
        { file: "lib/data.ts", reason: "shrink", previousSize: 4000, newSize: 900 },
        { file: "app/page.tsx", reason: "structural", droppedKinds: ["video", "form"] },
      ],
    });
  });

  it("utelämnar nyckeln när inget kastades", async () => {
    await persistTelemetryRecord(makeParams({ rejectedShrinks: [], rejectedStructural: [] }));
    await persistTelemetryRecord(makeParams());
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta).not.toHaveProperty("mergeGuard");
    expect(createGenerationTelemetryRecord.mock.calls[1][0].meta).not.toHaveProperty("mergeGuard");
  });
});

describe("persistTelemetryRecord — per-fixer-utfall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createGenerationTelemetryRecord.mockResolvedValue({ id: "tel_1" });
  });

  it("skriver meta.autofix.fixers så varje fixer går att följa upp i efterhand", async () => {
    await persistTelemetryRecord(
      makeParams({
        autoFixFixCount: 5,
        autoFixFixers: [
          {
            fixer: "react-import-fixer",
            category: "mechanical",
            lane: "mechanical",
            count: 3,
            files: ["app/page.tsx"],
          },
          { fixer: "llm-syntax-fixer", category: "llm", count: 2 },
        ],
      }),
    );

    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.autofix.fixers).toEqual([
      {
        fixer: "react-import-fixer",
        category: "mechanical",
        lane: "mechanical",
        count: 3,
        files: ["app/page.tsx"],
      },
      { fixer: "llm-syntax-fixer", category: "llm", count: 2 },
    ]);
    // Aggregatet ska finnas kvar — `fixers` kompletterar, ersätter inte.
    expect(arg.meta.autofix.fixCount).toBe(5);
  });

  it("utelämnar fixers när ingen fixer ingrep (håller meta jämförbart över tid)", async () => {
    await persistTelemetryRecord(makeParams({ autoFixFixers: [] }));
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.autofix).not.toHaveProperty("fixers");
  });

  it("utelämnar fixers när anroparen inte skickar med dem alls", async () => {
    await persistTelemetryRecord(makeParams());
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.autofix).not.toHaveProperty("fixers");
  });
});

describe("persistTelemetryRecord — variant_id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createGenerationTelemetryRecord.mockResolvedValue({ id: "tel_1" });
  });

  it("trådar orchestrationStreamMeta.variantId till telemetriraden", async () => {
    await persistTelemetryRecord(
      makeParams({ orchestrationStreamMeta: { variantId: "corporate-grid" } }),
    );
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.variantId).toBe("corporate-grid");
  });

  it("skriver null när meta saknar variantId (legacy-snapshot/eval)", async () => {
    await persistTelemetryRecord(makeParams({ orchestrationStreamMeta: null }));
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.variantId).toBeNull();
  });

  it("normaliserar tom/whitespace-variantId till null", async () => {
    await persistTelemetryRecord(
      makeParams({ orchestrationStreamMeta: { variantId: "   " } }),
    );
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.variantId).toBeNull();
  });
});

describe("persistTelemetryRecord — streamMs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createGenerationTelemetryRecord.mockResolvedValue({ id: "tel_1" });
  });

  it("skriver meta.streamMs från den direkta strömmätningen", async () => {
    await persistTelemetryRecord(makeParams({ streamMs: 45_600 }));
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.streamMs).toBe(45_600);
  });

  it("klamrar negativa värden till 0", async () => {
    await persistTelemetryRecord(makeParams({ streamMs: -12 }));
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.streamMs).toBe(0);
  });

  it("behåller postStreamSteps och övriga meta-nycklar (motprov)", async () => {
    await persistTelemetryRecord(
      makeParams({
        streamMs: 1_000,
        finalizeStepTelemetry: {
          autofix: { status: "done", durationMs: 40 },
        },
        selectedDossierIds: ["stripe-checkout"],
      }),
    );
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.streamMs).toBe(1_000);
    expect(arg.meta.postStreamSteps).toEqual({
      autofix: { durationMs: 40, status: "done" },
    });
    expect(arg.meta.selectedDossierIds).toEqual(["stripe-checkout"]);
    expect(arg.meta.finalizePath).toBe("full");
    expect(arg.meta.autofix.fixCount).toBe(0);
  });
});

describe("persistTelemetryRecord — källkvitto", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createGenerationTelemetryRecord.mockResolvedValue({ id: "tel_1" });
  });

  it("skriver meta.sources när kvittot har rader", async () => {
    const sources = [
      {
        kind: "ui-recipe",
        id: "hero-01",
        origin: "shadcn-official",
        reason: "hero match; source-code",
        authority: "mönster",
        reachedPrompt: true,
      },
    ];
    await persistTelemetryRecord(
      makeParams({ orchestrationStreamMeta: { sources } }),
    );
    const arg = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(arg.meta.sources).toEqual(sources);
  });

  it("persists seen IDs and source outcomes independently of pre-build prompt sources", async () => {
    const recipeDiscovery = {
      browsed: [{ group: "contact", offset: 0, status: "items", ids: ["one", "two"] }],
      sources: [{ id: "two", status: "unavailable", sectionIndex: 0 }],
    };
    await persistTelemetryRecord(makeParams({ orchestrationStreamMeta: { recipeDiscovery } }));
    const saved = createGenerationTelemetryRecord.mock.calls[0][0].meta;
    expect(saved.recipeDiscovery).toEqual(recipeDiscovery);
    expect(saved.sources).toBeUndefined();
  });

  it("H07: writes registry sources the generator read to the receipt with registry, licence and digests", async () => {
    const prebuilt = { kind: "dossier", id: "contact", origin: "core", reason: "capability-match", authority: "krav", reachedPrompt: true };
    const fileDigests = { "section.tsx": "a".repeat(64) };
    const recipeDiscovery = {
      browsed: [{ group: "contact", offset: 0, sectionIndex: 0, status: "items", ids: ["@klarhimmel/contact-1", "two"] }],
      sources: [
        { id: "two", status: "unavailable", sectionIndex: 0 },
        { id: "@klarhimmel/contact-1", status: "section-files", sectionIndex: 0, registry: "@klarhimmel",
          license: { id: "MIT", status: "claimed" }, fileDigests },
        { id: "chart-area-default", status: "complete", sectionIndex: null, registry: "@shadcn", license: null, fileDigests },
      ],
    };
    await persistTelemetryRecord(makeParams({ orchestrationStreamMeta: { sources: [prebuilt], recipeDiscovery } }));
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta.sources).toEqual([
      prebuilt,
      { kind: "ui-recipe", id: "@klarhimmel/contact-1", origin: "klarhimmel", reason: "read by generator; section-files",
        authority: "mönster", reachedPrompt: true, license: { id: "MIT", status: "claimed" }, fileDigests },
      { kind: "ui-recipe", id: "chart-area-default", origin: "shadcn-official", reason: "read by generator; complete",
        authority: "mönster", reachedPrompt: true, license: null, fileDigests },
    ]);
  });

  it("skriver variantSelection bredvid det befintliga källkvittot", async () => {
    const variantSelection = {
      source: "hint-fallback", score: null, runnerUpScore: null, margin: null,
      hintId: "nature-flow", finalId: "nature-flow", changedFromHint: false,
      templateDecision: { status: "abstained", templateId: null, reason: "Ingen positiv träff." },
    };
    await persistTelemetryRecord(makeParams({ orchestrationStreamMeta: { variantSelection } }));
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta.variantSelection).toEqual(variantSelection);
  });

  it("keeps budget estimates separate from provider usage and preserves legacy receipts", async () => {
    const dynamicContextPruning = {
      budgetTokens: 900, usedTokens: 912, keptBlockKeys: ["must_have"],
      truncatedBlockKeys: ["must_have"], droppedBlockKeys: ["variant_template_inspiration"],
    };
    await persistTelemetryRecord(makeParams({ orchestrationStreamMeta: { dynamicContextPruning } }));
    const record = createGenerationTelemetryRecord.mock.calls[0][0];
    expect(record.meta.dynamicContextPruning).toEqual(dynamicContextPruning);
    expect(record.promptTokens).toBeNull();
    await persistTelemetryRecord(makeParams());
    expect(createGenerationTelemetryRecord.mock.calls[1][0].meta).not.toHaveProperty("dynamicContextPruning");
  });

  it("utelämnar nyckeln när sources är tom eller saknas", async () => {
    await persistTelemetryRecord(
      makeParams({ orchestrationStreamMeta: { sources: [] } }),
    );
    expect(createGenerationTelemetryRecord.mock.calls[0][0].meta).not.toHaveProperty(
      "sources",
    );

    await persistTelemetryRecord(makeParams());
    expect(createGenerationTelemetryRecord.mock.calls[1][0].meta).not.toHaveProperty(
      "sources",
    );
  });
});
