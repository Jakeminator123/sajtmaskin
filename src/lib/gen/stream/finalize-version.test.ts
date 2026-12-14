import { beforeEach, describe, expect, it, vi } from "vitest";

const runAutoFix = vi.hoisted(() => vi.fn());
const runLlmFixer = vi.hoisted(() => vi.fn());
const validateAndFix = vi.hoisted(() => vi.fn());
const checkCrossFileImports = vi.hoisted(() => vi.fn());
const runProjectSanityChecks = vi.hoisted(() => vi.fn());
const expandUrls = vi.hoisted(() => vi.fn());
const materializeImages = vi.hoisted(() => vi.fn());
const runVerifierPass = vi.hoisted(() => vi.fn());
const isVerifierPassEnabled = vi.hoisted(() => vi.fn());
const buildPreviewHtml = vi.hoisted(() => vi.fn());
const repairGeneratedFiles = vi.hoisted(() => vi.fn());
const buildCompleteProject = vi.hoisted(() => vi.fn());
const projectAssembly = vi.hoisted(() => ({ implementation: null as null |
  typeof import("@/lib/gen/export/project-scaffold").buildCompleteProject }));
const addAssistantMessageAndCreateDraftVersion = vi.hoisted(() => vi.fn());
const addAssistantMessageAndUpdateExistingVersion = vi.hoisted(() => vi.fn());
const updateChatOrchestrationSnapshot = vi.hoisted(() => vi.fn());
const getChatOrchestrationSnapshot = vi.hoisted(() => vi.fn());
const getKnownBrokenImageReplacements = vi.hoisted(() => vi.fn());
const addMessage = vi.hoisted(() => vi.fn());
const deleteEngineMessage = vi.hoisted(() => vi.fn());
const logGeneration = vi.hoisted(() => vi.fn());
const failVersionVerification = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const createGenerationTelemetryRecord = vi.hoisted(() => vi.fn());
const mergeVersionFilesWithWarnings = vi.hoisted(() => vi.fn());
const validateGeneratedCode = vi.hoisted(() => vi.fn());
const emitBusEvent = vi.hoisted(() => vi.fn());
const subscribeEventBus = vi.hoisted(() => vi.fn());
const recordPhaseDuration = vi.hoisted(() => vi.fn());
const observePhase = vi.hoisted(() => vi.fn(async (_params: unknown, run: () => unknown) => run()));
const incPartialFileRepair = vi.hoisted(() => vi.fn());

// Mock the FEATURES gate so optional dossier RAG / recurring-patterns
// blocks stay deterministic in tests. The repair-pass / verifier-rerun /
// merge-syntax-escalation flags were inlined 2026-04-28 and no longer
// need overrides here.
vi.mock("@/lib/config", async () => {
  const actual = await vi.importActual<typeof import("@/lib/config")>("@/lib/config");
  return {
    ...actual,
    FEATURES: {
      ...actual.FEATURES,
      recurringPatternsInMainPrompt: false,
      useErrorLogRag: false,
    },
  };
});

vi.mock("@/lib/gen/autofix/pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/autofix/pipeline")>();
  return {
    ...actual,
    runAutoFix,
  };
});

vi.mock("@/lib/gen/autofix/llm-fixer", () => ({
  runLlmFixer,
}));

vi.mock("@/lib/gen/autofix/validate-and-fix", () => ({
  validateAndFix,
}));

vi.mock("@/lib/gen/autofix/rules/cross-file-import-checker", () => ({
  checkCrossFileImports,
}));

vi.mock("@/lib/gen/validation/project-sanity", () => ({
  runProjectSanityChecks,
}));

vi.mock("@/lib/gen/url-compress", () => ({
  expandUrls,
}));

vi.mock("@/lib/gen/post-process/image-materializer", () => ({
  materializeImages,
}));

vi.mock("@/lib/gen/verify/verifier-pass", () => ({
  isVerifierPassEnabled,
  runVerifierPass,
  formatVerifierFindingsAsFixerErrors: (findings: {
    blocking: Array<{ id: string; detail: string }>;
  }) => findings.blocking.map((f) => `[verifier:${f.id}] ${f.detail}`),
  // SAJ-61 c5: file-path extractor consumed by `verifier-phase` to seed
  // `runLlmRepairGate({ requiredFiles })`. The unit tests don't care
  // about the exact list, just that the export exists.
  extractFilePathsFromVerifierFindings: () => [] as string[],
  // Deterministic import pre-fix hooks (verifier-phase). Stubbed inert here so
  // the finalize tests keep exercising the LLM repair loop unchanged; the
  // pre-fix behaviour has its own focused suite in `verifier-phase.test.ts`.
  parseUndefinedJsxSymbolFinding: () => null,
  parseImportRepairRefsFromFinding: () => [] as Array<{ file: string; symbol: string }>,
  checkUndefinedJsxSymbols: () => [],
  // The runner leaves this marker out of the chat receipt ("the review could
  // not run" is not a finding about the site).
  VERIFIER_LLM_UNAVAILABLE_FINDING_ID: "verifier-llm-unavailable",
  // Confirmation-rerun availability receipt. Legacy mocks omit the field and
  // stay completed (same helper as production).
  didVerifierLlmComplete: (result: { llmAvailability?: string }) =>
    result.llmAvailability !== "unavailable" && result.llmAvailability !== "skipped",
  applyFirstPassLlmAvailability: (
    pass: { llmAvailability?: string },
    blocking: Array<{ id: string; detail: string }>,
  ) =>
    pass.llmAvailability === "unavailable" && blocking.length === 0
      ? [
          {
            id: "verifier-llm-unavailable",
            detail:
              "LLM verifier did not complete (provider error, timeout, or invalid structured output).",
          },
        ]
      : blocking,
  // Tier-3 policy filter — inert here (identity) so these tests keep asserting
  // the unfiltered verifier→repair flow. Its own behaviour is covered in
  // `verifier-pass.test.ts`.
  suppressTier3StrippedImportFindings: <T>(findings: T) => findings,
}));

vi.mock("@/lib/gen/preview/build-preview-document", () => ({
  buildPreviewHtml,
}));

vi.mock("@/lib/gen/autofix/repair-generated-files", () => ({
  repairGeneratedFiles,
}));

vi.mock("@/lib/gen/export/project-scaffold", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/export/project-scaffold")>();
  projectAssembly.implementation = actual.buildCompleteProject;
  return {
    ...actual,
    buildCompleteProject,
  };
});

vi.mock("@/lib/gen/export/project-scaffold-ui-reader", () => ({
  collectRequiredUiComponents: vi.fn().mockReturnValue([]),
}));

const chatHasImportedRepoVersion = vi.hoisted(() => vi.fn());
const getLatestVersion = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/chat-repository-pg", () => ({
  addAssistantMessageAndCreateDraftVersion,
  addAssistantMessageAndUpdateExistingVersion,
  updateChatOrchestrationSnapshot,
  getChatOrchestrationSnapshot,
  getLatestVersion,
  getVersionById,
  getKnownBrokenImageReplacements,
  addMessage,
  deleteEngineMessage,
  logGeneration,
  failVersionVerification,
  chatHasImportedRepoVersion,
}));

const pruneStaleVersionErrorLogs = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/version-errors", () => ({
  createEngineVersionErrorLogs,
  pruneStaleVersionErrorLogs,
}));

vi.mock("@/lib/db/services/generation-telemetry", () => ({
  createGenerationTelemetryRecord,
}));

vi.mock("@/lib/gen/version-file-merge", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/gen/version-file-merge")>(),
  mergeVersionFilesWithWarnings,
}));

vi.mock("@/lib/gen/retry/validate-syntax", () => ({
  validateGeneratedCode,
}));

vi.mock("@/lib/logging/event-bus", () => ({
  emit: emitBusEvent,
  subscribe: subscribeEventBus,
}));

const devLogAppend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend,
}));

vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  warnLog: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  db: new Proxy(
    {},
    {
      get() {
        return vi.fn();
      },
    },
  ),
  dbConfigured: false,
}));

vi.mock("@/lib/gen/scaffolds/scaffold-aware-retry", () => ({
  inferScaffoldRetrySuggestion: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/observability/metrics", () => ({
  recordPhaseDuration,
  observePhase,
  incPartialFileRepair,
}));

import { finalizeAndSaveVersion } from "./finalize-version";
import { resolveFinalizePathPolicy, resolveVerifierPassPolicy } from "./finalize-version/policy";
import { persistOrchestrationSnapshot } from "./finalize-version/persist-side-effects";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { GenerationFinalizeInput } from "@/lib/gen/generation-input-package";
import { buildOrchestrationContract } from "@/lib/gen/orchestration-contract";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { serializeProjectCandidateForVerifier } from "./finalize-merge";
import { appendStreamWarning } from "@/lib/builder/stream-warning";
import { parseGenerationContent } from "@/components/builder/chat/generation-content";

const BASIC_GENERATED_CONTENT =
  '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```';

/** Fixture source bytes after the existing model/validation phases, not a parser override. */
function mockFinalizeEmissions(files: CodeFile[]): string {
  const content = serializeCodeProject(files);
  runAutoFix.mockResolvedValue({ fixedContent: content, fixes: [], warnings: [], dependencies: [] });
  validateAndFix.mockResolvedValue({ content, hadErrors: false, fixerUsed: false, fixerImproved: false,
    errorsBefore: 0, errorsAfter: 0, passes: 1, status: "passed", pipelineError: null, earlyStopReason: null });
  materializeImages.mockResolvedValue({ content, replacedCount: 0, skippedCount: 0,
    resolvedUrls: new Set<string>(), queries: [] });
  return content;
}

function baseBuildSpec(overrides: Partial<BuildSpec> = {}): BuildSpec {
  return {
    buildIntent: "website",
    generationMode: "init",
    changeScope: "redesign",
    scaffoldId: null,
    routePlanSummary: "prompt:one-page:/",
    stylePack: "brand-led",
    qualityTarget: "premium",
    stage: "design",
    verificationPolicy: "standard",
    contextPolicy: "normal",
    referenceCategories: ["marketing-sites"],
    forbiddenPatterns: ["leave_bracket_placeholders"],
    tokenBudgets: {
      scaffoldChars: 36_000,
      refsChars: 12_000,
      systemContextChars: 48_000,
    },
    routeRealization: {
      mode: "full",
      primaryRoutePath: "/",
      fullRoutePaths: ["/"],
      shellRoutePaths: [],
    },
    ...overrides,
  };
}

