import { describe, expect, it, vi } from "vitest";

// Force the dossier pipeline ON (off by default under NODE_ENV=test) so the
// real selection + F3-scope path runs end-to-end through
// `resolveOrchestrationBase` against the real dossier registry.
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    FEATURES: { ...actual.FEATURES, useDossierPipeline: true },
  };
});

import { resolveOrchestrationBase, type OrchestrationInput } from "./orchestrate";
import { buildFollowUpBriefFromSnapshot, type FollowUpContract } from "./orchestration-snapshot";
import {
  buildInstructionDossierPart,
  readInstructionDossierIds,
  updateInstructionDossierIds,
} from "./dossiers/instruction-selection";
import type { InferredCapabilities } from "./capability-inference";

const noCapabilities: InferredCapabilities = {
  needsMotion: false,
  needs3D: false,
  needsPhysics: false,
  needsParallax: false,
  needsPayments: false,
  needsCharts: false,
  needsDatabase: false,
  needsAuth: false,
  needsAppShell: false,
  needsDataUI: false,
  needsForms: false,
  needsGame: false,
  needsEcommerce: false,
  needsCarousel: false,
  needsPremiumVisuals: false,
  needsCalendar: false,
  needsCommandSearch: false,
  needsThemeToggle: false,
};

function followUpContract(capabilities: string[]): FollowUpContract {
  return {
    baseVersionId: "ver_base",
    snapshotBrief: null,
    scaffoldId: null,
    variantId: null,
    routePlan: { existingRoutePaths: [], existingShellRoutePaths: [] },
    capabilities,
    f3ApprovedCapabilities: [],
    qualityTarget: null,
    previewSessionId: null,
  };
}

function baseInput(overrides: Partial<OrchestrationInput>): OrchestrationInput {
  const prompt = "Gör rubriken större och knappen blå.";
  return {
    prompt,
    rawPrompt: prompt,
    routePlanPrompt: prompt,
    buildSpecPrompt: prompt,
    contractsPrompt: prompt,
    capabilitiesPrompt: prompt,
    scaffoldMatchPrompt: prompt,
    buildIntent: "website",
    generationMode: "followUp",
    scaffoldMode: "auto",
    embeddingScaffoldMatch: false,
    previousFilesCount: 3,
    capabilities: noCapabilities,
    promptStrategyMeta: { strategy: "direct", promptType: "freeform" },
    ...overrides,
  };
}

// Review round 2, fix 11a: integration-level proof that the F3 capability
// scope ONLY runs in the integrations stage — design rounds keep the full
// can-only-grow floor untouched.
describe("resolveOrchestrationBase — F3 capability-scope stage gating", () => {
  it("design round does NOT scope: the floor restores a non-muted capability the message never mentions", async () => {
    const base = await resolveOrchestrationBase(
      baseInput({
        lifecycleStage: "design",
        followUpContract: followUpContract(["gallery-lightbox"]),
        previousFilePaths: ["app/page.tsx"],
      }),
    );
    // `gallery-lightbox` (soft, F2-usable) is restored by can-only-grow even
    // though this follow-up message is a pure visual tweak.
    expect(base.dossierRequestedCapabilities).toContain("gallery-lightbox");
  });

  it("integrations round DOES scope: floor-only capabilities without ask/approval/evidence are dropped, file-evidenced ones survive", async () => {
    const base = await resolveOrchestrationBase(
      baseInput({
        lifecycleStage: "integrations",
        // Inflated floor from earlier rounds: payments/analytics were brief
        // speculation; ai-chat was actually built (file evidence).
        followUpContract: followUpContract([
          "payments",
          "analytics",
          "ai-chat",
          "gallery-lightbox",
        ]),
        previousFilePaths: [
          "app/page.tsx",
          "app/api/chat/route.ts",
          "components/chat-panel.tsx",
        ],
      }),
    );
    expect(base.dossierRequestedCapabilities).toEqual(["ai-chat"]);
    const selectedIds = (base.dossierSelection?.selected ?? []).map((s) => s.entry.id);
    expect(selectedIds).toEqual(["openai-chat"]);
  });

  it("integrations round with an empty scoped set selects NOTHING (brief fallback disabled)", async () => {
    const base = await resolveOrchestrationBase(
      baseInput({
        lifecycleStage: "integrations",
        // Brief nominates capabilities, but nothing is asked/approved/evidenced.
        brief: { requestedCapabilities: ["payments", "analytics"] },
        followUpContract: followUpContract([]),
        previousFilePaths: ["app/page.tsx"],
      }),
    );
    expect(base.dossierRequestedCapabilities).toEqual([]);
    expect(base.dossierSelection?.selected ?? []).toEqual([]);
  });

  it("build-button F3 round selects the durably approved OpenAI dossier with an empty floor", async () => {
    const prompt = "Bygg integrationer nu utifrån den finaliserade designversionen.";
    const base = await resolveOrchestrationBase(
      baseInput({
        lifecycleStage: "integrations",
        prompt,
        rawPrompt: prompt,
        routePlanPrompt: prompt,
        buildSpecPrompt: prompt,
        contractsPrompt: prompt,
        capabilitiesPrompt: prompt,
        scaffoldMatchPrompt: prompt,
        brief: null,
        followUpContract: {
          ...followUpContract([]),
          f3ApprovedCapabilities: ["ai-chat"],
          f3ApprovedProviders: ["openai-chat"],
        },
        dossierProviderHints: ["openai-chat"],
        previousFilePaths: ["app/page.tsx"],
      }),
    );

    expect(base.dossierRequestedCapabilities).toEqual(["ai-chat"]);
    expect((base.dossierSelection?.selected ?? []).map((selected) => selected.entry.id)).toEqual([
      "openai-chat",
    ]);
  });
});

