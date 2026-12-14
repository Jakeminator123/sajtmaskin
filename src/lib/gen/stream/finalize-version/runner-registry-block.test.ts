import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveBuildSpec } from "@/lib/gen/build-spec";
import { buildOrchestrationContract } from "@/lib/gen/orchestration-contract";
import type { GenerationFinalizeInput } from "@/lib/gen/generation-input-package";
import type { RoutePlan } from "@/lib/gen/route-plan";
import * as customerSection from "@/lib/sajtmaskin-registry/customer-section";
import * as sourceReceipt from "@/lib/gen/orchestrate/source-receipt";
import * as fastPath from "./fast-path";
import * as chatRepo from "@/lib/db/chat-repository-pg";

// runner.ts importerar chat-repository-pg → db/client.ts transitivt.
vi.mock("@/lib/db/client", () => ({
  getDb: () => {
    throw new Error("getDb() not used in registry-block tests");
  },
  isBuildPhase: () => true,
}));

const { finalizeAndSaveVersion } = await import("./runner");
const { RegistryBlockUnverifiedError } = await import("./errors");

const page = { path: "app/page.tsx", language: "tsx", content: "export default function Page() { return <main />; }" };

function input(): GenerationFinalizeInput {
  const routePlan: RoutePlan = {
    provenance: { primarySource: "prompt", sources: ["prompt"] },
    siteType: "one-page",
    reason: "explicit empty route plan",
    routes: [],
  };
  const preGenerationContracts = {
    contracts: { dataMode: "none" as const, integrations: [], envVars: [] },
    unresolvedDecisions: [],
  };
  const buildSpec = deriveBuildSpec({
    prompt: "Lägg in det valda blocket",
    buildIntent: "website",
    generationMode: "followUp",
    resolvedScaffold: null,
    routePlan,
    preGenerationContracts,
  });
  return {
    buildSpec,
    routePlan,
    orchestrationContract: buildOrchestrationContract({ buildSpec, routePlan, resolvedScaffold: null }),
    resolvedScaffold: null,
    lineageHash: "registry-block",
    variantId: null,
    dossierSelection: { selected: [], poolSize: 0, byCapability: {} },
    preGenerationContracts,
    removedCapabilities: [],
    removedDossierIds: [],
    // Only what the runner reads before its two checks.
    acceptedRegistryBlock: { pagePath: page.path, files: [] } as never,
  };
}

// SM-214: both registry-block checks refuse the model's answer after a full
// call, before anything is saved, as a typed error the stream counts.
describe("finalize refusing the customer's accepted registry block", () => {
  const stop = new Error("mocked version writer boundary");
  afterEach(() => vi.restoreAllMocks());

  function run(accumulatedContent: string) {
    const create = vi.spyOn(chatRepo, "addAssistantMessageAndCreateDraftVersion").mockRejectedValue(stop);
    const update = vi.spyOn(chatRepo, "addAssistantMessageAndUpdateExistingVersion").mockRejectedValue(stop);
    const result = finalizeAndSaveVersion({
      accumulatedContent, chatId: "chat_registry", model: "gpt-5.4",
      resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false,
      generationInput: input(),
      previousFiles: [page],
      previousVersionId: "ver_base",
    });
    return { result, create, update };
  }

  it("refuses an answer without the chosen section's page", async () => {
    const { result, create, update } = run("```tsx file=\"app/other.tsx\"\nexport default 1\n```");
    const error = await result.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RegistryBlockUnverifiedError);
    expect(error).toMatchObject({ check: "section" });
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses a result whose files do not carry the block's source", async () => {
    vi.spyOn(customerSection, "prepareRegistrySection").mockReturnValue({ content: page.content } as never);
    vi.spyOn(sourceReceipt, "verifyAcceptedRegistrySource").mockReturnValue(null as never);
    vi.spyOn(fastPath, "runFinalizeFastPath").mockResolvedValue({
      contentForVersion: "```tsx file=" + page.path + "\n" + page.content + "\n```",
      filesJson: JSON.stringify([page]), preflightResult: { postMergeFixes: [], previewStart: { canStartPreview: true } },
      preflightIssues: [], preflightFileCount: 1, previewBlockingReason: null, finalizedFilesForPreview: [page],
      scaffoldRetry: null, verifierBlockingFindings: [], rejectedShrinks: [], rejectedStructural: [],
      selectedDossierEnvKeys: [], crossFileStubs: [], stepTelemetry: {}, repairLedger: { exportInvocations: () => [] },
    } as never);
    const { result, create, update } = run("```tsx file=\"app/page.tsx\"\n" + page.content + "\n```");
    const error = await result.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RegistryBlockUnverifiedError);
    expect(error).toMatchObject({ check: "result" });
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