describe("finalizeAndSaveVersion", () => {
  beforeEach(() => {
    runAutoFix.mockReset();
    runLlmFixer.mockReset();
    validateAndFix.mockReset();
    checkCrossFileImports.mockReset();
    runProjectSanityChecks.mockReset();
    expandUrls.mockReset();
    materializeImages.mockReset();
    runVerifierPass.mockReset();
    buildPreviewHtml.mockReset();
    repairGeneratedFiles.mockReset();
    buildCompleteProject.mockReset();
    addAssistantMessageAndCreateDraftVersion.mockReset();
    addAssistantMessageAndUpdateExistingVersion.mockReset();
    updateChatOrchestrationSnapshot.mockReset();
    getChatOrchestrationSnapshot.mockReset();
    getKnownBrokenImageReplacements.mockReset();
    chatHasImportedRepoVersion.mockReset();
    chatHasImportedRepoVersion.mockResolvedValue(false);
    getLatestVersion.mockReset();
    getLatestVersion.mockResolvedValue(null);
    getVersionById.mockReset();
    getVersionById.mockResolvedValue(null);
    addMessage.mockReset();
    deleteEngineMessage.mockReset();
    logGeneration.mockReset();
    failVersionVerification.mockReset();
    createEngineVersionErrorLogs.mockReset();
    pruneStaleVersionErrorLogs.mockReset();
    pruneStaleVersionErrorLogs.mockResolvedValue(0);
    createGenerationTelemetryRecord.mockReset();
    mergeVersionFilesWithWarnings.mockReset();
    validateGeneratedCode.mockReset();
    emitBusEvent.mockReset();
    subscribeEventBus.mockReset();
    recordPhaseDuration.mockReset();
    observePhase.mockClear();
    observePhase.mockImplementation(async (_params: unknown, run: () => unknown) => run());
    incPartialFileRepair.mockReset();

    runAutoFix.mockResolvedValue({
      fixedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      fixes: [],
      warnings: [],
      dependencies: [],
    });
    runLlmFixer.mockResolvedValue({
      fixedContent: "",
      fixedFiles: [],
      missingFiles: [],
      partial: false,
      success: false,
      durationMs: 0,
    });
    validateAndFix.mockResolvedValue({
      content:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      hadErrors: false,
      fixerUsed: false,
      fixerImproved: false,
      errorsBefore: 0,
      errorsAfter: 0,
      passes: 1,
      status: "passed",
      pipelineError: null,
      earlyStopReason: null,
    });
    expandUrls.mockImplementation((value: string) => value);
    materializeImages.mockResolvedValue({
      content:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      replacedCount: 0,
      skippedCount: 0,
      resolvedUrls: new Set<string>(),
      queries: [],
    });
    isVerifierPassEnabled.mockReturnValue(true);
    runVerifierPass.mockResolvedValue({
      blocking: [],
      quality: [],
    });
    mergeVersionFilesWithWarnings.mockImplementation((_base: unknown, files: unknown) => ({
      files,
      warnings: [],
    }));
    checkCrossFileImports.mockImplementation((files: unknown) => ({
      files,
      fixes: [],
    }));
    repairGeneratedFiles.mockImplementation((files: unknown) => ({
      files,
      fixes: [],
    }));
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    // A2 verifies the assembled candidate, not a fake parser projection.
    // Use the actual local assembler so package/config/env preparation remains visible.
    buildCompleteProject.mockImplementation(projectAssembly.implementation!);
    validateGeneratedCode.mockResolvedValue({
      valid: true,
      errors: [],
    });
    runProjectSanityChecks.mockReturnValue({
      valid: true,
      issues: [],
    });
    addAssistantMessageAndCreateDraftVersion.mockResolvedValue({
      message: { id: "msg_1" },
      version: { id: "ver_1" },
    });
    addAssistantMessageAndUpdateExistingVersion.mockResolvedValue({
      message: { id: "msg_1" },
      version: { id: "ver_1" },
    });
    updateChatOrchestrationSnapshot.mockResolvedValue(true);
    getChatOrchestrationSnapshot.mockResolvedValue(null);
    getKnownBrokenImageReplacements.mockResolvedValue({});
    addMessage.mockResolvedValue({ id: "orphan_msg" });
    deleteEngineMessage.mockResolvedValue(true);
    logGeneration.mockResolvedValue({});
    failVersionVerification.mockResolvedValue({});
    createEngineVersionErrorLogs.mockResolvedValue([]);
    createGenerationTelemetryRecord.mockResolvedValue({ id: "telemetry_1" });
  });

  describe("atomic bootstrap threading", () => {
    function input(): GenerationFinalizeInput {
      const buildSpec = baseBuildSpec();
      const routePlan = { provenance: { primarySource: "prompt" as const, sources: ["prompt" as const] },
        siteType: "one-page" as const, reason: "decided", routes: [] };
      return { buildSpec, routePlan, resolvedScaffold: null, lineageHash: "decided-lineage", variantId: null,
        orchestrationContract: buildOrchestrationContract({ buildSpec, routePlan, resolvedScaffold: null }),
        dossierSelection: { selected: [], poolSize: 0, byCapability: {} },
        preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
        removedCapabilities: [], removedDossierIds: [] };
    }
    const args = () => ({ accumulatedContent: BASIC_GENERATED_CONTENT, chatId: "chat_1", model: "gpt-5.4",
      urlMap: {}, startedAt: Date.now() - 500, resolvedScaffold: null });

    it.each([
      "scoped", "paraphrased", "mixed", "ambiguous", "unquoted address", "preserved",
      "preserved separately", "negated", "invalid revision",
    ] as const)(
      "uses the grounded contact form decision through finalize (%s)", async (kind) => {
        const destination = "klickbara mejlet press@example.org och telefonnumret +46 8 123 45 67";
        const order = "På /press vill jag ha " + destination + " i stället för formuläret för pressförfrågningar.";
        const evidence = kind === "paraphrased"
          ? "För pressförfrågningar på /press väljer jag direktkontakt via " + destination + ". Formuläret behövs inte längre."
          : kind === "preserved"
            ? "Behåll formuläret för pressförfrågningar på /press och visa även " + destination + "."
            : kind === "negated"
              ? "Formuläret för pressförfrågningar på /press ska inte ersättas. Visa även " + destination + "."
              : order;
        const extra = "Ändra också rubriken till Ny pressida.";
        const keep = "Behåll formuläret för pressförfrågningar precis som det är.";
        const originalPrompt = evidence + (kind === "mixed" ? " " + extra : kind === "preserved separately" ? " " + keep : "");
        const form = '<form aria-label="Pressförfrågningar"><input type="email"/><textarea name="message"/></form>';
        const search = '<form role="search"><input type="search"/><button>Sök</button></form>';
        const events = '<form aria-label="Eventförfrågningar"><input type="email"/><textarea name="message"/></form>';
        const home = { path: "app/page.jsx", language: "jsx",
          content: 'export default function Home(){return <footer><a href="mailto:hej@example.org">hej@example.org</a></footer>}' };
        const target = { path: "app/press/page.jsx", language: "jsx", content:
          'export default function Press(){return <main><h1>Pressida</h1><section id="kontakt">'
          + form + search + events + (kind === "ambiguous" ? form : "") + '</section></main>}' };
        const edit = {
          action: "replace" as const, kind: "form" as const, route: "/press", instance: "pressförfrågningar",
          evidence, destination, contactLinks: { email: kind === "unquoted address" ? "inferred@example.org" : "press@example.org", phone: "+46 8 123 45 67" },
        };
        const generationInput = { ...input(), buildSpec: baseBuildSpec({ generationMode: "followUp" }),
          customerIntent: { subject: null, requested: kind === "mixed" ? [{ capability: null, evidence: extra, description: "Ny rubrik" }] : [],
            excluded: [], preserve: kind === "preserved separately" ? [{ evidence: keep, description: "Behåll formuläret" }] : [],
            references: [], structuralEdits: [edit] } };
        const links = '<p><a href="mailto:press@example.org">press@example.org</a> · <a href="tel:+4681234567">+46 8 123 45 67</a></p>';
        const preserveForm = kind === "preserved" || kind === "preserved separately" || kind === "negated";
        const candidate = { ...target, content: preserveForm ? target.content.replace(form, links) :
          target.content.replace("Pressida", "Ny pressida").replace(form, kind === "mixed" ? links : form) };
        chatHasImportedRepoVersion.mockResolvedValueOnce(true);
        const merge = await vi.importActual<typeof import("@/lib/gen/version-file-merge")>("@/lib/gen/version-file-merge");
        mergeVersionFilesWithWarnings.mockImplementation(merge.mergeVersionFilesWithWarnings);
        await finalizeAndSaveVersion({
          ...args(), generationInput, accumulatedContent: mockFinalizeEmissions([candidate]),
          previousFiles: [home, target], originalPrompt, previousVersionId: "v-source",
          previousFilesRevision: kind === "invalid revision" ? "unverified" : "b".repeat(32),
        });
        const [, summary, bytes, options] = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
        const saved = JSON.parse(bytes) as CodeFile[];
        if (kind === "scoped" || kind === "paraphrased") {
          expect(saved).toEqual(expect.arrayContaining([home, { ...target, content: target.content.replace(form, links) }]));
          expect(options.contactFormEdit).toEqual(edit);
          expect(summary).toContain("Jag ersatte kontaktformuläret på /press");
        } else {
          expect(saved).toEqual(expect.arrayContaining([home, preserveForm ? target : candidate]));
          expect(options.contactFormEdit).toBeUndefined();
        }
      },
    );

    it("carries the explicit order through the generation package, real preflight and saved version", async () => {
      const { resolveOrchestrationBase } = await import("@/lib/gen/orchestrate/resolve-base");
      const { buildGenerationInputPackage } = await import("@/lib/gen/orchestrate/generation-package");
      const choice = { kind: "video", placement: "after-title", url: "https://example.test/selected.mp4" } as const;
      const order = { source: { versionId: "v1", filesRevision: "a".repeat(32) },
        base: { versionId: "v2", filesRevision: "b".repeat(32) }, choice };
      const prompt = "Tillämpa herovalet från v1 på startsidan.";
      const base = await resolveOrchestrationBase({ prompt, buildIntent: "website", scaffoldMode: "off",
        generationMode: "followUp", previousFilesCount: 2 }, { includeRemoteUiRecipes: false });
      expect(base.buildSpec.initBuildChoices).toBeUndefined();
      const generationInput = buildGenerationInputPackage(base, { prompt, confirmedHeroOrder: order }, {
        engineSystemPrompt: "", dynamicContext: "", dynamicContextBlocks: [],
        dynamicContextPruning: { budgetTokens: 100, usedTokens: 0, keptBlockKeys: [], droppedBlockKeys: [] },
        variantId: null, variantSelection: { source: "hash", score: null, runnerUpScore: null, margin: null, hintId: null, finalId: null, changedFromHint: false },
        variantTemplateId: null, variantTemplateReferenceAttachments: [],
      });
      const page = { path: "src/app/page.tsx", language: "tsx",
        content: 'export default function Page(){return <main><section data-sajtmaskin-hero=""><div className="grid lg:grid-cols-2"><video data-sajtmaskin-hero-media="" controls src="'
          + choice.url + '"/><h1>Kafé</h1></div></section></main>}' };
      const accumulatedContent = mockFinalizeEmissions([page]);
      await finalizeAndSaveVersion({ ...args(), generationInput, accumulatedContent });
      const [, , bytes, opts] = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      const writtenPage = (JSON.parse(bytes) as CodeFile[]).find((file) => file.path.endsWith("app/page.tsx"))!.content;
      expect(writtenPage).toContain(choice.url);
      expect(writtenPage).toContain("lg:grid-cols-1");
      expect(writtenPage.indexOf("<video")).toBeGreaterThan(writtenPage.indexOf("<h1"));
      expect(opts.confirmedHeroOrder).toEqual(order);
      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(expect.objectContaining({
        assessedFilesJson: bytes, meta: expect.objectContaining({ buildSpec: expect.objectContaining({ initBuildChoices: { heroChoice: choice } }) }),
      }));
    });
    it("passes decided typed inputs and actual observations to the atomic creator before post-commit work", async () => {
      const generationInput = input();
      const result = await finalizeAndSaveVersion({ ...args(), generationInput,
        buildSpec: baseBuildSpec({ stage: "integrations" }),
        willRunQualityGate: true, qualityGatePlanned: true });
      const bootstrap = addAssistantMessageAndCreateDraftVersion.mock.calls[0][3].finalizeBootstrap;
      expect(bootstrap).toMatchObject({ source: "trusted_new_finalize", scopeId: "decided-lineage:root",
        willRunQualityGate: true, qualityGatePlanned: true, finalize: [] });
      expect(bootstrap.buildSpec).toBe(generationInput.buildSpec);
      expect(bootstrap.preflight.previewStart).toBe(result.preflight.previewStart);
      expect(bootstrap.finalize).toEqual(result.repairLedger?.exportInvocations("chat_1", "decided-lineage:root"));
      expect(addAssistantMessageAndCreateDraftVersion.mock.invocationCallOrder[0])
        .toBeLessThan(createGenerationTelemetryRecord.mock.invocationCallOrder[0]);
      expect(addAssistantMessageAndUpdateExistingVersion).not.toHaveBeenCalled();
    });

    it.each(["legacy", "replace", "repair"])("does not bootstrap %s", async (mode) => {
      await finalizeAndSaveVersion({ ...args(), generationInput: mode === "legacy" ? undefined : input(),
        targetVersionId: mode === "replace" ? "ver_1" : undefined, repairPassIndex: mode === "repair" ? 1 : 0 });
      const options = (mode === "replace" ? addAssistantMessageAndUpdateExistingVersion.mock.calls[0][4]
        : addAssistantMessageAndCreateDraftVersion.mock.calls[0][3]);
      expect(options.finalizeBootstrap).toBeUndefined();
    });

    it("propagates creation/receipt failure without running post-persist completion", async () => {
      addAssistantMessageAndCreateDraftVersion.mockRejectedValueOnce(new Error("receipt unavailable"));
      await expect(finalizeAndSaveVersion({ ...args(), generationInput: input() })).rejects.toThrow("receipt unavailable");
      expect(createGenerationTelemetryRecord).not.toHaveBeenCalled();
      expect(logGeneration).not.toHaveBeenCalled();
      expect(updateChatOrchestrationSnapshot).not.toHaveBeenCalled();
    });
  });

  describe("verifier package.json imported-repo detection", () => {
    const importedPackage = {
      name: "imported-vite-app",
      version: "1.0.0",
      scripts: { dev: "vite", build: "vite build" },
      dependencies: { vite: "^7.0.0" },
    };
    const importedFiles = [
      {
        path: "package.json",
        content: JSON.stringify(importedPackage, null, 2),
        language: "json",
      },
      {
        path: "src/app/page.tsx",
        content:
          "export default function Page() { return <main><h1>Imported project</h1></main>; }",
        language: "tsx",
      },
    ];
    const importedContent = importedFiles
      .map((file) => `\`\`\`${file.language} file="${file.path}"\n${file.content}\n\`\`\``)
      .join("\n\n");

    function mockImportedContentThroughFinalize(): void {
      runAutoFix.mockResolvedValueOnce({
        fixedContent: importedContent,
        fixes: [],
        warnings: [],
        dependencies: [],
      });
      validateAndFix.mockResolvedValueOnce({
        content: importedContent,
        hadErrors: false,
        fixerUsed: false,
        fixerImproved: false,
        errorsBefore: 0,
        errorsAfter: 0,
        passes: 1,
        status: "passed",
        pipelineError: null,
        earlyStopReason: null,
      });
    }

    function verifierPackage(): Record<string, unknown> {
      const verifierContent = runVerifierPass.mock.calls[0]?.[0] as string;
      const packageFile = parseCodeProject(verifierContent).files.find(
        (file) => file.path === "package.json",
      );
      expect(packageFile).toBeDefined();
      return JSON.parse(packageFile!.content) as Record<string, unknown>;
    }

    it("fails closed after the shared lookup error and latches imported mode", async () => {
      mockImportedContentThroughFinalize();
      chatHasImportedRepoVersion
        .mockRejectedValueOnce(new Error("temporary imported-repo lookup failure"))
        .mockResolvedValueOnce(true);

      await finalizeAndSaveVersion({
        accumulatedContent: importedContent,
        chatId: "chat_imported_lookup_retry",
        model: "gpt-5.4",
        buildSpec: baseBuildSpec(),
        previousFiles: importedFiles,
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(chatHasImportedRepoVersion).toHaveBeenCalledTimes(1);
      expect(verifierPackage()).toEqual(importedPackage);
      expect(buildCompleteProject).not.toHaveBeenCalled();
      expect(devLogAppend).toHaveBeenCalledWith(
        "in-progress",
        expect.objectContaining({
          type: "preflight.imported-repo-lookup-failed",
          chatId: "chat_imported_lookup_retry",
          fallback: "imported-repo-mode",
        }),
      );
    });

    it("latches an imported decision so a later lookup failure cannot enable baseline mutation", async () => {
      mockImportedContentThroughFinalize();
      chatHasImportedRepoVersion
        .mockResolvedValueOnce(true)
        .mockRejectedValueOnce(new Error("must not perform a second lookup"));

      await finalizeAndSaveVersion({
        accumulatedContent: importedContent,
        chatId: "chat_imported_latched",
        model: "gpt-5.4",
        buildSpec: baseBuildSpec(),
        previousFiles: importedFiles,
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(chatHasImportedRepoVersion).toHaveBeenCalledTimes(1);
      expect(verifierPackage()).toEqual(importedPackage);
      expect(buildCompleteProject).not.toHaveBeenCalled();
    });

    it("keeps an imported manifest verbatim when shared detection fails", async () => {
      mockImportedContentThroughFinalize();
      chatHasImportedRepoVersion
        .mockRejectedValueOnce(new Error("verifier lookup failed"))
        .mockRejectedValueOnce(new Error("preflight retry failed"));

      await finalizeAndSaveVersion({
        accumulatedContent: importedContent,
        chatId: "chat_imported_unknown",
        model: "gpt-5.4",
        buildSpec: baseBuildSpec(),
        previousFiles: importedFiles,
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(chatHasImportedRepoVersion).toHaveBeenCalledTimes(1);
      expect(verifierPackage()).toEqual(importedPackage);
      expect(buildCompleteProject).not.toHaveBeenCalled();
      expect(devLogAppend).toHaveBeenCalledWith(
        "in-progress",
        expect.objectContaining({
          type: "preflight.imported-repo-lookup-failed",
          chatId: "chat_imported_unknown",
          fallback: "imported-repo-mode",
        }),
      );
    });

    it.each([true, false])("passes imported=%s to the autofix calls before preflight", async (imported) => {
      mockImportedContentThroughFinalize();
      chatHasImportedRepoVersion.mockResolvedValue(imported);

      await finalizeAndSaveVersion({
        accumulatedContent: importedContent,
        chatId: "chat_autofix_lane",
        model: "gpt-5.4",
        buildSpec: baseBuildSpec(),
        previousFiles: importedFiles,
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      // The pre-phase autofix and validateAndFix see the model's re-emitted
      // repo manifest before preflight; the dependency validator needs the flag.
      expect(chatHasImportedRepoVersion).toHaveBeenCalledTimes(1);
      expect(runAutoFix.mock.calls[0]?.[1]?.verbatimRepo).toBe(imported ? true : undefined);
      expect(validateAndFix.mock.calls[0]?.[1]?.verbatimRepo).toBe(imported ? true : undefined);
    });

    it("keeps the baseline verifier merge when the lookup confirms an own-engine project", async () => {
      mockImportedContentThroughFinalize();
      chatHasImportedRepoVersion.mockResolvedValue(false);

      await finalizeAndSaveVersion({
        accumulatedContent: importedContent,
        chatId: "chat_own_engine_lookup",
        model: "gpt-5.4",
        buildSpec: baseBuildSpec(),
        previousFiles: importedFiles,
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      const pkg = verifierPackage() as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      expect(pkg.dependencies?.next).toBeDefined();
      expect(pkg.dependencies?.react).toBeDefined();
      expect(pkg.devDependencies?.tailwindcss).toBeDefined();
      expect(chatHasImportedRepoVersion).toHaveBeenCalledTimes(1);
      expect(buildCompleteProject).toHaveBeenCalled();
    });
  });

  it("replaces known dead image URLs before persisting the next version", async () => {
    const deadUrl =
      "https://images.unsplash.com/photo-1518709268805-4e9042af2176?w=1200&h=800&fit=crop";
    const replacementUrl = "https://images.unsplash.com/photo-1647164789794?w=1200&h=800&fit=crop";
    const content = `\`\`\`tsx file="src/app/page.tsx"
export default function Page() {
  return <img src="${deadUrl}" alt="Neon glassblowing studio" />;
}
\`\`\``;
    runAutoFix.mockResolvedValueOnce({
      fixedContent: content,
      fixes: [],
      warnings: [],
      dependencies: [],
    });
    validateAndFix.mockResolvedValueOnce({
      content,
      hadErrors: false,
      fixerUsed: false,
      fixerImproved: false,
      errorsBefore: 0,
      errorsAfter: 0,
      passes: 1,
      status: "passed",
      pipelineError: null,
      earlyStopReason: null,
    });
    getKnownBrokenImageReplacements.mockResolvedValueOnce({ [deadUrl]: replacementUrl });

    await finalizeAndSaveVersion({
      accumulatedContent: content,
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
    expect(call?.[1]).toContain(replacementUrl);
    expect(call?.[1]).not.toContain(deadUrl);
    const filesJson = call?.[2] as string;
    expect(filesJson).toContain(replacementUrl);
    expect(filesJson).not.toContain(deadUrl);
  });

  describe("turn summary", () => {
    it("persists only actual changes and an honest receipt for a rejected marked illustration", async () => {
      const actual = await vi.importActual<typeof import("@/lib/gen/version-file-merge")>("@/lib/gen/version-file-merge");
      mergeVersionFilesWithWarnings.mockImplementation(actual.mergeVersionFilesWithWarnings);
      const art = '<svg><text>Old print</text>' + '<path d="M0 0h640v360H0z" fill="none" stroke="black" />'.repeat(5) + '</svg>';
      const home = { path: "app/page.tsx", language: "tsx", content:
        'export default () => <main><section id="chosen-print">' + art + '</section><section id="other">' + art + '</section></main>;' };
      const helper = { path: "components/print-trigger.tsx", language: "tsx", content: 'export default () => ' + art.replace("Old print", "New print") + ';' };
      const proposal = { ...home, content:
        'import Print from "../components/print-trigger"; export default () => <main><section id="chosen-print"><Print /></section></main>;' };
      const contact = { path: "app/kontakt/page.tsx", language: "tsx", content: 'export default () => <h1>Contact</h1>;' };
      const originalPrompt = 'Gör om denna bild så det står "New print" istället. Lägg till kontaktsidan.\n\n' +
        'Användarens markerade fokuspunkter i preview:\n- CSS-selector: #chosen-print > svg > path:nth-of-type(3)';
      const claimed = "Klart — jag sparade den nya illustrationen och lade till hela kontaktsidan.";
      const result = await finalizeAndSaveVersion({
        accumulatedContent: claimed + "\n\n" + mockFinalizeEmissions([proposal, helper, contact]),
        chatId: "chat_1", model: "gpt-5.4", resolvedScaffold: null, urlMap: {}, previousFiles: [home], originalPrompt,
        startedAt: Date.now() - 500, buildSpec: baseBuildSpec({ generationMode: "followUp" }),
      });
      const [, persisted, saved] = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      expect(JSON.parse(saved)).toEqual(expect.arrayContaining([home, contact]));
      expect(JSON.parse(saved)).not.toContainEqual(helper);
      expect(persisted).not.toContain(claimed);
      expect(parseCodeProject(persisted).files).toContainEqual(contact);
      expect(parseCodeProject(persisted).files).not.toContainEqual(proposal);
      expect(result.turnSummary).not.toMatch(/^Klart/);
      expect(result.turnSummary).toContain("Den markerade illustrationen är kvar som den var.");
    });

    it.each(["design", "integrations"] as const)("saves only the ordered homepage contact replacement with %s preflight", async (stage) => {
      const originalPrompt = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org. Behåll rubriken Kontakt. Behåll arkivfilmen, 3D-scenen, huvudrubriken ”Sommarkväll vid kajen” och hela sidan /kontakt precis som de är. Ändra inget annat.";
      const form = '<form><input name="customerEmail" /><button type="button">Skicka</button></form>';
      const home = {
        path: "app/page.jsx", language: "jsx",
        content: 'export default function Page() { return <main><h1>Sommarkväll vid kajen</h1><video src="/arkiv.mp4" /><section id="kontakt"><h2>Kontakt</h2>' + form + '</section></main>; }',
      };
      const sibling = {
        path: "app/kontakt/page.jsx", language: "jsx",
        content: 'export default function Page() { return <main><h1>Kontakt</h1>Kontakta oss på plats.</main>; }',
      };
      const href = '<a href="mailto:atelje@example.org">atelje@example.org</a>';
      const proposed = [
        { ...home, content: home.content.replace(form, href + form.replace("<form>", '<form action="mailto:atelje@example.org">')) },
        { ...sibling, content: sibling.content.replace("</main>", href + "</main>") },
      ];
      chatHasImportedRepoVersion.mockResolvedValueOnce(true);
      mergeVersionFilesWithWarnings.mockImplementation((base: CodeFile[], files: CodeFile[]) => ({
        files: [...new Map([...base, ...files].map((file) => [file.path, file])).values()],
        warnings: [],
      }));

      const result = await finalizeAndSaveVersion({
        accumulatedContent: "Jag har ändrat startsidan och sidan /kontakt enligt önskemål.\n\n" + serializeCodeProject(proposed),
        chatId: "chat_1", model: "gpt-5.4", resolvedScaffold: null, urlMap: {},
        previousFiles: [home, sibling], originalPrompt, startedAt: Date.now() - 500,
        buildSpec: baseBuildSpec({ generationMode: "followUp", stage }),
      });

      const [, persisted, saved] = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      const files = JSON.parse(saved);
      expect(files.find(({ path }: { path: string }) => path === sibling.path)).toEqual(sibling);
      const updatedHome = files.find(({ path }: { path: string }) => path === home.path).content;
      expect(updatedHome).toBe(home.content.replace(form,
        '<p><a href="tel:+12025550147">+1 202 555 0147</a> · ' + href + '</p>'));
      expect(files.some(({ path }: CodeFile) => path === "sajtmaskin.integration-manifest.json"))
        .toBe(stage === "integrations");
      expect(persisted).not.toContain("och sidan /kontakt enligt önskemål");
      expect(result.turnSummary).toContain("Jag ersatte kontaktformuläret på startsidan");
    });

    it("does not turn a single contact-form source mounted twice into two replacements", async () => {
      const originalPrompt = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org.";
      const form = '<form aria-label="Kontaktformulär"><input type="email" /><button>Skicka meddelande</button></form>';
      const home = { path: "app/page.jsx", language: "jsx",
        content: 'function ContactForm(){return ' + form + ';} export default function Page(){return <section id="kontakt"><ContactForm/><aside><ContactForm/></aside></section>}' };
      const faulty = { ...home, content: home.content.replace(form, '<p><a href="tel:+12025550147">+1 202 555 0147</a> <a href="mailto:atelje@example.org">atelje@example.org</a></p>') };
      await expect(finalizeAndSaveVersion({
        accumulatedContent: serializeCodeProject([faulty]), chatId: "chat_1", model: "gpt-5.4", resolvedScaffold: null,
        urlMap: {}, previousFiles: [home], originalPrompt, startedAt: Date.now() - 500,
        buildSpec: baseBuildSpec({ generationMode: "followUp" }),
      })).rejects.toThrow("Ingen ny version sparades");
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    });

    it.each(["shared homepage", "search only", "newsletter only"])("does not save or report a completed exclusive replacement for %s", async (kind) => {
      const originalPrompt = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org. Behåll hela sidan /kontakt precis som den är.";
      const form = kind === "newsletter only"
        ? '<form aria-label="Nyhetsbrev"><input type="email" name="subscriber" /><button>Prenumerera</button></form>'
        : kind === "search only"
          ? '<form role="search"><input type="search" /><button>Sök</button></form>'
          : '<form><input name="customerEmail" type="email" /><button>Skicka</button></form>';
      const home = { path: "app/page.jsx", language: "jsx",
        content: 'export default function Page(){return <section id="kontakt">' + form + '</section>}' };
      const sibling = { path: "app/kontakt/page.jsx", language: "jsx", content: kind === "shared homepage"
        ? 'import Home from "../page"; export default function Contact(){return <Home />}' : 'export default function Contact(){return null}' };
      const proposed = { ...home, content: 'export default function Page(){return <section id="kontakt">Ny kontakt</section>}' };
      await expect(finalizeAndSaveVersion({
        accumulatedContent: serializeCodeProject([proposed]), chatId: "chat_1", model: "gpt-5.4", resolvedScaffold: null,
        urlMap: {}, previousFiles: [home, sibling], originalPrompt, startedAt: Date.now() - 500,
        buildSpec: baseBuildSpec({ generationMode: "followUp" }),
      })).rejects.toThrow("Ingen ny version sparades");
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    });

    it.each([
      ["exact links", "default function"],
      ["exact links", "named function"],
      ["exact links", "named arrow"],
      ["exact links", "default arrow alias"],
      ["two mounts", "named function"],
      ["two mounts", "named arrow"],
      ["inert phone", "default function"],
      ["form still wraps links", "default function"],
      ["unexpected sibling", "default function"],
    ] as const)(
      "validates the ordinary contact component candidate (%s, %s)", async (kind, exportStyle) => {
        const order = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org. Behåll hela sidan /kontakt precis som den är.";
        const form = '<form aria-label="Kontaktformulär"><input type="email" /><textarea name="message" /><button>Skicka meddelande</button></form>';
        const exportSource = {
          "default function": "export default function ContactForm(){return " + form + "}",
          "named function": "export function ContactForm(){return " + form + "}",
          "named arrow": "export const ContactForm = () => (" + form + ");",
          "default arrow alias": "const ContactForm = () => (" + form + "); export default ContactForm;",
        };
        const component = { path: "components/contact-form.jsx", language: "jsx",
          content: exportSource[exportStyle] };
        const binding = exportStyle.startsWith("named") ? "{ContactForm}" : "ContactForm";
        const secondMount = kind === "two mounts" ? "<aside><ContactForm /></aside>" : "";
        const home = { path: "app/page.jsx", language: "jsx",
          content: 'import ' + binding + ' from "../components/contact-form";export default function Page(){return <section id="kontakt"><h2>Kontakt</h2><ContactForm />' + secondMount + '</section>}' };
        const sibling = { path: "app/kontakt/page.jsx", language: "jsx",
          content: 'export default function Contact(){return <main>Öppettider</main>}' };
        const links = '<p><a href="tel:+12025550147">+1 202 555 0147</a> · <a href="mailto:atelje@example.org">atelje@example.org</a></p>';
        const replacement = kind === "inert phone" ? links.replace("href=", "data-href=")
          : kind === "form still wraps links" ? "<form>" + links + "</form>" : links;
        const changed = { ...component, content: component.content.replace(form, replacement) };
        chatHasImportedRepoVersion.mockResolvedValueOnce(true);
        const merge = await vi.importActual<typeof import("@/lib/gen/version-file-merge")>("@/lib/gen/version-file-merge");
        mergeVersionFilesWithWarnings.mockImplementation(merge.mergeVersionFilesWithWarnings);
        const proposed = kind === "unexpected sibling" ? [changed, { ...sibling, content: sibling.content.replace("Öppettider", "Nya öppettider") }] : [changed];
        const finalize = finalizeAndSaveVersion({
          accumulatedContent: mockFinalizeEmissions(proposed), chatId: "chat_1", model: "gpt-5.4", resolvedScaffold: null,
          urlMap: {}, previousFiles: [home, sibling, component], originalPrompt: order, startedAt: Date.now() - 500,
          buildSpec: baseBuildSpec({ generationMode: "followUp" }),
        });
        if (kind === "exact links") {
          const result = await finalize;
          expect(JSON.parse(result.filesJson)).toEqual(expect.arrayContaining([home, sibling, changed]));
          expect(result.turnSummary).toContain("Jag ersatte kontaktformuläret på startsidan");
        } else {
          await expect(finalize).rejects.toThrow("Ingen ny version sparades");
          expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
        }
      });

    it("keeps the normal link-text change when the order also asks for a custom label", async () => {
      const originalPrompt = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org. Behåll rubriken Kontakt och skriv Ring oss som telefonlänkens text.";
      const form = '<form><input type="email" /><button>Skicka</button></form>';
      const home = { path: "app/page.jsx", language: "jsx",
        content: 'export default function Page(){return <section id="kontakt"><h2>Kontakt</h2>' + form + '</section>}' };
      const proposed = { ...home, content: home.content.replace(form,
        '<p><a href="tel:+12025550147">Ring oss</a> (+1 202 555 0147) <a href="mailto:atelje@example.org">atelje@example.org</a></p>') };
      chatHasImportedRepoVersion.mockResolvedValueOnce(true);
      const result = await finalizeAndSaveVersion({
        accumulatedContent: mockFinalizeEmissions([proposed]), chatId: "chat_1", model: "gpt-5.4", resolvedScaffold: null,
        urlMap: {}, previousFiles: [home], originalPrompt, startedAt: Date.now() - 500,
        buildSpec: baseBuildSpec({ generationMode: "followUp" }),
      });
      expect(JSON.parse(result.filesJson)).toContainEqual(proposed);
    });

    const codeOnly =
      '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```';

    it("appends a plain-language summary to the persisted message and returns it for the stream", async () => {
      const result = await finalizeAndSaveVersion({
        accumulatedContent: codeOnly,
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
        originalPrompt: "Bygg en landningssida för Acme",
      });

      expect(result.turnSummary).toMatch(/^Klart — jag har byggt en första version/);
      // Kvittot citerar inte beställningen sedan UX-granskningen 2026-11-11.
      expect(result.turnSummary).not.toContain("Bygg en landningssida för Acme");
      const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      const persisted = call?.[1] as string;
      expect(persisted.trimEnd().endsWith(result.turnSummary as string)).toBe(true);
      // The code itself is untouched by the summary.
      expect(result.contentForVersion).not.toContain("Klart — jag har byggt");
    });

    // L4 PR G (F6): the receipt the writer saved goes back to the stream's done.
    it("returns the sketch receipt the version writer saved, and none when it saved none", async () => {
      const receiptPart = { type: "sketch-build-receipt", v: 1, preparation: { id: "prep_1", revision: 1, digest: "d" },
        checked: true, parts: [], effects: [], functions: [], pinned: [], sourcesDigest: null };
      const args = { accumulatedContent: codeOnly, chatId: "chat_1", model: "gpt-5.4", resolvedScaffold: null,
        urlMap: {}, startedAt: Date.now() - 500 } as const;
      addAssistantMessageAndCreateDraftVersion.mockResolvedValueOnce({
        message: { id: "msg_1", ui_parts: [{ type: "tool:other" }, receiptPart] }, version: { id: "ver_1" },
      });
      expect((await finalizeAndSaveVersion(args)).sketchReceipt).toEqual(receiptPart);
      expect((await finalizeAndSaveVersion(args)).sketchReceipt).toBeUndefined();
    });

    it("skips the summary when the model already explained itself in the RAW stream (Bugbot #1292)", async () => {
      // Prose precedes the code; the pipeline may rebuild `contentForVersion`
      // from files and lose it, so the check must read `accumulatedContent`.
      const result = await finalizeAndSaveVersion({
        accumulatedContent:
          "Jag har byggt en landningssida med hero, tjänster och kontaktformulär för Acme.\n\n" +
          codeOnly,
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(result.turnSummary).toBeNull();
      const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      expect(call?.[1] as string).not.toContain("Klart — jag har byggt");
    });

    it.each([false, true])("returns remaining verifier findings for persistence and the stream (model prose: %s)", async (withProse) => {
      const explanation = "Jag har byggt en landningssida med hero och tjänster för Acme.";
      const detail = "Headerlänken till priser saknar fortfarande mål.";
      runVerifierPass.mockResolvedValue({
        blocking: [{ id: "navigation-placeholder-actions", detail }],
        quality: [],
        llmAvailability: "completed",
      });

      const result = await finalizeAndSaveVersion({
        accumulatedContent: withProse ? `${explanation}\n\n${codeOnly}` : codeOnly,
        chatId: "chat_1",
        model: "gpt-5.4",
        buildSpec: baseBuildSpec({ verificationPolicy: "standard" }),
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      const persisted = addAssistantMessageAndCreateDraftVersion.mock.calls[0]?.[1] as string;
      expect(result.turnSummary).toContain("Min automatiska kontroll hittade en sak");
      expect(result.turnSummary).toContain(detail);
      expect(persisted.trimEnd().endsWith(result.turnSummary as string)).toBe(true);
      expect(result.contentForVersion).not.toContain(detail);
      if (withProse) {
        expect(persisted.split(explanation)).toHaveLength(2);
        expect(result.turnSummary).not.toContain("Klart — jag har byggt");
      } else {
        expect(result.turnSummary).toContain("Klart — jag har byggt");
      }
    });

    it("keeps the original Swedish explanation once when repaired files drop the raw prose", async () => {
      const explanation = [
        "Jag har byggt en landningssida med hero, tjänster och kontaktformulär.",
        "",
        "Säg till om du vill justera färgerna eller texterna.",
      ].join("\n");
      const warning = "Anslutningen bröts innan svaret var klart.";
      const originalPage =
        "export default function Page() { return (<main><h1>ORIGINAL_UNREPAIRED_HERO</h1><p>Den gamla ofixade texten ska inte följa med.</p></main>); }";
      const repairedPage =
        "export default function Page() { return (<main><h1>REPAIRED_FINAL_HERO</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }";
      const repairedCode = `\`\`\`tsx file="src/app/page.tsx"\n${repairedPage}\n\`\`\``;
      const accumulatedContent = appendStreamWarning(
        [
          "<Thinking>THINKING_CHAIN_MARKER planera hero utan att spara kedjan.</Thinking>",
          explanation,
          '```env file=".env.local"\nSECRET_MARKER=sk_live_should_not_leak\n```',
          `\`\`\`tsx file="src/app/page.tsx"\n${originalPage}\n\`\`\``,
          '```tsx file="src/app/open-tail.tsx"\nconst OPEN_FENCE_TAIL = true;',
          `tsx file="src/app/bare-tail.tsx"\nconst BARE_STREAM_TAIL = ${"x".repeat(80)};`,
        ].join("\n\n"),
        warning,
      );
      runAutoFix.mockResolvedValue({
        fixedContent: repairedCode,
        fixes: [],
        warnings: [],
        dependencies: [],
      });
      validateAndFix.mockResolvedValue({
        content: repairedCode,
        hadErrors: false,
        fixerUsed: false,
        fixerImproved: false,
        errorsBefore: 0,
        errorsAfter: 0,
        passes: 1,
        status: "passed",
        pipelineError: null,
        earlyStopReason: null,
      });

      const result = await finalizeAndSaveVersion({
        accumulatedContent,
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(result.turnSummary).toBeNull();
      const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      const persisted = call?.[1] as string;
      const filesJson = call?.[2] as string;
      const times = (haystack: string, needle: string) => haystack.split(needle).length - 1;

      expect(times(persisted, explanation)).toBe(1);
      expect(persisted.startsWith(`${explanation}\n\n`)).toBe(true);
      expect(parseGenerationContent(persisted).proseText).toBe(
        parseGenerationContent(accumulatedContent).proseText,
      );
      expect(persisted).toContain("REPAIRED_FINAL_HERO");
      expect(persisted.trimEnd().endsWith(`Varning: ${warning}`)).toBe(true);
      expect(times(persisted, `Varning: ${warning}`)).toBe(1);
      expect(persisted).not.toContain("Klart — jag har byggt");
      expect(persisted).not.toContain("ORIGINAL_UNREPAIRED_HERO");
      expect(persisted).not.toContain("SECRET_MARKER");
      expect(persisted).not.toContain("OPEN_FENCE_TAIL");
      expect(persisted).not.toContain("BARE_STREAM_TAIL");
      expect(persisted).not.toContain("THINKING_CHAIN_MARKER");

      expect(result.contentForVersion).toContain("REPAIRED_FINAL_HERO");
      expect(result.contentForVersion).not.toContain("ORIGINAL_UNREPAIRED_HERO");
      expect(result.contentForVersion).not.toContain("Säg till om du vill justera");
      expect(result.contentForVersion).not.toContain("SECRET_MARKER");
      expect(result.contentForVersion).not.toContain("THINKING_CHAIN_MARKER");
      expect(filesJson).toContain("REPAIRED_FINAL_HERO");
      expect(filesJson).not.toContain("ORIGINAL_UNREPAIRED_HERO");
      expect(filesJson).not.toContain("Säg till om du vill justera");
      expect(filesJson).not.toContain("SECRET_MARKER");
      expect(filesJson).not.toContain("THINKING_CHAIN_MARKER");
      expect(filesJson).not.toContain("OPEN_FENCE_TAIL");
      expect(filesJson).not.toContain("BARE_STREAM_TAIL");
    });
  });

  describe("thinking persistence", () => {
    it("forwards accumulatedThinking into the draft persist call (new version path)", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
        accumulatedThinking: "Step 1: pick layout. Step 2: render hero.",
      });

      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledTimes(1);
      const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      expect(call?.[3]).toEqual(
        expect.objectContaining({
          thinking: "Step 1: pick layout. Step 2: render hero.",
        }),
      );
    });

    it("forwards accumulatedThinking when updating an existing version (repair path)", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
        targetVersionId: "ver_existing",
        accumulatedThinking: "Repair reasoning trace",
      });

      expect(addAssistantMessageAndUpdateExistingVersion).toHaveBeenCalledTimes(1);
      const call = addAssistantMessageAndUpdateExistingVersion.mock.calls[0];
      expect(call?.[4]).toEqual(expect.objectContaining({ thinking: "Repair reasoning trace" }));
    });

    it("persists selected dossier env keys on the create path (dossier-env rehydrering)", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent: BASIC_GENERATED_CONTENT,
        chatId: "chat_1",
        model: "gpt-5.4",
        orchestrationStreamMeta: { requestedCapabilities: ["payments"] },
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      expect(call?.[3]).toEqual(
        expect.objectContaining({
          selectedDossierEnvKeys: expect.arrayContaining(["STRIPE_SECRET_KEY"]),
        }),
      );
    });

    it("backfills selected dossier env keys on the repair path (COALESCE — never overwrites)", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent: BASIC_GENERATED_CONTENT,
        chatId: "chat_1",
        model: "gpt-5.4",
        orchestrationStreamMeta: { requestedCapabilities: ["payments"] },
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
        targetVersionId: "ver_existing",
      });

      expect(addAssistantMessageAndUpdateExistingVersion).toHaveBeenCalledTimes(1);
      const call = addAssistantMessageAndUpdateExistingVersion.mock.calls[0];
      expect(call?.[4]).toEqual(
        expect.objectContaining({
          selectedDossierEnvKeysBackfill: expect.arrayContaining(["STRIPE_SECRET_KEY"]),
        }),
      );
    });

    it("passes selectedDossierEnvKeysBackfill: null on the repair path without dossiers", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent: BASIC_GENERATED_CONTENT,
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
        targetVersionId: "ver_existing",
      });

      const call = addAssistantMessageAndUpdateExistingVersion.mock.calls[0];
      expect(call?.[4]).toEqual(expect.objectContaining({ selectedDossierEnvKeysBackfill: null }));
    });

    it("passes thinking: null when no reasoning was collected", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      expect(call?.[3]).toEqual(expect.objectContaining({ thinking: null }));
    });

    it("normalizes empty-string accumulatedThinking to null", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
        accumulatedThinking: "",
      });

      const call = addAssistantMessageAndCreateDraftVersion.mock.calls[0];
      expect(call?.[3]).toEqual(expect.objectContaining({ thinking: null }));
    });
  });

  it("does not call addMessage for assistant rows (avoids orphan assistant without version)", async () => {
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(addMessage).not.toHaveBeenCalled();
    expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledTimes(1);
    expect(updateChatOrchestrationSnapshot).not.toHaveBeenCalled();
  });

  // SM-173: `llm_usage.run_id` was the fixed text `root` for every first pass.
  it("gives each run's usage rows the run's own id, not the fixed text root", async () => {
    const { finalizeUsageRunId, getLlmUsageContext, runWithLlmUsageContext } =
      await import("@/lib/observability/llm-usage");
    const finalizeRun = (repairPassIndex: number) =>
      runWithLlmUsageContext({}, async () => {
        await finalizeAndSaveVersion({
          accumulatedContent:
            '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
          chatId: "chat_1",
          model: "gpt-5.4",
          resolvedScaffold: null,
          urlMap: {},
          startedAt: Date.now() - 500,
          repairPassIndex,
        });
        const { runId, claimKey } = getLlmUsageContext();
        return { runId, claimKey };
      });

    const first = await finalizeRun(0);
    const second = await finalizeRun(0);
    const repair = await finalizeRun(1);
    expect(first.runId).toBe(first.claimKey);
    expect(second.runId).toBe(second.claimKey);
    expect(first.runId).not.toBe(second.runId);
    expect([first.runId, second.runId]).not.toContain("root");
    expect(repair.runId).toBe(`${repair.claimKey}:repair-1`);
    // Outside a usage scope there is no run to name.
    expect(finalizeUsageRunId(0)).toBeUndefined();
  });

  it("persists orchestration snapshot when orchestrationStreamMeta is provided", async () => {
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      buildIntent: "website",
      orchestrationStreamMeta: { modelTier: "max", promptStrategy: "compress" },
    });
    expect(updateChatOrchestrationSnapshot).toHaveBeenCalledTimes(1);
    const arg = updateChatOrchestrationSnapshot.mock.calls[0];
    expect(arg?.[0]).toBe("chat_1");
    expect((arg?.[1] as Record<string, unknown>)?.lastVersionId).toBe("ver_1");
  });

  it("merges orchestration snapshot with previous chat row (K-019)", async () => {
    getChatOrchestrationSnapshot.mockResolvedValueOnce({
      scaffoldId: "scaffold_prev",
      modelTier: "pro",
    });
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      orchestrationStreamMeta: { promptStrategy: "deep" },
    });
    expect(getChatOrchestrationSnapshot).toHaveBeenCalledWith("chat_1");
    const saved = updateChatOrchestrationSnapshot.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(saved?.scaffoldId).toBe("scaffold_prev");
    expect(saved?.promptStrategy).toBe("deep");
    expect(saved?.lastVersionId).toBe("ver_1");
  });

  it("keeps selected supabase-auth pending when the persisted post-merge version has no auth files", async () => {
    getChatOrchestrationSnapshot.mockResolvedValueOnce({
      mutedCapabilities: ["auth"],
      mutedDossierIds: ["supabase-auth"],
    });

    await persistOrchestrationSnapshot({
      chatId: "chat_1",
      versionId: "ver_1",
      filesJson: JSON.stringify([{ path: "app/page.tsx" }]),
      orchestrationStreamMeta: {
        selectedDossierIds: ["supabase-auth"],
        mutedCapabilities: [],
        mutedDossierIds: [],
        // Stale base-version evidence must be overwritten by the final files.
        fileEvidenceCapabilities: ["auth"],
      },
      lineageHash: null,
      buildIntent: undefined,
    });

    const saved = updateChatOrchestrationSnapshot.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(saved.fileEvidenceCapabilities).toEqual([]);
    expect(saved.fileEvidenceDossierIds).toEqual([]);
    expect(saved.mutedCapabilities).toEqual(["auth"]);
    expect(saved.mutedDossierIds).toEqual(["supabase-auth"]);
  });

  it("clears pending capability and exact id when the persisted version has supabase-auth files", async () => {
    getChatOrchestrationSnapshot.mockResolvedValueOnce({
      mutedCapabilities: ["auth"],
      mutedDossierIds: ["supabase-auth"],
    });

    await persistOrchestrationSnapshot({
      chatId: "chat_1",
      versionId: "ver_1",
      filesJson: JSON.stringify([
        // Same presence set as version-presence.test.ts (all server files +
        // distinctive supabase helpers).
        { path: "middleware.ts" },
        { path: "lib/supabase/middleware.ts" },
        { path: "lib/supabase/server.ts" },
        { path: "app/api/auth/callback/route.ts" },
      ]),
      orchestrationStreamMeta: {
        selectedDossierIds: ["supabase-auth"],
        mutedCapabilities: [],
        mutedDossierIds: [],
        fileEvidenceCapabilities: [],
      },
      lineageHash: null,
      buildIntent: undefined,
    });

    const saved = updateChatOrchestrationSnapshot.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(saved.fileEvidenceCapabilities).toEqual(["auth"]);
    expect(saved.fileEvidenceDossierIds).toEqual(["supabase-auth"]);
    expect(saved.mutedCapabilities).toEqual([]);
    expect(saved.mutedDossierIds).toEqual([]);
  });

  it("propagates when transactional assistant+draft persist fails (no manual message delete)", async () => {
    addAssistantMessageAndCreateDraftVersion.mockRejectedValueOnce(
      new Error("draft insert failed"),
    );

    await expect(
      finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      }),
    ).rejects.toThrow("draft insert failed");

    expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledWith(
      "chat_1",
      expect.stringContaining("export default function Page()"),
      expect.any(String),
      expect.objectContaining({ lifecycleStage: "design" }),
    );
    expect(deleteEngineMessage).not.toHaveBeenCalled();
  });

  it("emits a terminal autofix progress event even when autofix makes no changes", async () => {
    const progressEvents: Array<{ event: string; data: Record<string, unknown> }> = [];

    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      onProgress: (event, data) => progressEvents.push({ event, data }),
    });

    expect(progressEvents).toContainEqual({
      event: "autofix",
      data: expect.objectContaining({ phase: "done", fixes: 0, warnings: 0 }),
    });
  });

  it("does not let safe-only fixes skip verification after project preparation changes the candidate", async () => {
    const preparedContent = mockFinalizeEmissions(projectAssembly.implementation!(parseCodeProject(BASIC_GENERATED_CONTENT).files));
    runAutoFix.mockResolvedValueOnce({
      fixedContent: preparedContent,
      fixes: Array.from({ length: 24 }, (_, index) => ({
        fixer: "use-client-fixer",
        category: "mechanical",
        description: `safe fixture ${index + 1}`,
        file: "src/app/page.tsx",
      })),
      warnings: [],
      dependencies: {},
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: baseBuildSpec(),
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(runVerifierPass).toHaveBeenCalledTimes(1);
    const judgedContent = String(runVerifierPass.mock.calls[0][0]);
    expect(judgedContent).not.toBe(preparedContent);
    expect(judgedContent).toBe(serializeProjectCandidateForVerifier(JSON.parse(result.filesJson)));
    expect(emitBusEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.degraded",
        kind: "verifier_skipped_safe_fixes_only",
      }),
    );
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({
          autofix: expect.objectContaining({
            safeFixCount: 24,
            riskyFixCount: 0,
            riskyFixerIds: [],
          }),
          postStreamSteps: expect.objectContaining({
            verifier: expect.objectContaining({
              status: "done",
              trigger: "high_quality_target",
            }),
          }),
        }),
      }),
    );
  });

  it("runs verifier when validateAndFix used LLM fixes even if autofix was safe-only (coach-lucka 1)", async () => {
    runAutoFix.mockResolvedValueOnce({
      fixedContent: BASIC_GENERATED_CONTENT,
      fixes: [
        {
          fixer: "use-client-fixer",
          category: "mechanical",
          description: "safe fixture",
          file: "src/app/page.tsx",
        },
      ],
      warnings: [],
      dependencies: {},
    });
    validateAndFix.mockResolvedValueOnce({
      content: BASIC_GENERATED_CONTENT,
      hadErrors: true,
      fixerUsed: true,
      fixerImproved: true,
      errorsBefore: 3,
      errorsAfter: 0,
      passesUsed: 1,
      budgetExceeded: false,
      earlyStopReason: null,
      mechanicalFixCount: 0,
      llmFixCount: 2,
      residualPatterns: [],
    });

    await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: baseBuildSpec(),
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(runVerifierPass).toHaveBeenCalled();
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({
          postStreamSteps: expect.objectContaining({
            verifier: expect.objectContaining({
              status: "done",
              trigger: "llm_fixes_in_validate",
            }),
          }),
        }),
      }),
    );
  });

  it("runs verifier for risky autofix and records risky_fixes trigger", async () => {
    runAutoFix.mockResolvedValueOnce({
      fixedContent: BASIC_GENERATED_CONTENT,
      fixes: [
        {
          fixer: "use-client-fixer",
          category: "mechanical",
          description: "safe fixture 1",
          file: "src/app/page.tsx",
        },
        {
          fixer: "react-import-fixer",
          category: "mechanical",
          description: "safe fixture 2",
          file: "src/app/page.tsx",
        },
        {
          fixer: "metadata-import-fixer",
          category: "mechanical",
          description: "safe fixture 3",
          file: "src/app/page.tsx",
        },
        {
          fixer: "local-symbol-import-fixer",
          category: "mechanical",
          description: "risky cross-file fixture",
          file: "src/app/page.tsx",
        },
      ],
      warnings: [],
      dependencies: {},
    });

    await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: baseBuildSpec(),
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(runVerifierPass).toHaveBeenCalled();
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({
          autofix: expect.objectContaining({
            safeFixCount: 3,
            riskyFixCount: 1,
            riskyFixerIds: ["local-symbol-import-fixer"],
          }),
          postStreamSteps: expect.objectContaining({
            verifier: expect.objectContaining({
              status: "done",
              trigger: "risky_fixes",
            }),
          }),
        }),
      }),
    );
  });

  it("keeps verifier enabled for 3D capability even when autofix is safe-only", async () => {
    runAutoFix.mockResolvedValueOnce({
      fixedContent: BASIC_GENERATED_CONTENT,
      fixes: [
        {
          fixer: "use-client-fixer",
          category: "mechanical",
          description: "safe fixture",
          file: "src/app/page.tsx",
        },
      ],
      warnings: [],
      dependencies: {},
    });

    await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: baseBuildSpec({
        capabilityFlags: { heavy: true, signals: ["needs3D"] },
      }),
      orchestrationStreamMeta: { requestedCapabilities: ["visual-3d"] },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(runVerifierPass).toHaveBeenCalled();
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({
          postStreamSteps: expect.objectContaining({
            verifier: expect.objectContaining({
              status: "done",
              trigger: "high_quality_target",
            }),
          }),
        }),
      }),
    );
  });

  it("does not force verifier onto light path even when risky autofix ran", async () => {
    runAutoFix.mockResolvedValueOnce({
      fixedContent: BASIC_GENERATED_CONTENT,
      fixes: [
        {
          fixer: "local-symbol-import-fixer",
          category: "mechanical",
          description: "risky cross-file fixture",
          file: "src/app/page.tsx",
        },
      ],
      warnings: [],
      dependencies: {},
    });

    await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: baseBuildSpec({
        generationMode: "followUp",
        changeScope: "copy",
        qualityTarget: "standard",
        verificationPolicy: "fast",
        contextPolicy: "light",
      }),
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(runVerifierPass).not.toHaveBeenCalled();
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({
          postStreamSteps: expect.objectContaining({
            verifier: expect.objectContaining({
              status: "skipped",
              reason: "light_followup_fast_policy",
            }),
          }),
        }),
      }),
    );
  });

  it("persists autofix_risk event shape without writing legacy heavy-load event", async () => {
    runAutoFix.mockResolvedValueOnce({
      fixedContent: BASIC_GENERATED_CONTENT,
      fixes: [
        {
          fixer: "use-client-fixer",
          category: "mechanical",
          description: "safe fixture",
          file: "src/app/page.tsx",
        },
        {
          fixer: "local-symbol-import-fixer",
          category: "mechanical",
          description: "risky fixture",
          file: "src/app/page.tsx",
        },
      ],
      warnings: ["warn"],
      dependencies: { "lucide-react": "0.469.0" },
    });

    await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: baseBuildSpec(),
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    const persistedLogs = createEngineVersionErrorLogs.mock.calls[0]?.[0] ?? [];
    expect(persistedLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: "autofix",
          level: "warning",
          meta: expect.objectContaining({
            event: "autofix_risk",
            fixCount: 2,
            safeFixCount: 1,
            riskyFixCount: 1,
            riskyFixerIds: ["local-symbol-import-fixer"],
            warningCount: 1,
            dependencyCount: 1,
          }),
        }),
      ]),
    );
    expect(
      persistedLogs.some(
        (log: { meta?: Record<string, unknown> }) =>
          log.meta?.event === ["autofix", "heavy", "load"].join("_"),
      ),
    ).toBe(false);
  });

  it("skips warm-tsc when downstream quality-gate will run typecheck AND qualityGatePlanned is true (R2 guard)", async () => {
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      willRunQualityGate: true,
      qualityGatePlanned: true,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(validateAndFix).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        skipWarmTsc: true,
      }),
    );
  });

  it("R2 guard: keeps warm-tsc ON when willRunQualityGate=true but qualityGatePlanned is missing", async () => {
    // Regression test för R2-guarden: utan explicit qualityGatePlanned får
    // finalize INTE skippa warm-tsc. Stoppar den "tysta luckan" där
    // willRunQualityGate sätts optimistiskt upstream men quality-gate sedan
    // hoppas över sent (t.ex. design_preview_skip_verify) — då har vi
    // varken warm-tsc- eller QG-resultat.
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      willRunQualityGate: true,
      // qualityGatePlanned MEDVETET UTELÄMNAT — defaultar till false.
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(validateAndFix).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        skipWarmTsc: false,
      }),
    );
  });

  it("R2 guard: keeps warm-tsc ON when qualityGatePlanned=false even with willRunQualityGate=true", async () => {
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      willRunQualityGate: true,
      qualityGatePlanned: false,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(validateAndFix).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        skipWarmTsc: false,
      }),
    );
  });

  it("keeps warm-tsc enabled when downstream quality-gate is not planned", async () => {
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      willRunQualityGate: false,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(validateAndFix).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        skipWarmTsc: false,
      }),
    );
  });

  it("SAJ-61: SAJTMASKIN_PRE_VM_TYPECHECK=true forces warm-tsc on even when QG-planned skip would normally fire", async () => {
    // Setup: same shape as the "skips warm-tsc when downstream quality-gate
    // will run typecheck AND qualityGatePlanned is true" baseline. The only
    // difference is the env override, which must invert the decision so the
    // operator's "always typecheck before VM" signal wins.
    const previous = process.env.SAJTMASKIN_PRE_VM_TYPECHECK;
    process.env.SAJTMASKIN_PRE_VM_TYPECHECK = "true";
    try {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        buildIntent: "website",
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
          referenceCategories: ["marketing-sites"],
          forbiddenPatterns: ["leave_bracket_placeholders"],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
          routeRealization: {
            mode: "full",
            primaryRoutePath: "/",
            fullRoutePaths: ["/"],
            shellRoutePaths: [],
          },
        },
        resolvedScaffold: null,
        willRunQualityGate: true,
        qualityGatePlanned: true,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(validateAndFix).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          skipWarmTsc: false,
        }),
      );
    } finally {
      if (previous === undefined) {
        delete process.env.SAJTMASKIN_PRE_VM_TYPECHECK;
      } else {
        process.env.SAJTMASKIN_PRE_VM_TYPECHECK = previous;
      }
    }
  });

  it("SAJ-61: SAJTMASKIN_PRE_VM_TYPECHECK=false leaves QG-planned skip intact", async () => {
    const previous = process.env.SAJTMASKIN_PRE_VM_TYPECHECK;
    process.env.SAJTMASKIN_PRE_VM_TYPECHECK = "false";
    try {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        buildIntent: "website",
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
          referenceCategories: ["marketing-sites"],
          forbiddenPatterns: ["leave_bracket_placeholders"],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
          routeRealization: {
            mode: "full",
            primaryRoutePath: "/",
            fullRoutePaths: ["/"],
            shellRoutePaths: [],
          },
        },
        resolvedScaffold: null,
        willRunQualityGate: true,
        qualityGatePlanned: true,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(validateAndFix).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          skipWarmTsc: true,
        }),
      );
    } finally {
      if (previous === undefined) {
        delete process.env.SAJTMASKIN_PRE_VM_TYPECHECK;
      } else {
        process.env.SAJTMASKIN_PRE_VM_TYPECHECK = previous;
      }
    }
  });

  it("emits no preview URL when tier-2 preview is blocked and shim path is removed", async () => {
    runProjectSanityChecks.mockReturnValue({
      valid: false,
      issues: [
        {
          file: "src/app/page.tsx",
          severity: "error",
          message: "Missing required export",
        },
      ],
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      logNote: "unit-test",
    });

    expect(result.previewUrl).toBeNull();
    expect(result.preflight.previewBlocked).toBe(true);
    expect(result.preflight.verificationBlocked).toBe(true);
    expect(logGeneration).toHaveBeenCalledWith(
      "chat_1",
      "gpt-5.4",
      { prompt: undefined, completion: undefined },
      expect.any(Number),
      false,
      "Automatic preflight found preview-blocking issues.",
    );
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver_1",
      "Automatic preflight found preview-blocking issues.",
    );
  });

  it("suppresses preview URLs when finalize preflight cannot build a renderable preview", async () => {
    buildPreviewHtml.mockReturnValue(null);

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.previewUrl).toBeNull();
    expect(result.preflight.previewBlocked).toBe(false);
    expect(result.preflight.verificationBlocked).toBe(false);
    expect(result.preflight.previewBlockingReason).toBe(
      "Automatic preflight could not build a renderable own-engine preview entrypoint.",
    );
    expect(result.preflight.primaryPreviewTarget).toBe("preview");
    expect(logGeneration).toHaveBeenCalledWith(
      "chat_1",
      "gpt-5.4",
      { prompt: undefined, completion: undefined },
      expect.any(Number),
      true,
      undefined,
    );
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("uses previousFiles as the merge base for follow-up generations", async () => {
    const previousFiles = [
      {
        path: "src/app/page.tsx",
        content: "export default function PreviousPage() { return <div>Previous</div>; }",
        language: "tsx",
      },
    ];

    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: {
        id: "scaffold_1",
        files: [
          {
            path: "src/app/layout.tsx",
            content: "export default function Layout({ children }) { return children; }",
          },
        ],
      } as never,
      urlMap: {},
      startedAt: Date.now() - 500,
      previousFiles,
      logNote: "follow-up characterization",
    });

    expect(mergeVersionFilesWithWarnings).toHaveBeenCalledWith(
      previousFiles,
      expect.arrayContaining([
        expect.objectContaining({
          path: "src/app/page.tsx",
        }),
      ]),
      { checkCompleteness: true, rejectDroppedStructuralElements: true },
    );
  });

  it("uses passed previousSelectedDossierEnvKeys and never reads latest", async () => {
    getLatestVersion.mockResolvedValue({
      id: "ver_failed",
      selected_dossier_env_keys: ["RESEND_API_KEY", "STRIPE_SECRET_KEY"],
    });
    getVersionById.mockResolvedValue({
      id: "ver_old",
      selected_dossier_env_keys: ["STRIPE_SECRET_KEY"],
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      previousFiles: [
        {
          path: "src/app/page.tsx",
          content: "export default function PreviousPage() { return <div>Previous</div>; }",
          language: "tsx",
        },
      ],
      previousVersionId: "ver_old",
      previousSelectedDossierEnvKeys: ["RESEND_API_KEY"],
    });

    expect(getLatestVersion).not.toHaveBeenCalled();
    expect(getVersionById).not.toHaveBeenCalled();
    expect(result.selectedDossierEnvKeys).toEqual(["RESEND_API_KEY"]);
  });

  it("loads env keys via getVersionById(previousVersionId), not getLatestVersion", async () => {
    getLatestVersion.mockResolvedValue({
      id: "ver_failed",
      selected_dossier_env_keys: ["RESEND_API_KEY", "STRIPE_SECRET_KEY"],
    });
    getVersionById.mockResolvedValue({
      id: "ver_old",
      selected_dossier_env_keys: ["RESEND_API_KEY"],
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent: BASIC_GENERATED_CONTENT,
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      previousFiles: [
        {
          path: "src/app/page.tsx",
          content: "export default function PreviousPage() { return <div>Previous</div>; }",
          language: "tsx",
        },
      ],
      previousVersionId: "ver_old",
    });

    expect(getVersionById).toHaveBeenCalledWith("ver_old");
    expect(getLatestVersion).not.toHaveBeenCalled();
    expect(result.selectedDossierEnvKeys).toEqual(["RESEND_API_KEY"]);
  });

  it("skips merge and scaffold import checks for non-scaffold first generations", async () => {
    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(mergeVersionFilesWithWarnings).not.toHaveBeenCalled();
    // First arg is the files array; a second `selectedDossierIds` arg (B05) may
    // also be passed, so assert on the files arg directly rather than full arity.
    expect(checkCrossFileImports).toHaveBeenCalled();
    expect(checkCrossFileImports.mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "src/app/page.tsx",
        }),
      ]),
    );
  });

  it("persists preview-specific preflight logs when preview rendering is blocked", async () => {
    buildPreviewHtml.mockReturnValue(null);

    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          category: "preflight:summary",
          meta: expect.objectContaining({
            previewBlocked: false,
            verificationBlocked: false,
            previewStart: expect.objectContaining({
              canStartPreview: true,
              primaryPreviewTarget: "preview",
            }),
          }),
        }),
        expect.objectContaining({
          category: "preview",
          level: "warning",
          meta: expect.objectContaining({
            previewCode: "compatibility_shim_blocked",
            previewBlocked: false,
            verificationBlocked: false,
            primaryPreviewTarget: "preview",
          }),
        }),
      ]),
    );
  });

  it("persists a dedicated syntax diagnostic when validation still has blocking errors", async () => {
    validateAndFix.mockResolvedValueOnce({
      content:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      hadErrors: true,
      fixerUsed: false,
      fixerImproved: false,
      errorsBefore: 3,
      errorsAfter: 2,
      passes: 1,
      status: "failed",
      pipelineError: null,
      earlyStopReason: "no_improvement",
    });

    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          category: "syntax",
          level: "error",
          meta: expect.objectContaining({
            syntaxStatus: "failed",
            errorsBefore: 3,
            errorsAfter: 2,
            earlyStopReason: "no_improvement",
          }),
        }),
      ]),
    );
  });

  it("persists verifier blockers as reusable version error logs", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "next-image-remote-patterns",
          detail:
            "`app/page.tsx` uses external next/image hosts without confirmed remotePatterns config.",
        },
      ],
      quality: [],
    });

    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "premium",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          category: "quality-gate:verifier-blocking",
          level: "error",
          message:
            "`app/page.tsx` uses external next/image hosts without confirmed remotePatterns config.",
          meta: expect.objectContaining({
            verifierFindingId: "next-image-remote-patterns",
          }),
        }),
      ]),
    );
    // 2026-04-23 (showcase-bug rootfix, fas D1): verifier-only blocking findings
    // must NOT pre-commit `failed` anymore. Server-verify (real tsc/build) is
    // the authority that decides terminal verification state. Verifier findings
    // are still persisted as diagnostics above.
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("WP2: F2 verifier product-quality finding is advisory (does not block verification)", async () => {
    // `navigation-placeholder-actions` is NOT a build-breaking finding. In F2
    // (design preview) a version that renders fine must not be gated on it —
    // the finding stays as advisory telemetry/log but verification is clean.
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "navigation-placeholder-actions",
          detail: "src/app/page.tsx: hero CTA href is empty",
        },
      ],
      quality: [],
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "premium",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.preflight.verificationBlocked).toBe(false);
    expect(failVersionVerification).not.toHaveBeenCalled();
    // Advisory: the finding is still surfaced (telemetry/logs), just not gating.
    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({ id: "navigation-placeholder-actions" }),
    ]);
  });

  it("WP2: F2 build-breaking verifier finding still blocks verification (never green when dead)", async () => {
    // `undefined-jsx-symbol` is render-dead (white screen). Even in F2 it must
    // gate verification — F2 is fast/advisory but never green when the preview
    // cannot render.
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "undefined-jsx-symbol",
          detail:
            "src/app/page.tsx: `<Cuboid />` is used but `Cuboid` is neither imported nor declared in this file.",
        },
      ],
      quality: [],
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "premium",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.preflight.verificationBlocked).toBe(true);
    // Verifier-only findings never pre-commit `failed` here; server-verify
    // (real tsc/build) is the terminal authority. The gate signal is what
    // routes the version into that diagnostic server-verify.
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("WP2: F2 residual import-name-collision blocker gates verification (prod 2026-07-09 false-green)", async () => {
    // Prod incident 2026-07-09: an `import-name-collision` verifier finding
    // (Uint8Array imported from @/components/uint8-array while used as the
    // global typed array in `new ReadableStream<Uint8Array>`) was NOT in the
    // build-breaking classifier, so F2 stayed green and the version was
    // promoted as "verified" — /api/assistant would have crashed in prod.
    // The finding is now build-breaking, so F2 gates verification and the
    // quality-gate result is `verifier_failed` (which the promote guard blocks).
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "import-name-collision",
          detail:
            "app/api/assistant/route.ts imports Uint8Array from @/components/uint8-array but uses the global Uint8Array in new ReadableStream<Uint8Array>.",
        },
      ],
      quality: [],
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "premium",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.preflight.verificationBlocked).toBe(true);
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
      expect.objectContaining({ qualityGateResult: "verifier_failed" }),
    );
  });

  it("WP2: F3 keeps every verifier finding blocking (strict integrations lane)", async () => {
    // The SAME advisory finding that is non-blocking in F2 must still gate F3
    // (integrations). F3 strictness is unchanged.
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "navigation-placeholder-actions",
          detail: "src/app/page.tsx: hero CTA href is empty",
        },
      ],
      quality: [],
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.preflight.verificationBlocked).toBe(true);
  });

  it("SM-023: verifier judges the complete merged Resend import before persistence (F3)", async () => {
    // The old post-merge stale-finding path is no longer the contract:
    // semantic verification must see the same complete candidate we persist.
    runVerifierPass.mockImplementationOnce(async (content: string) => {
      const contactRoute = parseCodeProject(content).files.find((file) => file.path === "app/api/contact/route.ts");
      expect(contactRoute?.content).toContain('import { Resend } from "resend";');
      return { blocking: [], quality: [], llmAvailability: "completed" };
    });
    mockFinalizeEmissions([
        {
          path: "package.json",
          content: JSON.stringify({
            name: "unit-test",
            version: "0.0.0",
            private: true,
            scripts: { dev: "next dev", build: "next build" },
            dependencies: { next: "15.0.0", react: "19.0.0", "react-dom": "19.0.0" },
            devDependencies: { typescript: "5.6.0" },
          }),
          language: "json",
        },
        {
          path: "app/page.tsx",
          content:
            "export default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }",
          language: "tsx",
        },
        {
          path: "app/api/contact/route.ts",
          content:
            'import { Resend } from "resend";\nexport async function POST() { const resend = new Resend(process.env.RESEND_API_KEY); return Response.json({ ok: Boolean(resend) }); }',
          language: "ts",
        },
      ]);

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.preflight.verificationBlocked).toBe(false);
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runVerifierPass).toHaveBeenCalledTimes(1);
    expect(String(runVerifierPass.mock.calls[0][0])).toBe(
      serializeProjectCandidateForVerifier(JSON.parse(result.filesJson)),
    );
    expect(runLlmFixer).not.toHaveBeenCalled();
  });

  it("SM-023 control: the same finding still fails the version when the merged files do NOT resolve it", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "missing-resend-import",
          detail: "app/api/contact/route.ts: uses `Resend` but does not import it.",
        },
      ],
      quality: [],
    });
    mockFinalizeEmissions([
        {
          path: "package.json",
          content: JSON.stringify({
            name: "unit-test",
            version: "0.0.0",
            private: true,
            scripts: { dev: "next dev", build: "next build" },
            dependencies: { next: "15.0.0", react: "19.0.0", "react-dom": "19.0.0" },
            devDependencies: { typescript: "5.6.0" },
          }),
          language: "json",
        },
        {
          path: "app/page.tsx",
          content:
            "export default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }",
          language: "tsx",
        },
        {
          path: "app/api/contact/route.ts",
          content:
            "export async function POST() { const resend = new Resend(process.env.RESEND_API_KEY); return Response.json({ ok: Boolean(resend) }); }",
          language: "ts",
        },
      ]);

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.preflight.verificationBlocked).toBe(true);
    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({ id: "missing-resend-import" }),
    ]);
  });

  it("WP4: blocks a degenerate (oversized) assembled project and fails the version", async () => {
    // The assembled files_json contains a single multi-MB file (the real
    // credential-deck incident: ~84 KB model output amplified downstream). The
    // finalize degeneracy guard must record a blocking code_structure_failure
    // (so preview-start + verification are gated and `failed` is pre-committed)
    // instead of persisting/serving the bloat or churning the preflight repair.
    // The home page stays valid so only the degeneracy issue blocks.
    const huge = "z".repeat(800_000); // > 768 KB single-file ceiling
    mockFinalizeEmissions([
        {
          path: "package.json",
          content: JSON.stringify({
            name: "unit-test",
            version: "0.0.0",
            private: true,
            scripts: { dev: "next dev", build: "next build" },
            dependencies: { next: "15.0.0", react: "19.0.0", "react-dom": "19.0.0" },
            devDependencies: { typescript: "5.6.0" },
          }),
          language: "json",
        },
        {
          path: "src/app/page.tsx",
          content:
            "export default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }",
          language: "tsx",
        },
        {
          path: "components/credential-deck.tsx",
          content: `export function CredentialDeck() { return (<div>${huge}</div>); }`,
          language: "tsx",
        },
      ]);

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.preflight.verificationBlocked).toBe(true);
    // Degenerate output must also block the preview lane (Codex #322) so a
    // multi-MB project is never pushed to the preview VM — the preflight
    // code_structure_failure forces `previewStart.canStartPreview = false`.
    expect(result.preflight.previewBlocked).toBe(true);
    expect(result.preflight.previewStart?.canStartPreview).toBe(false);
    expect(result.preflight.previewBlockingReason).toContain("Degenerate output blocked");
    // Deterministic blocker → version pre-committed `failed`.
    expect(failVersionVerification).toHaveBeenCalled();
    // The named degeneracy reason is persisted as a code_structure_failure log.
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining("Degenerate output blocked"),
        }),
      ]),
    );
  });

  it("(fas D1) preflight hard errors still pre-commit failed (unchanged path)", async () => {
    // Preflight code-structure failures — distinct from verifier-LLM findings —
    // ARE deterministic and should still immediately fail the version so
    // the UI doesn't spin on "Verifierar" for something that can't render.
    runProjectSanityChecks.mockReturnValueOnce({
      valid: false,
      issues: [
        {
          file: "src/app/page.tsx",
          severity: "error",
          message: "Missing required export",
        },
      ],
    });

    await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver_1",
      expect.stringContaining("Automatic preflight"),
    );
  });

  it("feeds verifier blocking findings into runLlmFixer (closes verifier feedback loop)", async () => {
    const cleanContent =
      '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```';
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "navigation-placeholder-actions",
          detail: "src/app/page.tsx: hero CTA href is empty",
        },
      ],
      quality: [],
    });
    runLlmFixer.mockResolvedValueOnce({
      fixedContent: cleanContent,
      fixedFiles: ["src/app/page.tsx"],
      missingFiles: [],
      partial: false,
      success: true,
      durationMs: 1100,
    });
    const progressEvents: Array<{ event: string; data: Record<string, unknown> }> = [];

    await finalizeAndSaveVersion({
      accumulatedContent: cleanContent,
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "premium",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      onProgress: (event, data) => progressEvents.push({ event, data }),
    });

    expect(runLlmFixer).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([
        expect.stringContaining("[verifier:navigation-placeholder-actions]"),
      ]),
      expect.objectContaining({
        abortSignal: expect.any(Object),
      }),
    );
    expect(progressEvents).toContainEqual({
      event: "verifier",
      data: expect.objectContaining({ phase: "fixing", findingsCount: 1 }),
    });
    expect(progressEvents).toContainEqual({
      event: "verifier",
      data: expect.objectContaining({ phase: "fixed", fixerImproved: true }),
    });
    // When the fixer succeeds, the version should NOT be marked verifier-blocked.
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  describe("follow-up file completeness", () => {
    const page = parseCodeProject(BASIC_GENERATED_CONTENT).files[0];
    const shorterPage = {
      ...page,
      content: [
        "export default function Page() { return <main>",
        "<h1>Acme works with independent shops</h1>",
        "<p>Open your store, send customers an appointment link, and follow each booking from one shared calendar.</p>",
        "<p>Our team helps you import existing bookings and teaches your colleagues how to update opening hours.</p>",
        '<a href="/contact">Book a call with Acme</a>',
        "</main>; }",
      ].join("\n"),
    };
    const previousPage = {
      ...page,
      content: shorterPage.content.replace(
        "</main>",
        `<section><h2>Old directory</h2><p>${"Archived details for shops that no longer use Acme. ".repeat(20)}</p></section></main>`,
      ),
    };
    const newFile = {
      path: "components/new-banner.tsx", language: "tsx",
      content: "export function NewBanner() { return <aside>News</aside>; }",
    };
    const previousBanner = {
      path: "components/banner.tsx", language: "tsx",
      content: "export function Banner() { return <aside>Original</aside>; }",
    };
    const baseParams = {
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      previousFiles: [previousPage, previousBanner],
      previousVersionId: "ver_previous",
    };

    beforeEach(async () => {
      const actualMerge = await vi.importActual<typeof import("@/lib/gen/version-file-merge")>(
        "@/lib/gen/version-file-merge",
      );
      mergeVersionFilesWithWarnings.mockImplementation(actualMerge.mergeVersionFilesWithWarnings);
    });

    it("persists an intentional deletion within a file alongside a new file despite net shrink", async () => {
      const result = await finalizeAndSaveVersion({
        ...baseParams,
        accumulatedContent: mockFinalizeEmissions([shorterPage, newFile]),
        startedAt: Date.now() - 500,
      });

      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledTimes(1);
      expect(JSON.parse(result.filesJson)).toEqual(expect.arrayContaining([shorterPage, newFile, previousBanner]));
      expect(result.rejectedShrinks).toEqual([]);
      expect(runLlmFixer).not.toHaveBeenCalled();
    });

    it.each(["existing", "new"] as const)(
      "keeps the previous saved version when the %s file is cut off and repair fails",
      async (kind) => {
        const cutOff = {
          ...(kind === "existing" ? previousBanner : newFile),
          content: "export function Banner() { return <aside>",
        };
        const independent = { ...newFile, path: "components/independent.tsx" };

        await expect(finalizeAndSaveVersion({
          ...baseParams,
          accumulatedContent: mockFinalizeEmissions([shorterPage, independent, cutOff]),
          startedAt: Date.now() - 500,
        })).rejects.toMatchObject({
          name: "PartialFileOutputError",
          issues: [`${cutOff.path}: invalid_syntax`],
        });

        expect(runLlmFixer).toHaveBeenCalledWith(
          expect.stringContaining(independent.path),
          expect.any(Array),
          expect.objectContaining({ requiredFiles: [cutOff.path] }),
        );
        expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
      },
    );

    it("preserves valid siblings and new files when the incomplete file can be repaired", async () => {
      const cutOff = { ...previousBanner, content: "export function Banner() { return <aside>" };
      const repaired = { ...previousBanner, content: previousBanner.content.replace("Original", "Repaired") };
      const accumulatedContent = mockFinalizeEmissions([shorterPage, newFile, cutOff]);
      runAutoFix.mockImplementation(async (content: string) => ({
        fixedContent: content, fixes: [], warnings: [], dependencies: [],
      }));
      runLlmFixer.mockResolvedValueOnce({
        fixedContent: serializeCodeProject([repaired]),
        fixedFiles: [repaired.path],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        durationMs: 1200,
      });

      const result = await finalizeAndSaveVersion({
        ...baseParams,
        accumulatedContent,
        startedAt: Date.now() - 500,
      });

      expect(JSON.parse(result.filesJson)).toEqual(expect.arrayContaining([shorterPage, newFile, repaired]));
      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledTimes(1);
    });

    it("cannot lose a new file whose fence never closes before autofix parses it", async () => {
      const accumulatedContent = [
        serializeCodeProject([shorterPage]),
        '```tsx file="components/new-banner.tsx"\nexport function Banner() { return <aside>',
      ].join("\n\n");

      await expect(finalizeAndSaveVersion({
        ...baseParams,
        accumulatedContent,
        startedAt: Date.now() - 500,
      })).rejects.toMatchObject({
        name: "PartialFileOutputError",
        issues: ["components/new-banner.tsx: unclosed file fence"],
      });

      expect(runAutoFix).not.toHaveBeenCalled();
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    });

    it("keeps the previous version when a new page follows an unclosed Markdown file", async () => {
      const accumulatedContent = [
        '```markdown file="README.md"',
        "# Ny",
        serializeCodeProject([shorterPage, newFile]),
      ].join("\n");

      expect(parseCodeProject(accumulatedContent).files).toEqual([shorterPage, newFile]);
      await expect(finalizeAndSaveVersion({
        ...baseParams,
        accumulatedContent,
        startedAt: Date.now() - 500,
      })).rejects.toMatchObject({
        name: "PartialFileOutputError",
        issues: ["README.md: unclosed file fence"],
      });
      expect(runAutoFix).not.toHaveBeenCalled();
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    });

    it("persists a Markdown file with fenced examples alongside the new page", async () => {
      const readme = {
        path: "README.md", language: "markdown", content: [
          "# Ny",
          "```sh",
          "npm run dev",
          "```",
          "````markdown",
          '```tsx file="app/sample-only/page.tsx"',
          "export default function Sample() { return null; }",
          "```",
          "````",
          "Exemplen beskriver hur appen fungerar.",
        ].join("\n"),
      };
      const accumulatedContent = mockFinalizeEmissions([readme, shorterPage, newFile]);
      expect(parseCodeProject(accumulatedContent).files).toEqual([readme, shorterPage, newFile]);

      const result = await finalizeAndSaveVersion({
        ...baseParams,
        accumulatedContent,
        startedAt: Date.now() - 500,
      });

      const persistedFiles = JSON.parse(result.filesJson) as CodeFile[];
      expect(persistedFiles).toEqual(expect.arrayContaining([readme, shorterPage, newFile, previousBanner]));
      expect(persistedFiles.some((file) => file.path === "app/sample-only/page.tsx")).toBe(false);
      expect(runLlmFixer).not.toHaveBeenCalled();
      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledTimes(1);
    });
  });

  it("fails before persist when preflight detects partial file output", async () => {
    runProjectSanityChecks.mockReturnValueOnce({
      valid: false,
      issues: [
        {
          file: "components/trailer-dialog.tsx",
          severity: "error",
          message:
            "File starts with overlapping import statements that look like a partial repair snippet. This usually means a repair/generation step returned a file excerpt instead of a complete file.",
          category: "code_structure_failure",
        },
      ],
    });

    await expect(
      finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      }),
    ).rejects.toMatchObject({
      name: "PartialFileOutputError",
    });

    expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
  });

  it("repairs partial file output via LLM fixer and persists when second preflight passes", async () => {
    const cleanContent =
      '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```';
    const page = parseCodeProject(cleanContent).files[0];
    const partialContent = mockFinalizeEmissions([page, { path: "components/trailer-dialog.tsx", language: "tsx",
      content: 'import { useState } from "react";\nimport import { useEffect } from "react";' }]);
    runAutoFix.mockImplementation(async (content: string) => ({
      fixedContent: content, fixes: [], warnings: [], dependencies: [],
    })).mockResolvedValueOnce({ fixedContent: partialContent, fixes: [], warnings: [], dependencies: [] });
    const actualMerge = await vi.importActual<typeof import("@/lib/gen/version-file-merge")>("@/lib/gen/version-file-merge");
    mergeVersionFilesWithWarnings.mockImplementation(actualMerge.mergeVersionFilesWithWarnings);
    const repairedFile = { path: "components/trailer-dialog.tsx", language: "tsx",
      content: "export default function TrailerDialog() { return <dialog>Trailer</dialog>; }" };
    runProjectSanityChecks
      .mockReturnValueOnce({
        valid: false,
        issues: [
          {
            file: "components/trailer-dialog.tsx",
            severity: "error",
            message:
              "File starts with overlapping import statements that look like a partial repair snippet.",
            category: "code_structure_failure",
          },
        ],
      })
      .mockReturnValueOnce({ valid: true, issues: [] });

    runLlmFixer.mockResolvedValueOnce({
      fixedContent: serializeCodeProject([page, repairedFile]),
      fixedFiles: ["components/trailer-dialog.tsx"],
      missingFiles: [],
      partial: false,
      success: true,
      durationMs: 1200,
    });

    const result = await finalizeAndSaveVersion({
      accumulatedContent: cleanContent,
      chatId: "chat_1",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    expect(result.version.id).toBe("ver_1");
    expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalled();
    expect(runLlmFixer, JSON.stringify(runLlmFixer.mock.calls.map((call) => ({
      errors: call[1], requiredFiles: call[2]?.requiredFiles,
    })))).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result.filesJson)).toContainEqual(expect.objectContaining(repairedFile));
  });

  it.each([
    ["app", "standard", "app_intent"],
    ["website", "premium", "high_quality_target"],
  ] as const)("retains verification on fast copy edits for %s / %s", (buildIntent, qualityTarget, reason) => {
    const buildSpec = baseBuildSpec({
      buildIntent, qualityTarget, generationMode: "followUp", changeScope: "copy",
      verificationPolicy: "fast", contextPolicy: "light",
    });
    const finalizePath = resolveFinalizePathPolicy({ buildSpec, repairPassIndex: 0 });
    expect(finalizePath.runDeepPath).toBe(true);
    expect(resolveVerifierPassPolicy({ buildSpec, finalizePath, repairPassIndex: 0 })).toEqual({ run: true, reason });
  });

  it("runs the verifier for every integrations-stage build, even a standard-quality one", () => {
    const buildSpec = baseBuildSpec({
      stage: "integrations", qualityTarget: "standard", buildIntent: "website", generationMode: "followUp",
      changeScope: "local-layout", verificationPolicy: "standard", contextPolicy: "light",
    });
    const finalizePath = resolveFinalizePathPolicy({ buildSpec, repairPassIndex: 0 });
    expect(finalizePath.runDeepPath).toBe(true);
    expect(resolveVerifierPassPolicy({ buildSpec, finalizePath, repairPassIndex: 0 })).toEqual({ run: true, reason: "integrations_stage" });
    expect(resolveVerifierPassPolicy({ buildSpec: { ...buildSpec, stage: "design" }, finalizePath, repairPassIndex: 0 }))
      .toEqual({ run: false, reason: "no_verifier_signal" });
  });

  it.each(["premium", "ultra"] as const)("keeps a generated copy edit on the selected %s verification path", (resolvedTier) => {
    const buildSpec = baseBuildSpec({
      qualityTarget: "standard", generationMode: "followUp", changeScope: "copy",
      verificationPolicy: "fast", contextPolicy: "light",
    });
    const finalizePath = resolveFinalizePathPolicy({ resolvedTier, buildSpec, repairPassIndex: 0 });
    expect(finalizePath).toEqual({ runDeepPath: true, reason: "high_quality_profile" });
    expect(resolveVerifierPassPolicy({ buildSpec, finalizePath, repairPassIndex: 0 }).run).toBe(true);
  });

  it("skips deep-path image materialization and verifier for light follow-up finalize", async () => {
    const progressEvents: Array<{ event: string; data: Record<string, unknown> }> = [];

    const result = await finalizeAndSaveVersion({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_1",
      model: "gpt-5.4",
      buildIntent: "website",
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
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 36_000,
          refsChars: 12_000,
          systemContextChars: 48_000,
        },
        routeRealization: {
          mode: "full",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: [],
        },
      },
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      onProgress: (event, data) => progressEvents.push({ event, data }),
    });

    expect(materializeImages).not.toHaveBeenCalled();
    expect(runVerifierPass).not.toHaveBeenCalled();
    expect(result.telemetryRecordId).toBe("telemetry_1");
    expect(progressEvents).toContainEqual({
      event: "materialize_images",
      data: { phase: "skipped", reason: "light_followup_fast_policy" },
    });
    expect(progressEvents).toContainEqual({
      event: "verifier",
      data: { phase: "skipped", reason: "light_followup_fast_policy" },
    });
    expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        qualityGateResult: "preflight_passed",
        retryCount: 0,
        meta: expect.objectContaining({
          finalizePath: "light",
          finalizePathReason: "light_followup_fast_policy",
          repairPassIndex: 0,
          buildSpec: expect.objectContaining({
            generationMode: "followUp",
            changeScope: "copy",
            stage: "design",
            verificationPolicy: "fast",
            contextPolicy: "light",
          }),
          autofix: expect.objectContaining({
            fixCount: 0,
            warningCount: 0,
          }),
          preflight: expect.objectContaining({
            previewBlocked: false,
            verificationBlocked: false,
          }),
        }),
      }),
    );
  });

  describe("finalize telemetry and persistence", () => {
    it("init with premium quality target records preflight_passed and full default telemetry", async () => {
      const result = await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        buildIntent: "website",
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: null,
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "premium",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: ["marketing-sites"],
          forbiddenPatterns: ["leave_bracket_placeholders"],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
          routeRealization: {
            mode: "full",
            primaryRoutePath: "/",
            fullRoutePaths: ["/"],
            shellRoutePaths: [],
          },
        },
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          qualityGateResult: "preflight_passed",
          meta: expect.objectContaining({
            buildSpec: expect.objectContaining({
              qualityTarget: "premium",
              stage: "design",
            }),
            finalizePath: "full",
            finalizePathReason: "default",
            postStreamSteps: expect.objectContaining({
              autofix: expect.objectContaining({ status: "done" }),
              url_expand: expect.objectContaining({ status: "done" }),
              materialize_images: expect.objectContaining({
                status: "done",
                maxReplacements: 7,
              }),
              validate_syntax: expect.objectContaining({ status: "done" }),
              verifier: expect.objectContaining({
                status: "done",
                trigger: "high_quality_target",
              }),
              parse_merge_preflight: expect.objectContaining({ status: "done" }),
            }),
          }),
        }),
      );
      expect(materializeImages).toHaveBeenCalledWith(expect.any(String), {
        maxReplacements: 7,
      });
      expect(runVerifierPass).toHaveBeenCalled();
      expect(result.telemetryRecordId).not.toBeNull();
    });

    it("skips verifier when standard init has no verifier signal", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        buildIntent: "website",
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
          referenceCategories: ["marketing-sites"],
          forbiddenPatterns: ["leave_bracket_placeholders"],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
          routeRealization: {
            mode: "full",
            primaryRoutePath: "/",
            fullRoutePaths: ["/"],
            shellRoutePaths: [],
          },
        },
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(runVerifierPass).not.toHaveBeenCalled();
      expect(materializeImages).toHaveBeenCalledWith(expect.any(String), {
        maxReplacements: 6,
      });
      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({
            postStreamSteps: expect.objectContaining({
              verifier: expect.objectContaining({
                status: "skipped",
                reason: "no_verifier_signal",
              }),
            }),
          }),
        }),
      );
    });

    it("follow-up with fast verification skips materializeImages and records light light_followup telemetry", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        chatId: "chat_1",
        model: "gpt-5.4",
        buildIntent: "website",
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
          referenceCategories: ["marketing-sites"],
          forbiddenPatterns: ["leave_bracket_placeholders"],
          tokenBudgets: {
            scaffoldChars: 36_000,
            refsChars: 12_000,
            systemContextChars: 48_000,
          },
          routeRealization: {
            mode: "full",
            primaryRoutePath: "/",
            fullRoutePaths: ["/"],
            shellRoutePaths: [],
          },
        },
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(materializeImages).not.toHaveBeenCalled();
      expect(runVerifierPass).not.toHaveBeenCalled();
      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({
            finalizePath: "light",
            finalizePathReason: "light_followup_fast_policy",
            postStreamSteps: expect.objectContaining({
              materialize_images: expect.objectContaining({
                status: "skipped",
                reason: "light_followup_fast_policy",
              }),
              verifier: expect.objectContaining({
                status: "skipped",
                reason: "light_followup_fast_policy",
              }),
            }),
          }),
        }),
      );
    });

    it("deep path registers materialize_images via recordPhaseDuration", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent: BASIC_GENERATED_CONTENT,
        chatId: "chat_1",
        model: "gpt-5.4",
        buildIntent: "website",
        buildSpec: baseBuildSpec({ qualityTarget: "premium" }),
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(materializeImages).toHaveBeenCalled();
      expect(recordPhaseDuration).toHaveBeenCalledWith(
        "materialize_images",
        expect.any(Number),
        expect.objectContaining({ kind: "init" }),
      );
    });

    it("light path still records materialize_images as 0 ms (skipped, intentional)", async () => {
      await finalizeAndSaveVersion({
        accumulatedContent: BASIC_GENERATED_CONTENT,
        chatId: "chat_1",
        model: "gpt-5.4",
        buildIntent: "website",
        buildSpec: baseBuildSpec({
          generationMode: "followUp",
          changeScope: "copy",
          qualityTarget: "standard",
          verificationPolicy: "fast",
          contextPolicy: "light",
        }),
        resolvedScaffold: null,
        urlMap: {},
        startedAt: Date.now() - 500,
      });

      expect(materializeImages).not.toHaveBeenCalled();
      expect(recordPhaseDuration).toHaveBeenCalledWith(
        "materialize_images",
        0,
        expect.objectContaining({ kind: "followup" }),
      );
      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({
            postStreamSteps: expect.objectContaining({
              materialize_images: expect.objectContaining({
                status: "skipped",
              }),
            }),
          }),
        }),
      );
    });
  });

  // SAJ-25 — pruneStaleVersionErrorLogs acceptance.
  describe("SAJ-25 — pruneStaleVersionErrorLogs", () => {
    const baseFinalizeArgs = () => ({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_saj25",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
    });

    it("init pass (repairPassIndex=0) does NOT call prune even on clean finalize", async () => {
      await finalizeAndSaveVersion({
        ...baseFinalizeArgs(),
        repairPassIndex: 0,
      });
      expect(pruneStaleVersionErrorLogs).not.toHaveBeenCalled();
    });

    it("clean follow-up pass (repairPassIndex=1) calls prune with the version id and current pass index", async () => {
      pruneStaleVersionErrorLogs.mockResolvedValue(2);
      await finalizeAndSaveVersion({
        ...baseFinalizeArgs(),
        repairPassIndex: 1,
        targetVersionId: "ver_existing",
      });
      expect(pruneStaleVersionErrorLogs).toHaveBeenCalledTimes(1);
      expect(pruneStaleVersionErrorLogs).toHaveBeenCalledWith("ver_1", 1);
    });

    it("verifier-only blockers do not prevent pruning older repair-pass logs", async () => {
      runVerifierPass.mockResolvedValueOnce({
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail: "src/app/page.tsx: CTA href is empty",
          },
        ],
        quality: [],
      });

      await finalizeAndSaveVersion({
        ...baseFinalizeArgs(),
        repairPassIndex: 1,
        targetVersionId: "ver_existing",
      });

      expect(pruneStaleVersionErrorLogs).toHaveBeenCalledTimes(1);
      expect(pruneStaleVersionErrorLogs).toHaveBeenCalledWith("ver_1", 1);
    });

    it("current preflight errors still prevent pruning older repair-pass logs", async () => {
      runProjectSanityChecks.mockReturnValueOnce({
        valid: false,
        issues: [
          {
            file: "src/app/page.tsx",
            severity: "error",
            message: "Missing required export",
          },
        ],
      });

      await finalizeAndSaveVersion({
        ...baseFinalizeArgs(),
        repairPassIndex: 1,
        targetVersionId: "ver_existing",
      });

      expect(pruneStaleVersionErrorLogs).not.toHaveBeenCalled();
    });

    it("syntax validation failures prevent pruning older repair-pass logs", async () => {
      validateAndFix.mockResolvedValueOnce({
        content:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
        hadErrors: true,
        fixerUsed: false,
        fixerImproved: false,
        errorsBefore: 2,
        errorsAfter: 2,
        passes: 1,
        status: "failed",
        pipelineError: null,
        earlyStopReason: "no_improvement",
      });

      await finalizeAndSaveVersion({
        ...baseFinalizeArgs(),
        repairPassIndex: 1,
        targetVersionId: "ver_existing",
      });

      expect(pruneStaleVersionErrorLogs).not.toHaveBeenCalled();
    });

    it("prune failure is non-fatal — finalize still completes (best-effort)", async () => {
      pruneStaleVersionErrorLogs.mockRejectedValue(new Error("transient db error"));
      const result = await finalizeAndSaveVersion({
        ...baseFinalizeArgs(),
        repairPassIndex: 1,
        targetVersionId: "ver_existing",
      });
      expect(result.version.id).toBe("ver_1");
      expect(pruneStaleVersionErrorLogs).toHaveBeenCalledTimes(1);
    });
  });

  // Repair-loop hardening B — verifier re-run after LLM-fixer.
  // The re-run is unconditional (was hardcoded ON via the now-removed
  // FEATURES.verifierRerunAfterFix flag, inlined 2026-04-28).
  describe("Phase 2B — verifier re-run after LLM-fixer", () => {
    const verifierTriggeringBuildSpec = {
      buildIntent: "website" as const,
      generationMode: "init" as const,
      changeScope: "redesign" as const,
      scaffoldId: null,
      routePlanSummary: "prompt:one-page:/",
      stylePack: "brand-led",
      qualityTarget: "premium" as const,
      stage: "design" as const,
      verificationPolicy: "standard" as const,
      contextPolicy: "normal" as const,
      referenceCategories: [],
      forbiddenPatterns: [],
      tokenBudgets: {
        scaffoldChars: 36_000,
        refsChars: 12_000,
        systemContextChars: 48_000,
      },
      routeRealization: {
        mode: "full" as const,
        primaryRoutePath: "/",
        fullRoutePaths: ["/"],
        shellRoutePaths: [],
      },
    };

    const baseArgs = () => ({
      accumulatedContent:
        '```tsx file="src/app/page.tsx"\nexport default function Page() { return (<main><h1>Hello from Acme</h1><p>Welcome to Acme — modern infrastructure, careful onboarding, friendly support every day, and a dedicated success manager who actually picks up the phone within seconds of dialing</p></main>); }\n```',
      chatId: "chat_2b",
      model: "gpt-5.4",
      resolvedScaffold: null,
      urlMap: {},
      startedAt: Date.now() - 500,
      buildSpec: verifierTriggeringBuildSpec,
    });

    it("blocking → fix succeeds → rerun reports clean → no rerun-blocking findings persisted", async () => {
      // First verifier call: 1 blocking finding.
      // Second verifier call (rerun): 0 blocking findings.
      runVerifierPass
        .mockResolvedValueOnce({
          blocking: [{ id: "missing-h1", detail: "page missing h1" }],
          quality: [],
        })
        .mockResolvedValueOnce({ blocking: [], quality: [] });
      runLlmFixer.mockResolvedValue({
        fixedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return <h1>Hello</h1>; }\n```',
        fixedFiles: [],
        missingFiles: [],
        partial: false,
        success: true,
        durationMs: 50,
      });
      await finalizeAndSaveVersion(baseArgs());
      // Two verifier calls: initial pass + rerun.
      expect(runVerifierPass).toHaveBeenCalledTimes(2);
      // Telemetry should reflect a clean rerun.
      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({
            preflight: expect.objectContaining({
              verifierBlocked: false,
              verifierBlockingFindingCount: 0,
            }),
          }),
        }),
      );
    });

    it("blocking → fix succeeds → rerun reports still-blocking → keeps findings + verifierBlocked", async () => {
      runVerifierPass
        .mockResolvedValueOnce({
          blocking: [{ id: "missing-h1", detail: "page missing h1" }],
          quality: [],
        })
        .mockResolvedValueOnce({
          blocking: [{ id: "missing-h1", detail: "page still missing h1" }],
          quality: [],
        });
      runLlmFixer.mockResolvedValue({
        fixedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return <div>Still missing h1</div>; }\n```',
        fixedFiles: [],
        missingFiles: [],
        partial: false,
        success: true,
        durationMs: 50,
      });
      await finalizeAndSaveVersion(baseArgs());
      expect(runVerifierPass).toHaveBeenCalledTimes(2);
      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({
            preflight: expect.objectContaining({
              verifierBlocked: true,
              verifierBlockingFindingCount: 1,
            }),
          }),
        }),
      );
    });

    it("postmortem 2026-04-28: rerun reports REGRESSION (3>2) → success:false in devLog (was true)", async () => {
      // Postmortem run `20260428-041927-freeform`: the verifier-pass.fixer
      // devLog row was emitted with `success: true` even when
      // `findingsAfterRerun: 3` exceeded `findingsBefore: 2`. That gave UI
      // and telemetry a false-positive "fixed" signal. The fix anchors
      // `success` on `rerunBlockingCount < findings.blocking.length`.
      runVerifierPass
        .mockResolvedValueOnce({
          blocking: [
            { id: "missing-h1", detail: "page missing h1" },
            { id: "missing-meta", detail: "page missing meta" },
          ],
          quality: [],
        })
        .mockResolvedValueOnce({
          blocking: [
            { id: "missing-h1", detail: "page missing h1" },
            { id: "missing-meta", detail: "page missing meta" },
            { id: "broken-import", detail: "extra blocker added" },
          ],
          quality: [],
        });
      runLlmFixer.mockResolvedValue({
        fixedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return <h1>Still bad</h1>; }\n```',
        fixedFiles: [],
        missingFiles: [],
        partial: false,
        success: true,
        durationMs: 50,
      });
      devLogAppend.mockClear();
      await finalizeAndSaveVersion(baseArgs());
      expect(runVerifierPass).toHaveBeenCalledTimes(2);
      const fixerLogCalls = devLogAppend.mock.calls.filter(
        (call) =>
          call[1] &&
          typeof call[1] === "object" &&
          (call[1] as { type?: string }).type === "verifier-pass.fixer",
      );
      expect(fixerLogCalls).toHaveLength(1);
      const fixerLogPayload = fixerLogCalls[0]?.[1] as Record<string, unknown>;
      expect(fixerLogPayload.success).toBe(false);
      expect(fixerLogPayload.fixerImproved).toBe(false);
      expect(fixerLogPayload.findingsBefore).toBe(2);
      expect(fixerLogPayload.findingsAfterRerun).toBe(3);
      expect(fixerLogPayload.repairGateSuccess).toBe(true);
    });

    it("SAJ-61 c5: rerun failure → keeps the original blockers so UI does not lie 'fixed'", async () => {
      // Pre-SAJ-61 the rerun-failure branch fell through to an optimistic
      // clear (`verifierBlockingFindings = []`). That meant the UI saw
      // `verifierBlocked: false` even though the verifier never had a chance
      // to confirm anything was actually fixed. The new behaviour is to
      // keep the original blocking findings — the version stays correctly
      // verifier-blocked until a clean rerun says otherwise.
      runVerifierPass
        .mockResolvedValueOnce({
          blocking: [{ id: "missing-h1", detail: "page missing h1" }],
          quality: [],
        })
        .mockRejectedValueOnce(new Error("rerun aborted"));
      runLlmFixer.mockResolvedValue({
        fixedContent:
          '```tsx file="src/app/page.tsx"\nexport default function Page() { return <h1>Hello</h1>; }\n```',
        fixedFiles: [],
        missingFiles: [],
        partial: false,
        success: true,
        durationMs: 50,
      });
      await finalizeAndSaveVersion(baseArgs());
      expect(runVerifierPass).toHaveBeenCalledTimes(2);
      expect(createGenerationTelemetryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({
            preflight: expect.objectContaining({ verifierBlocked: true }),
          }),
        }),
      );
    });
  });
});