describe("resolveOrchestrationBase — F2 mute vs brief fallback", () => {
  it("design round: muted hard caps stay out of selection even when brief still lists them", async () => {
    // Prod 2026-08-11 (chat 72cbc979…): F2 mute dropped ai-chat/auth, then
    // brief fallback re-selected openai-chat + clerk-auth and the LLM wrote a
    // local-demo panel next to a live verbatim /api/chat route.
    const prompt =
      "Byråsajit med inloggning och en AI-chatt som svarar kunder via OpenAI.";
    const base = await resolveOrchestrationBase(
      baseInput({
        generationMode: "init",
        lifecycleStage: "design",
        prompt,
        rawPrompt: prompt,
        routePlanPrompt: prompt,
        buildSpecPrompt: prompt,
        contractsPrompt: prompt,
        capabilitiesPrompt: prompt,
        scaffoldMatchPrompt: prompt,
        brief: { requestedCapabilities: ["ai-chat", "auth"] },
        followUpContract: undefined,
        previousFilesCount: 0,
        previousFilePaths: [],
      }),
    );

    expect(base.mutedCapabilities).toEqual(expect.arrayContaining(["ai-chat", "auth"]));
    expect(base.dossierRequestedCapabilities).not.toContain("ai-chat");
    expect(base.dossierRequestedCapabilities).not.toContain("auth");
    const selectedIds = (base.dossierSelection?.selected ?? []).map((s) => s.entry.id);
    expect(selectedIds).not.toContain("openai-chat");
    expect(selectedIds).not.toContain("clerk-auth");
  });

  it("design round: soft F2-ok brief caps still select when hard caps are muted", async () => {
    const prompt = "Landningssida med bildgalleri plus framtida AI-chatt.";
    const base = await resolveOrchestrationBase(
      baseInput({
        generationMode: "init",
        lifecycleStage: "design",
        prompt,
        rawPrompt: prompt,
        routePlanPrompt: prompt,
        buildSpecPrompt: prompt,
        contractsPrompt: prompt,
        capabilitiesPrompt: prompt,
        scaffoldMatchPrompt: prompt,
        brief: { requestedCapabilities: ["ai-chat", "gallery-lightbox"] },
        followUpContract: undefined,
        previousFilesCount: 0,
        previousFilePaths: [],
      }),
    );

    expect(base.mutedCapabilities).toContain("ai-chat");
    expect(base.dossierRequestedCapabilities).toContain("gallery-lightbox");
    expect(base.dossierRequestedCapabilities).not.toContain("ai-chat");
    const selectedIds = (base.dossierSelection?.selected ?? []).map((s) => s.entry.id);
    expect(selectedIds).toContain("gallery-lightbox");
    expect(selectedIds).not.toContain("openai-chat");
  });
});

describe("resolveOrchestrationBase — explicit capability removal", () => {
  it("removes Stripe from inference, contracts, dossier selection, and file ownership", async () => {
    const prompt = "Ta bort Stripe-betalningsgrejjen helt.";
    const base = await resolveOrchestrationBase(
      baseInput({
        prompt,
        rawPrompt: prompt,
        capabilitiesPrompt: prompt,
        contractsPrompt: prompt,
        lifecycleStage: "design",
        capabilities: { ...noCapabilities, needsPayments: true },
        brief: { requestedCapabilities: ["payments"] },
        followUpContract: {
          ...followUpContract(["payments"]),
          f3ApprovedCapabilities: ["payments"],
          f3ApprovedProviders: ["stripe"],
        },
        previousFilePaths: [
          "components/checkout-button.tsx",
          "app/api/checkout-session/route.ts",
          "components/integration-config-notice.tsx",
        ],
      }),
    );

    expect(base.removedCapabilities).toEqual(["payments"]);
    expect(base.removedDossierIds).toEqual(["stripe-checkout"]);
    expect(base.f3ApprovedCapabilities).toEqual([]);
    expect(base.f3ApprovedProviders).toEqual([]);
    expect(base.capabilities.needsPayments).toBe(false);
    expect(base.effectiveBrief?.requestedCapabilities).toEqual([]);
    expect(base.dossierRequestedCapabilities).not.toContain("payments");
    expect(base.dossierSelection?.selected ?? []).toEqual([]);
    expect(base.capabilityHints).toContain("Explicit capability removal");
    expect(base.preGenerationContracts.contracts.paymentProvider).toBeUndefined();
    expect(
      base.preGenerationContracts.contracts.integrations.map(
        (integration) => integration.provider,
      ),
    ).not.toContain("stripe");
  });

  it("persists current-round F3 approvals instead of overwriting them with empty arrays", async () => {
    const base = await resolveOrchestrationBase(
      baseInput({
        lifecycleStage: "integrations",
        requestedDossierCapabilities: ["payments"],
        dossierProviderHints: ["stripe"],
        followUpContract: followUpContract([]),
        previousFilePaths: ["app/page.tsx"],
      }),
    );

    expect(base.f3ApprovedCapabilities).toContain("payments");
    expect(base.f3ApprovedProviders).toContain("stripe");
  });

  it("keeps explicit removal authoritative over F3 file evidence", async () => {
    const prompt = "Ta bort Stripe helt.";
    const base = await resolveOrchestrationBase(
      baseInput({
        prompt,
        rawPrompt: prompt,
        capabilitiesPrompt: prompt,
        lifecycleStage: "integrations",
        capabilities: { ...noCapabilities, needsPayments: true },
        followUpContract: followUpContract(["payments"]),
        previousFilePaths: [
          "app/api/checkout-session/route.ts",
          "components/integration-config-notice.tsx",
        ],
      }),
    );

    expect(base.removedCapabilities).toEqual(["payments"]);
    expect(base.dossierRequestedCapabilities).not.toContain("payments");
    expect(base.dossierSelection?.selected ?? []).toEqual([]);
  });

  it("keeps a durable removal authoritative over residual F3 file evidence", async () => {
    const prompt = "Bygg integrationer nu utifrån den finaliserade designversionen.";
    const base = await resolveOrchestrationBase(
      baseInput({
        prompt,
        rawPrompt: prompt,
        capabilitiesPrompt: prompt,
        lifecycleStage: "integrations",
        followUpContract: {
          ...followUpContract([]),
          removedCapabilities: ["ai-chat"],
        },
        previousFilePaths: ["app/api/chat/route.ts"],
      }),
    );

    expect(base.removedCapabilities).toEqual([]);
    expect(base.fileEvidenceCapabilities).toContain("ai-chat");
    expect(base.dossierRequestedCapabilities).not.toContain("ai-chat");
    expect(base.dossierSelection?.selected ?? []).toEqual([]);
  });
});

// Prod chat 92c84c88 (2026-11-28..30): a pasted slogan containing "game" set
// `interactive-game` once, and the can-only-grow floor then re-selected the
// instruction-only game dossier on five unrelated follow-ups.
describe("resolveOrchestrationBase — instruction-only capabilities and the floor", () => {
  const selectedIds = (base: Awaited<ReturnType<typeof resolveOrchestrationBase>>) =>
    (base.dossierSelection?.selected ?? []).map((selected) => selected.entry.id);

  it("does not re-select the game dossier on a follow-up that is not about a game", async () => {
    // The owner's actual next message in that chat.
    const prompt =
      "lägg en sportsnavigator knapp på första sidan längst upp lägg den bredvid business navigator knappen. flytta språk till längst ut till höger";
    const base = await resolveOrchestrationBase(
      baseInput({
        prompt,
        rawPrompt: prompt,
        routePlanPrompt: prompt,
        buildSpecPrompt: prompt,
        contractsPrompt: prompt,
        capabilitiesPrompt: prompt,
        scaffoldMatchPrompt: prompt,
        lifecycleStage: "design",
        followUpContract: followUpContract(["interactive-game", "gallery-lightbox"]),
        previousFilePaths: ["app/page.tsx", "components/site-header.tsx"],
      }),
    );

    // Out of the floor that is persisted for the next round, so the chat heals.
    expect(base.dossierRequestedCapabilities).toEqual(["gallery-lightbox"]);
    expect(selectedIds(base)).not.toContain("interactive-game-loop");
    // An established capability with a file of its own is still protected.
    expect(selectedIds(base)).toContain("gallery-lightbox");
  });

  it("still selects the game dossier on a follow-up that asks for a game", async () => {
    const prompt = "Lägg till ett litet spel där man fångar bollar och samlar poäng.";
    const base = await resolveOrchestrationBase(
      baseInput({
        prompt,
        rawPrompt: prompt,
        routePlanPrompt: prompt,
        buildSpecPrompt: prompt,
        contractsPrompt: prompt,
        capabilitiesPrompt: prompt,
        scaffoldMatchPrompt: prompt,
        lifecycleStage: "design",
        capabilities: { ...noCapabilities, needsGame: true },
        followUpContract: followUpContract([]),
        previousFilePaths: ["app/page.tsx"],
      }),
    );

    expect(base.dossierRequestedCapabilities).toContain("interactive-game");
    expect(selectedIds(base)).toContain("interactive-game-loop");
    expect(base.instructionDossierIds).toEqual(["interactive-game-loop"]);
  });

  it.each([
    ["interactive-game", "interactive-game-loop", "Lägg till Pac-Man.", "Ta bort Pac-Man."],
    ["video-embed", "native-video-embed", "Bädda in en video.", "Ta bort videon från startsidan."],
  ])("keeps the explicit %s instruction on its branch without re-injecting it", async (
    capability, dossierId, add, remove,
  ) => {
    const savedBrief = buildFollowUpBriefFromSnapshot({
      briefSummary: { projectTitle: "Äldre projekt", requestedCapabilities: [capability] },
    });
    expect(savedBrief).toEqual({ projectTitle: "Äldre projekt" });

    const run = (prompt: string, removedCapabilities: string[] = []) =>
      resolveOrchestrationBase(baseInput({
        prompt,
        rawPrompt: prompt,
        capabilitiesPrompt: prompt,
        lifecycleStage: "integrations",
        brief: savedBrief,
        followUpContract: {
          ...followUpContract([capability]),
          removedCapabilities,
        },
        previousFilePaths: ["app/page.tsx"],
      }));

    const chosen = await run(add);
    expect(chosen.instructionDossierIds).toEqual([dossierId]);
    const first = updateInstructionDossierIds([], chosen.instructionDossierIds, chosen.removedCapabilities);

    const neutral = await run("Ta bort texten \"before the game begins\" från rubriken.");
    expect(selectedIds(neutral)).not.toContain(dossierId);
    expect(neutral.dossierRequestedCapabilities).not.toContain(capability);
    const inherited = updateInstructionDossierIds(first, neutral.instructionDossierIds, neutral.removedCapabilities);
    expect(inherited).toEqual([dossierId]);

    const removed = await run(remove);
    expect(removed.removedCapabilities).toContain(capability);
    expect(selectedIds(removed)).not.toContain(dossierId);
    const afterRemoval = updateInstructionDossierIds(inherited, removed.instructionDossierIds, removed.removedCapabilities);
    expect(afterRemoval).toEqual([]);

    const later = await run("Byt färg på rubriken.", [capability]);
    expect(selectedIds(later)).not.toContain(dossierId);
    expect(updateInstructionDossierIds(afterRemoval, later.instructionDossierIds, later.removedCapabilities)).toEqual([]);

    const addedAgain = await run(add, [capability]);
    expect(selectedIds(addedAgain)).toContain(dossierId);
    expect(updateInstructionDossierIds(afterRemoval, addedAgain.instructionDossierIds, addedAgain.removedCapabilities))
      .toEqual([dossierId]);

    const storedBeforeRemoval = [buildInstructionDossierPart("old-branch", inherited)];
    expect(readInstructionDossierIds(storedBeforeRemoval, "old-branch")).toEqual([dossierId]);
    expect(readInstructionDossierIds(storedBeforeRemoval, "after-removal")).toEqual([]);
  });
});
