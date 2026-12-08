import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectedDossier } from "@/lib/gen/dossiers/types";
import { buildInstructionDossierPart, readInstructionDossierIds, updateInstructionDossierIds } from "@/lib/gen/dossiers/instruction-selection";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import type { PlanIntegrationContract } from "@/lib/gen/plan/schema";
import type { ProjectProviderEvidence } from "@/lib/gen/contract/project-provider-evidence";

const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());
const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getLatestVersion = vi.hoisted(() => vi.fn());
const getPreferredVersion = vi.hoisted(() => vi.fn());
const resolveSelectedDossiersFromSnapshot = vi.hoisted(() => vi.fn());
const selectDossiersForRequest = vi.hoisted(() => vi.fn());
const getVersionFiles = vi.hoisted(() => vi.fn());
const resolveDossiersPresentInVersion = vi.hoisted(() => vi.fn());
const resolveDossierIdsPresentInVersion = vi.hoisted(() => vi.fn(() => [] as string[]));
const extractBriefSummaryFromSnapshot = vi.hoisted(() => vi.fn());
const readF3ApprovedFromSnapshot = vi.hoisted(() =>
  vi.fn(() => ({ capabilities: [] as string[], providers: [] as string[] })),
);
const readMutedCapabilitiesFromSnapshot = vi.hoisted(() => vi.fn(() => [] as string[]));
const readMutedDossierIdsFromSnapshot = vi.hoisted(() => vi.fn(() => [] as string[]));
const readProviderContractsFromSnapshot = vi.hoisted(() =>
  vi.fn(() => [] as PlanIntegrationContract[]),
);
const deriveTier3BuildSpecForVersion = vi.hoisted(() => vi.fn());
const validateTier3Readiness = vi.hoisted(() => vi.fn());
const mapProviderKeysToDossierCapabilities = vi.hoisted(() => vi.fn());
const mapProviderKeysToBackingDossierIds = vi.hoisted(() =>
  vi.fn(() => [] as string[]),
);
const getStoredProjectEnvVarMap = vi.hoisted(() => vi.fn());
const readAllowPlaceholdersInF3 = vi.hoisted(() => vi.fn());
const loadPlaceholderKeySet = vi.hoisted(() => vi.fn());
const detectProjectProviderEvidence = vi.hoisted(() =>
  vi.fn(() => [] as ProjectProviderEvidence[]),
);

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _endpoint: string, handler: () => Promise<Response>) =>
    handler(),
}));

vi.mock("@/lib/tenant", () => ({
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
}));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  getLatestVersion,
  getPreferredVersion,
}));

vi.mock("@/lib/gen/dossiers/snapshot-selection", () => ({
  resolveSelectedDossiersFromSnapshot,
}));

vi.mock("@/lib/gen/dossiers/select", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/dossiers/select")>();
  // Keep the real `isDossierConfigured` (pure) — `pending-integrations.ts`
  // calls it when the snapshot carries exact muted dossier ids (M#li6 test).
  return { ...actual, selectDossiersForRequest };
});

vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles,
}));

vi.mock("@/lib/gen/dossiers/version-presence", () => ({
  resolveDossiersPresentInVersion,
  resolveDossierIdsPresentInVersion,
  // Mirrors the real union owner: snapshot-derived ∪ presence, deduped by id.
  // Lets existing tests keep driving behavior via the two lower-level mocks.
  resolveSelectedDossiersWithVersionPresence: (params: {
    snapshot: unknown;
    versionFiles?: ReadonlyArray<{ path?: unknown }> | null;
    configuredEnvKeys?: ReadonlySet<string>;
  }) => {
    const fromSnapshot: SelectedDossier[] =
      resolveSelectedDossiersFromSnapshot(params.snapshot, params.configuredEnvKeys) ?? [];
    const fromPresence: SelectedDossier[] =
      params.versionFiles && params.versionFiles.length > 0
        ? (resolveDossiersPresentInVersion(params.versionFiles, params.configuredEnvKeys) ?? [])
        : [];
    const byId = new Map<string, SelectedDossier>();
    for (const selected of [...fromSnapshot, ...fromPresence]) {
      if (!byId.has(selected.entry.id)) byId.set(selected.entry.id, selected);
    }
    return Array.from(byId.values());
  },
}));

vi.mock("@/lib/gen/orchestration-snapshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/orchestration-snapshot")>();
  return {
    ...actual,
    extractBriefSummaryFromSnapshot,
    readF3ApprovedFromSnapshot,
    readMutedCapabilitiesFromSnapshot,
    readMutedDossierIdsFromSnapshot,
    readProviderContractsFromSnapshot,
  };
});

vi.mock("@/lib/gen/verify/tier3-readiness", () => ({
  deriveTier3BuildSpecForVersion,
}));

vi.mock("@/lib/integrations/tier3-build-spec", () => ({
  validateTier3Readiness,
  mapProviderKeysToDossierCapabilities,
  mapProviderKeysToBackingDossierIds,
}));

vi.mock("@/lib/projects/project-env-vars", () => ({
  getStoredProjectEnvVarMap,
  readAllowPlaceholdersInF3,
}));

vi.mock("@/lib/gen/preview/env-local", () => ({
  loadPlaceholderKeySet,
}));

vi.mock("@/lib/gen/contract/project-provider-evidence", () => ({
  detectProjectProviderEvidence,
}));

import { GET } from "./route";
import type { DossierOverviewResponse } from "@/lib/builder/dossier-overview";

function request(versionId?: string) {
  const query = versionId ? `?versionId=${encodeURIComponent(versionId)}` : "";
  return new Request(`http://localhost/api/engine/chats/chat_1/dossiers${query}`);
}

const ctx = { params: Promise.resolve({ chatId: "chat_1" }) };

function softDossier(): SelectedDossier {
  return {
    entry: {
      class: "soft",
      id: "gallery-lightbox",
      label: "Bildgalleri med lightbox",
      capability: "gallery-lightbox",
      codeFidelity: "rewritable",
      complexity: "simple",
      defaultForCapability: true,
      summary: "Self-contained click-to-enlarge image gallery using theme tokens.",
      summarySv: "Bildgalleri där besökare kan förstora bilder.",
      envVars: [],
      dependencies: [],
      files: [{ path: "components/gallery-lightbox.tsx", role: "client" }],
      lastVerified: "2026-06-25",
    },
    reason: "capability-match",
    configured: true,
  };
}

function stripeDossier(): SelectedDossier {
  return {
    entry: {
      class: "hard",
      id: "stripe-checkout",
      label: "Stripe Checkout",
      capability: "payments",
      codeFidelity: "verbatim",
      complexity: "medium",
      defaultForCapability: true,
      summary: "Hosted Stripe Checkout for one-time and subscription payments.",
      envVars: [
        {
          key: "STRIPE_SECRET_KEY",
          required: true,
          enforcement: "build",
          purpose: "Server-side Stripe API authentication.",
        },
      ],
      dependencies: ["stripe", "@stripe/stripe-js"],
      files: [{ path: "components/api/checkout-session/route.ts", role: "server" }],
      lastVerified: "2026-04-20",
    },
    reason: "capability-match",
    configured: false,
  };
}

function openaiChatDossier(): SelectedDossier {
  return {
    entry: {
      class: "hard",
      id: "openai-chat",
      label: "AI-chatt — OpenAI",
      capability: "ai-chat",
      codeFidelity: "rewritable",
      complexity: "medium",
      defaultForCapability: true,
      summary: "Streaming chat assistant powered by OpenAI.",
      envVars: [
        {
          key: "OPENAI_API_KEY",
          required: true,
          enforcement: "feature-runtime",
          purpose: "OpenAI provider auth.",
        },
      ],
      dependencies: ["ai", "@ai-sdk/openai", "@ai-sdk/react"],
      files: [{ path: "components/api/chat/route.ts", role: "server" }],
      lastVerified: "2026-04-17",
    },
    reason: "capability-match",
    configured: false,
  };
}

const stripeRequirement = {
  key: "stripe",
  name: "Stripe",
  provider: "stripe",
  requiredRealEnvKeys: ["STRIPE_SECRET_KEY"],
  placeholderOkEnvKeys: [],
  featureRuntimeEnvKeys: [],
  warnOnlyEnvKeys: [],
  buildInstructions: [],
  setupGuide: "",
  hasConfigNoticeComponent: true,
};

describe("GET dossiers overview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
      orchestration_snapshot: { requestedCapabilities: ["payments", "gallery-lightbox"] },
    });
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);
    getPreferredVersion.mockResolvedValue({
      id: "ver_1",
      chat_id: "chat_1",
      lifecycle_stage: "integrations",
    });
    getLatestVersion.mockResolvedValue(null);
    getStoredProjectEnvVarMap.mockResolvedValue({});
    readAllowPlaceholdersInF3.mockResolvedValue(false);
    loadPlaceholderKeySet.mockReturnValue(new Set<string>());
    // Reconciliation sources (F2-mute capability-loss fix) default to "no
    // extra capabilities found" so existing tests exercise the same
    // single-pass path they did before the reconciliation was added.
    extractBriefSummaryFromSnapshot.mockReturnValue(null);
    readMutedCapabilitiesFromSnapshot.mockReturnValue([]);
    readMutedDossierIdsFromSnapshot.mockReturnValue([]);
    readProviderContractsFromSnapshot.mockReturnValue([]);
    detectProjectProviderEvidence.mockReturnValue([]);
    mapProviderKeysToDossierCapabilities.mockReturnValue([]);
    selectDossiersForRequest.mockReturnValue({ selected: [], poolSize: 0, byCapability: {} });
    // Version-presence union defaults to "no version files loaded" so existing
    // tests exercise the snapshot/detection path unchanged.
    getVersionFiles.mockResolvedValue(null);
    resolveDossiersPresentInVersion.mockReturnValue([]);
  });

  it("recommends inherited choices only from the displayed version's snapshot", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: null,
      orchestration_snapshot: {
        lastVersionId: "ver_1",
        scaffoldId: "landing-page",
        variantId: "futuristic-investment-landing",
      },
    });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    resolveDossierIdsPresentInVersion.mockReturnValue([]);
    deriveTier3BuildSpecForVersion.mockResolvedValue(null);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      version: { id: "ver_0", chat_id: "chat_1", lifecycle_stage: "design" },
    });

    const current = await GET(request(), ctx);
    expect(current.status).toBe(200);
    const currentData = await current.json();
    expect(currentData).toMatchObject({
      versionId: "ver_1",
      recommendedDossierIds: expect.arrayContaining(["maplibre-map", "three-fiber-canvas"]),
      dossiers: [],
    });
    expect(currentData.recommendedDossierIds).not.toContain("playable-piano");

    const older = await GET(request("ver_0"), ctx);
    expect(older.status).toBe(200);
    const data = await older.json();
    expect(data.versionId).toBe("ver_0");
    expect(data.recommendedDossierIds).toBeUndefined();
  });

  it("does not expose unexpected internal errors", async () => {
    const res = await GET(request(), {
      params: Promise.reject(new Error("postgres://user:secret@private-db/internal")),
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to build dossier overview" });
  });

  it("returns 404 when the chat is not visible to the caller", async () => {
    getEngineChatByIdForRequest.mockResolvedValue(null);
    const res = await GET(request(), ctx);
    expect(res.status).toBe(404);
  });

  it.each([
    ["chatId", { params: Promise.resolve({ chatId: "x".repeat(201) }) }, request()],
    ["versionId", ctx, request("x".repeat(201))],
  ])("rejects an oversized %s before tenant lookup", async (_field, requestCtx, req) => {
    const res = await GET(req, requestCtx);

    expect(res.status).toBe(400);
    expect(getEngineChatByIdForRequest).not.toHaveBeenCalled();
  });

  it("returns 404 when a requested versionId is not visible to the caller", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);
    const res = await GET(request("ver_missing"), ctx);
    expect(res.status).toBe(404);
    // Must not silently fall back to preferred/latest for a requested-but-missing version.
    expect(resolveSelectedDossiersFromSnapshot).not.toHaveBeenCalled();
  });

  it("keeps game and video through a neutral edit and branch switch and removes them only from the edited branch", async () => {
    const selected = {
      id: "ver_with_game", chat_id: "chat_1", lifecycle_stage: "design", message_id: "msg_with_game",
    };
    const neutral = {
      id: "ver_neutral_copy", chat_id: "chat_1", lifecycle_stage: "design", message_id: "msg_neutral_copy",
    };
    const removed = {
      id: "ver_without_game", chat_id: "chat_1", lifecycle_stage: "design", message_id: "msg_without_game",
    };
    const legacy = {
      id: "ver_legacy", chat_id: "chat_1", lifecycle_stage: "design", message_id: "msg_legacy",
    };
    const f3Fork = {
      id: "ver_f3_fork", chat_id: "chat_1", lifecycle_stage: "integrations",
      message_id: null, parent_version_id: selected.id,
    };
    const selectedIds = ["interactive-game-loop", "native-video-embed"];
    const chosenPart = buildInstructionDossierPart(selected.id, updateInstructionDossierIds([], selectedIds, []));
    const neutralPart = buildInstructionDossierPart(neutral.id, updateInstructionDossierIds(
      readInstructionDossierIds([chosenPart], selected.id), [], [],
    ));
    const afterRemoval = updateInstructionDossierIds(
      readInstructionDossierIds([neutralPart], neutral.id), selectedIds, ["interactive-game", "video-embed"],
    );
    expect(afterRemoval).toEqual([]);

    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
      orchestration_snapshot: {
        requestedCapabilities: ["interactive-game"],
        removedCapabilities: ["interactive-game", "payments"],
      },
      messages: [
        {
          id: "msg_with_game",
          chat_id: "chat_1",
          role: "assistant",
          ui_parts: [chosenPart],
        },
        {
          id: "msg_neutral_copy",
          chat_id: "chat_1",
          role: "assistant",
          ui_parts: [neutralPart],
        },
        {
          id: "msg_without_game",
          chat_id: "chat_1",
          role: "assistant",
          content: "Föreningen spelar in video om brädspel men visar ingen spelare.",
          ui_parts: afterRemoval.length ? [buildInstructionDossierPart(removed.id, afterRemoval)] : [],
        },
        {
          id: "msg_legacy",
          chat_id: "chat_1",
          role: "user",
          ui_parts: [buildInstructionDossierPart(legacy.id, ["interactive-game-loop"])],
        },
      ],
    });
    extractBriefSummaryFromSnapshot.mockReturnValue({
      requestedCapabilities: ["interactive-game", "video-embed", "payments"],
    });
    resolveSelectedDossiersFromSnapshot.mockReturnValue(selectedIds.map((id) => ({
      entry: getDossierById(id)!,
      configured: true,
      reason: "capability-match",
    })));
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });
    getEngineVersionForChatByIdForRequest.mockImplementation(async (_request, _chatId, versionId) => ({
      version: [selected, neutral, removed, legacy, f3Fork].find((version) => version.id === versionId),
    }));

    for (const version of [selected, neutral, f3Fork, removed, selected, legacy]) {
      const result = await GET(request(version.id), ctx);
      expect(result.status).toBe(200);
      const body = await result.json() as DossierOverviewResponse;
      expect(body.versionId).toBe(version.id);
      if (version === removed || version === legacy) {
        expect(body.dossiers).toEqual([]);
      } else {
        expect(body.counts).toMatchObject({ total: 2, builtLive: 0, builtDemo: 0, planned: 0 });
        expect(body.dossiers).toHaveLength(2);
        expect(body.dossiers).toEqual(expect.arrayContaining(selectedIds.map((id) => expect.objectContaining({
          id, status: "instruction-selected", requiresF3: false,
        }))));
      }
    }
    expect(selectDossiersForRequest).not.toHaveBeenCalled();
  });

  it("marks a hard dossier blocked-build when detected but missing real BUILD env values", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([softDossier(), stripeDossier()]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [stripeRequirement] });
    validateTier3Readiness.mockReturnValue({
      ready: false,
      missingByIntegration: [
        { key: "stripe", name: "Stripe", missing: ["STRIPE_SECRET_KEY"] },
      ],
    });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    expect(body.versionFilesAvailable).toBe(true);
    expect(body.projectId).toBe("proj_1");
    expect(body.counts).toMatchObject({ total: 2, hard: 1, soft: 1, blockedBuild: 1 });

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.requiresF3).toBe(true);
    expect(stripe?.status).toBe("blocked-build");
    expect(stripe?.missingKeys).toEqual(["STRIPE_SECRET_KEY"]);
    // No stored value and no placeholder coverage → the UI must ask for it.
    expect(stripe?.envVars[0]).toMatchObject({
      key: "STRIPE_SECRET_KEY",
      hasRealValue: false,
      placeholderCovered: false,
    });

    const gallery = body.dossiers.find((d) => d.id === "gallery-lightbox");
    expect(gallery?.requiresF3).toBe(false);
    expect(gallery?.status).toBe("self-contained");
    // §13: the optional Swedish catalog description is threaded through the
    // overview payload so the panel can render `summarySv ?? summary`.
    expect(gallery?.summarySv).toBe("Bildgalleri där besökare kan förstora bilder.");
  });

  it("flags stored real values and placeholder coverage per env key (built-live)", async () => {
    getStoredProjectEnvVarMap.mockResolvedValue({ STRIPE_SECRET_KEY: "sk_live_real" });
    loadPlaceholderKeySet.mockReturnValue(new Set<string>(["STRIPE_SECRET_KEY"]));
    resolveSelectedDossiersFromSnapshot.mockReturnValue([stripeDossier()]);
    // M#li1: built-live additionally requires server-side file evidence — the
    // manifest's server file (mapped output path) is in the version.
    getVersionFiles.mockResolvedValue([
      { path: "app/api/checkout-session/route.ts", content: "// checkout route" },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [stripeRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.status).toBe("built-live");
    expect(stripe?.envVars[0]).toMatchObject({
      key: "STRIPE_SECRET_KEY",
      hasRealValue: true,
      placeholderCovered: true,
    });
  });

  // Gate-consistency (Bugbot on this diff): an UNDETECTED hard dossier is
  // "planned" even when a manifest build key lacks a value — the finalize
  // gate only validates detected integrations (+ pending approved
  // providers), so the panel must not claim the build is blocked. The
  // missing key still prompts via per-key badges + inline inputs.
  it("keeps an undetected hard dossier with a missing build key as planned (matches the finalize gate)", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([stripeDossier()]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.status).toBe("planned");
    expect(stripe?.missingKeys).toEqual([]);
    // The unfilled build key is still visible as a per-key requirement.
    expect(stripe?.envVars[0]).toMatchObject({
      key: "STRIPE_SECRET_KEY",
      hasRealValue: false,
    });
    // readiness must not run when nothing was detected.
    expect(validateTier3Readiness).not.toHaveBeenCalled();
    expect(body.counts.planned).toBe(1);
  });

  // H13 (helhetsgranskningen 2026-12-06): the catalog acceptance status
  // reaches Byggblock so an unverified wired block can show "Obekräftad
  // koppling". Display only: the same dossier keeps the same lifecycle status.
  it("H13: threads the catalog verificationStatus into each entry without changing its status", async () => {
    const unverifiedStripe = stripeDossier();
    unverifiedStripe.entry.verificationStatus = "unverified";
    const acceptedOpenai = openaiChatDossier();
    acceptedOpenai.entry.verificationStatus = "accepted";
    resolveSelectedDossiersFromSnapshot.mockReturnValue([
      softDossier(),
      unverifiedStripe,
      acceptedOpenai,
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.verificationStatus).toBe("unverified");
    expect(stripe?.status).toBe("planned");
    expect(body.dossiers.find((d) => d.id === "openai-chat")?.verificationStatus).toBe("accepted");
    // H14: a manifest without the field is never accepted
    // (dossier-system.md § verificationStatus). The payload says so for a
    // standalone block too; the panel badge is for wired blocks only.
    const gallery = body.dossiers.find((d) => d.id === "gallery-lightbox");
    expect(gallery?.verificationStatus).toBe("unverified");
    expect(gallery?.status).toBe("self-contained");
  });

  // An undetected hard dossier whose only missing keys are feature-runtime
  // stays "planned" — nothing blocks the build and nothing is live-actionable
  // until the code exists.
  it("marks an undetected hard dossier with only feature-runtime keys as planned", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([openaiChatDossier()]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("planned");
    expect(openaiChat?.missingKeys).toEqual([]);
    expect(openaiChat?.missingLiveKeys).toEqual(["OPENAI_API_KEY"]);
    expect(body.counts.planned).toBe(1);
  });

  // Regression (coach finding #5): OpenAI's key is feature-runtime, so the
  // readiness gate reports nothing missing — the OLD model called that
  // "built-ready" ("Byggd") while only the canned demo ran. The status must
  // be built-demo until the key is stored, and built-live after.
  it("splits a built feature-runtime dossier into built-demo (no key) and built-live (stored key)", async () => {
    const openaiRequirement = {
      key: "openai",
      name: "OpenAI",
      provider: "openai",
      requiredRealEnvKeys: [],
      placeholderOkEnvKeys: [],
      featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
      warnOnlyEnvKeys: [],
      buildInstructions: [],
      setupGuide: "",
      hasConfigNoticeComponent: true,
    };
    resolveSelectedDossiersFromSnapshot.mockReturnValue([openaiChatDossier()]);
    // M#li1: the manifest's server file is in the version, so the only thing
    // separating demo from live in this test is the stored key.
    getVersionFiles.mockResolvedValue([
      { path: "app/api/chat/route.ts", content: "// chat route" },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [openaiRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    // Without a stored real value → demo fallback runs.
    let res = await GET(request(), ctx);
    let body = (await res.json()) as DossierOverviewResponse;
    let openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("built-demo");
    expect(openaiChat?.missingKeys).toEqual([]);
    expect(openaiChat?.missingLiveKeys).toEqual(["OPENAI_API_KEY"]);
    expect(body.counts.builtDemo).toBe(1);
    expect(body.counts.builtLive).toBe(0);

    // Storing the key flips it to live — no new generation involved.
    getStoredProjectEnvVarMap.mockResolvedValue({ OPENAI_API_KEY: "sk-real-key" });
    res = await GET(request(), ctx);
    body = (await res.json()) as DossierOverviewResponse;
    openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("built-live");
    expect(openaiChat?.missingLiveKeys).toEqual([]);
    expect(body.counts.builtLive).toBe(1);
  });

  // M#li1 (prod 2026-08-01, chat 7a4d609f): the panel said "Byggd — live"
  // for an AI block whose "chatbot" was a client-side mock widget with
  // hardcoded answers — the published site 404'd on POST /api/chat. Filled
  // env keys alone must never yield built-live: the block needs server-side
  // file evidence (manifest server file, or an API route referencing its
  // env keys).
  it("caps a key-filled block at built-demo when the version has no server file evidence (M#li1)", async () => {
    const openaiRequirement = {
      key: "openai",
      name: "OpenAI",
      provider: "openai",
      requiredRealEnvKeys: [],
      placeholderOkEnvKeys: [],
      featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
      warnOnlyEnvKeys: [],
      buildInstructions: [],
      setupGuide: "",
      hasConfigNoticeComponent: true,
    };
    getStoredProjectEnvVarMap.mockResolvedValue({ OPENAI_API_KEY: "sk-real-key" });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([openaiChatDossier()]);
    // The version only contains the client-side mock widget: no manifest
    // server file (app/api/chat/route.ts) and no API route at all.
    getVersionFiles.mockResolvedValue([
      { path: "components/ai-chat-widget.tsx", content: "// hardcoded canned answers" },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [openaiRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("built-demo");
    expect(body.counts.builtLive).toBe(0);
    expect(body.counts.builtDemo).toBe(1);
  });

  // M#li6 (prod 2026-08-01): a planned pending dossier whose function is
  // already covered by a MODEL-BUILT block must be hidden (view-level). The
  // original AI-sibling pair (ai-tool-calling built + openai-chat planned,
  // shared OPENAI_API_KEY) is gone after etapp 4 — no live dossiers share an
  // env key across capabilities, and same-capability pairs collapse in
  // preferPending. Lock the view filter with a hand-rolled built block that
  // shares OPENAI_API_KEY with muted openai-chat (env-overlap join).
  it("hides a planned pending dossier already covered by a model-built block (M#li6)", async () => {
    const openaiRequirement = {
      key: "openai",
      name: "OpenAI",
      provider: "openai",
      requiredRealEnvKeys: [],
      placeholderOkEnvKeys: [],
      featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
      warnOnlyEnvKeys: [],
      buildInstructions: [],
      setupGuide: "",
      hasConfigNoticeComponent: true,
    };
    const handRolledAssistant: SelectedDossier = {
      entry: {
        class: "hard",
        id: "hand-rolled-assistant",
        label: "Hand-rolled AI assistant",
        capability: "custom-assistant",
        codeFidelity: "rewritable",
        complexity: "medium",
        defaultForCapability: true,
        summary: "Model-built chat surface sharing OpenAI env.",
        envVars: [
          {
            key: "OPENAI_API_KEY",
            required: true,
            enforcement: "feature-runtime",
            purpose: "OpenAI provider auth.",
          },
        ],
        dependencies: ["ai"],
        files: [{ path: "components/api/assistant/route.ts", role: "server" }],
        lastVerified: "2026-04-17",
      },
      reason: "capability-match",
      configured: false,
    };
    resolveSelectedDossiersFromSnapshot.mockReturnValue([handRolledAssistant]);
    // F2 deferred openai-chat (OPENAI_API_KEY — same vendor surface).
    readMutedDossierIdsFromSnapshot.mockReturnValue(["openai-chat"]);
    getVersionFiles.mockResolvedValue([
      { path: "components/ai-chat-widget.tsx", content: "// client mock widget" },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [openaiRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    expect(body.dossiers.map((d) => d.id)).toEqual(["hand-rolled-assistant"]);
    expect(body.counts.total).toBe(1);
    expect(body.counts.planned).toBe(0);
  });

  // M#li1, model-built fallback: an implementation the model wrote itself
  // (not the dossier's verbatim paths) still counts as live when an API
  // route in the version references one of the dossier's env keys.
  it("accepts a model-built API route referencing the dossier's env key as server evidence", async () => {
    const openaiRequirement = {
      key: "openai",
      name: "OpenAI",
      provider: "openai",
      requiredRealEnvKeys: [],
      placeholderOkEnvKeys: [],
      featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
      warnOnlyEnvKeys: [],
      buildInstructions: [],
      setupGuide: "",
      hasConfigNoticeComponent: true,
    };
    getStoredProjectEnvVarMap.mockResolvedValue({ OPENAI_API_KEY: "sk-real-key" });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([openaiChatDossier()]);
    // Model-built route at a non-manifest path (not openai-chat's
    // app/api/chat/route.ts), reading the dossier's key.
    getVersionFiles.mockResolvedValue([
      {
        path: "app/api/ai-assistant/route.ts",
        content: "const key = process.env.OPENAI_API_KEY;\n",
      },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [openaiRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("built-live");
    expect(body.counts.builtLive).toBe(1);
  });

  // Bugbot on the M#li1 fix: `NEXT_PUBLIC_OPENAI_API_KEY` contains
  // `OPENAI_API_KEY` as a substring — a client-exposed key in an API route
  // is exactly NOT server evidence, so substring matches must not count.
  it("rejects a NEXT_PUBLIC_-prefixed superstring of the env key as server evidence", async () => {
    const openaiRequirement = {
      key: "openai",
      name: "OpenAI",
      provider: "openai",
      requiredRealEnvKeys: [],
      placeholderOkEnvKeys: [],
      featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
      warnOnlyEnvKeys: [],
      buildInstructions: [],
      setupGuide: "",
      hasConfigNoticeComponent: true,
    };
    getStoredProjectEnvVarMap.mockResolvedValue({ OPENAI_API_KEY: "sk-real-key" });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([openaiChatDossier()]);
    getVersionFiles.mockResolvedValue([
      {
        path: "app/api/ai-assistant/route.ts",
        content: "const key = process.env.NEXT_PUBLIC_OPENAI_API_KEY;\n",
      },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [openaiRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("built-demo");
    expect(body.counts.builtLive).toBe(0);
  });

  // Bugbot on the M#li1 fix: a route whose only mention of the key is a
  // comment (and that never reads process.env) is a mock, not wiring.
  it("rejects a comment-only key mention without any process.env read as server evidence", async () => {
    const openaiRequirement = {
      key: "openai",
      name: "OpenAI",
      provider: "openai",
      requiredRealEnvKeys: [],
      placeholderOkEnvKeys: [],
      featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
      warnOnlyEnvKeys: [],
      buildInstructions: [],
      setupGuide: "",
      hasConfigNoticeComponent: true,
    };
    getStoredProjectEnvVarMap.mockResolvedValue({ OPENAI_API_KEY: "sk-real-key" });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([openaiChatDossier()]);
    getVersionFiles.mockResolvedValue([
      {
        path: "app/api/ai-assistant/route.ts",
        content:
          "// TODO: wire OPENAI_API_KEY later\nexport async function POST() { return Response.json({ reply: 'canned' }); }\n",
      },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [openaiRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("built-demo");
    expect(body.counts.builtLive).toBe(0);
  });

  // Bugbot on the M#li1 fix: warn-only and NEXT_PUBLIC_* keys are
  // client-exposed/cosmetic — a route reading only those proves no server
  // wiring, so they must not count as fallback evidence.
  it("rejects an API route reading only a warn-only NEXT_PUBLIC_ key as server evidence", async () => {
    const openaiRequirement = {
      key: "openai",
      name: "OpenAI",
      provider: "openai",
      requiredRealEnvKeys: [],
      placeholderOkEnvKeys: [],
      featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
      warnOnlyEnvKeys: [],
      buildInstructions: [],
      setupGuide: "",
      hasConfigNoticeComponent: true,
    };
    const dossier = openaiChatDossier();
    dossier.entry.envVars = [
      ...(dossier.entry.envVars ?? []),
      {
        key: "NEXT_PUBLIC_APP_URL",
        required: false,
        enforcement: "warn-only",
        purpose: "Public site URL for links.",
      },
    ];
    getStoredProjectEnvVarMap.mockResolvedValue({ OPENAI_API_KEY: "sk-real-key" });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([dossier]);
    getVersionFiles.mockResolvedValue([
      {
        path: "app/api/ai-assistant/route.ts",
        content: "const url = process.env.NEXT_PUBLIC_APP_URL;\n",
      },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [openaiRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat?.status).toBe("built-demo");
    expect(body.counts.builtLive).toBe(0);
  });

  // Bugbot on the M#li1 fix: EVERY manifest server file must be present
  // (version-presence's all-files rule) — a partially injected integration
  // whose surviving route is a keyless mock must not report built-live.
  it("caps a partially injected dossier (one of two server files) at built-demo", async () => {
    const twoServerFileStripe = stripeDossier();
    twoServerFileStripe.entry.files = [
      { path: "components/api/checkout-session/route.ts", role: "server" },
      { path: "components/api/stripe-webhook/route.ts", role: "server" },
    ];
    getStoredProjectEnvVarMap.mockResolvedValue({ STRIPE_SECRET_KEY: "sk_live_real" });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([twoServerFileStripe]);
    // Only the first server file survived injection, and its content is a
    // mock that never reads the secret key — no fallback evidence either.
    getVersionFiles.mockResolvedValue([
      {
        path: "app/api/checkout-session/route.ts",
        content: "export async function POST() { return Response.json({ ok: true }); }\n",
      },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [stripeRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.status).toBe("built-demo");
    expect(body.counts.builtLive).toBe(0);
  });

  // Bugbot on the M#li1 fix: the model-built fallback must not resurrect a
  // partially injected dossier — a surviving checkout route that reads the
  // secret does not replace the missing webhook route.
  it("keeps a partially injected dossier at built-demo even when the surviving route reads the secret", async () => {
    const twoServerFileStripe = stripeDossier();
    twoServerFileStripe.entry.files = [
      { path: "components/api/checkout-session/route.ts", role: "server" },
      { path: "components/api/stripe-webhook/route.ts", role: "server" },
    ];
    getStoredProjectEnvVarMap.mockResolvedValue({ STRIPE_SECRET_KEY: "sk_live_real" });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([twoServerFileStripe]);
    getVersionFiles.mockResolvedValue([
      {
        path: "app/api/checkout-session/route.ts",
        content: "const stripeKey = process.env.STRIPE_SECRET_KEY;\n",
      },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [stripeRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.status).toBe("built-demo");
    expect(body.counts.builtLive).toBe(0);
  });

  // Codex P2 on #525: with the F3 placeholder opt-in (`allowPlaceholdersInF3`)
  // the readiness gate clears `missingKeys` for placeholder-covered BUILD
  // keys — the build may proceed — but the dossier is NOT live: live always
  // requires real stored values.
  it("keeps a placeholder-satisfied build key at built-demo, never built-live", async () => {
    getPreferredVersion.mockResolvedValue({
      id: "ver_1",
      chat_id: "chat_1",
      lifecycle_stage: "integrations",
    });
    readAllowPlaceholdersInF3.mockResolvedValue(true);
    loadPlaceholderKeySet.mockReturnValue(new Set<string>(["STRIPE_SECRET_KEY"]));
    // No real stored value for the build key.
    getStoredProjectEnvVarMap.mockResolvedValue({});
    resolveSelectedDossiersFromSnapshot.mockReturnValue([stripeDossier()]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [stripeRequirement] });
    // Placeholder opt-in: the gate reports nothing missing.
    validateTier3Readiness.mockReturnValue({
      ready: true,
      missingByIntegration: [],
      placeholderUsedByIntegration: [
        { key: "stripe", name: "Stripe", placeholdered: ["STRIPE_SECRET_KEY"] },
      ],
    });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    // Not blocked (the build may run) — but demo, not live.
    expect(stripe?.status).toBe("built-demo");
    expect(body.counts.builtLive).toBe(0);
  });

  // Secrets are write-only: the overview may only expose boolean flags
  // (hasRealValue etc.), never the stored values themselves.
  it("never leaks stored env values to the client", async () => {
    const secret = "sk-super-secret-value-12345";
    getStoredProjectEnvVarMap.mockResolvedValue({
      OPENAI_API_KEY: secret,
      STRIPE_SECRET_KEY: secret,
    });
    resolveSelectedDossiersFromSnapshot.mockReturnValue([
      stripeDossier(),
      openaiChatDossier(),
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [stripeRequirement] });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain(secret);
    const body = JSON.parse(raw) as DossierOverviewResponse;
    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.envVars[0]).toMatchObject({ hasRealValue: true });
  });

  it("flags versionFilesAvailable=false when the build spec cannot be derived", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([stripeDossier()]);
    deriveTier3BuildSpecForVersion.mockResolvedValue(null);

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    expect(body.versionFilesAvailable).toBe(false);
    // Build status unknown → planned (never a claimed block the gate might
    // not enforce).
    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe?.status).toBe("planned");
  });

  it("uses actual method evidence before showing an incompatible dossier", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([stripeDossier()]);
    readProviderContractsFromSnapshot.mockReturnValue([
      {
        kind: "payment",
        providerKey: "stripe",
        dossierCapability: "payments",
        selectionSource: "explicit",
        provider: "Stripe",
        name: "Stripe",
        reason: "Explicit provider",
        status: "chosen",
      },
    ]);
    getVersionFiles.mockResolvedValue([
      {
        path: "package.json",
        content: JSON.stringify({ dependencies: { "@stripe/stripe-js": "^5" } }),
      },
      {
        path: "components/payment.tsx",
        content: 'import { loadStripe } from "@stripe/stripe-js"; export { loadStripe };',
      },
    ]);
    detectProjectProviderEvidence.mockReturnValue([
      { providerKey: "stripe-elements", kind: "payment", packageRoot: "@stripe/stripe-js" },
    ]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    // One call comes from pending-resolution; the overview's direct
    // compatibility pass must use the same real evidence instead of omitting it.
    expect(detectProjectProviderEvidence).toHaveBeenCalledTimes(2);
    expect(body.dossiers.map((dossier) => dossier.id)).not.toContain("stripe-checkout");
  });

  it("does not re-resolve (single build-spec derivation) when nothing needs reconciling — empty case", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });
    extractBriefSummaryFromSnapshot.mockReturnValue(null);

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    expect(body.dossiers).toEqual([]);
    expect(body.counts.total).toBe(0);
    // Fast path preserved: no second file read / re-resolution when there is
    // nothing to reconcile.
    expect(deriveTier3BuildSpecForVersion).toHaveBeenCalledTimes(1);
    expect(selectDossiersForRequest).not.toHaveBeenCalled();
  });

  // Root-cause regression (F2-mute capability loss): a dossier's files were
  // genuinely injected in a prior F3 round, but a later F2 follow-up dropped
  // its capability from the snapshot's resolved floor
  // (`resolveSelectedDossiersFromSnapshot` → []). Detection from the
  // version's real files must still resurface it instead of the panel
  // reporting zero dossiers.
  it("resurfaces a dossier detected in the version's files when the snapshot capability floor lost it", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [stripeRequirement] });
    mapProviderKeysToDossierCapabilities.mockReturnValue(["payments"]);
    selectDossiersForRequest.mockReturnValue({
      selected: [stripeDossier()],
      poolSize: 10,
      byCapability: { payments: ["stripe-checkout"] },
    });
    validateTier3Readiness.mockReturnValue({
      ready: false,
      missingByIntegration: [
        { key: "stripe", name: "Stripe", missing: ["STRIPE_SECRET_KEY"] },
      ],
    });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    // Re-resolved via the union of capabilities detected in the version's files.
    expect(selectDossiersForRequest).toHaveBeenCalledWith({
      requestedCapabilities: ["payments"],
      // fix-isconfigured: the route now threads the project's stored env key
      // set so `configured` reflects the project, not platform process.env.
      configuredEnvKeys: new Set(),
    });
    // Re-derives the build spec against the reconciled dossier set so env
    // enforcement tagging is correct for the resurfaced dossier.
    expect(deriveTier3BuildSpecForVersion).toHaveBeenCalledTimes(2);

    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe).toBeDefined();
    expect(stripe?.status).toBe("blocked-build");
    expect(body.counts.total).toBe(1);
  });

  // Root-cause regression, planned side: a capability the user's brief asked
  // for is still F2-muted (never built), so `resolveSelectedDossiersFromSnapshot`
  // (which reads the mute-filtered floor) returns nothing for it — but the
  // raw brief intent (`briefSummary.requestedCapabilities`) still has it. The
  // panel must surface it as planned, not omit it.
  it("surfaces a brief-planned, F2-muted capability instead of omitting it", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });
    extractBriefSummaryFromSnapshot.mockReturnValue({ requestedCapabilities: ["payments"] });
    selectDossiersForRequest.mockReturnValue({
      selected: [stripeDossier()],
      poolSize: 10,
      byCapability: { payments: ["stripe-checkout"] },
    });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    expect(selectDossiersForRequest).toHaveBeenCalledWith({
      requestedCapabilities: ["payments"],
      // fix-isconfigured: the route now threads the project's stored env key
      // set so `configured` reflects the project, not platform process.env.
      configuredEnvKeys: new Set(),
    });
    const stripe = body.dossiers.find((d) => d.id === "stripe-checkout");
    expect(stripe).toBeDefined();
    expect(stripe?.status).toBe("planned");
    expect(body.counts.planned).toBe(1);
    expect(body.counts.total).toBe(1);
    // A brief-only "planned" capability isn't in the files at all, so the
    // build spec must not be re-derived (would just reproduce the same
    // empty `requirements` for an extra file read).
    expect(deriveTier3BuildSpecForVersion).toHaveBeenCalledTimes(1);
  });

  // Spår 01 steg 3: a follow-up ("koppla på Mailchimp") that the design stage
  // deferred is not in the brief either — without the persisted deferral list
  // the panel showed nothing at all for an integration the user just asked for.
  it("surfaces a deferred follow-up capability as planned", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });
    extractBriefSummaryFromSnapshot.mockReturnValue(null);
    readMutedCapabilitiesFromSnapshot.mockReturnValue(["payments"]);
    selectDossiersForRequest.mockReturnValue({
      selected: [stripeDossier()],
      poolSize: 10,
      byCapability: { payments: ["stripe-checkout"] },
    });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    expect(selectDossiersForRequest).toHaveBeenCalledWith({
      requestedCapabilities: ["payments"],
      disableBriefFallback: true,
      configuredEnvKeys: new Set(),
    });
    expect(body.dossiers.find((d) => d.id === "stripe-checkout")?.status).toBe("planned");
    expect(body.counts.planned).toBe(1);
  });

  // Canonical version-presence: the snapshot floor is empty (F2-muted) and
  // the provider-key→capability mapping alone is not enough. The dossier
  // whose files are ACTUALLY in the version (`app/api/chat/route.ts`) must
  // still surface via the version-presence union so the panel isn't `total: 0`.
  it("surfaces a dossier from its files in the version when the snapshot floor and provider mapping both miss it", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    // Provider mapping alone is not version ground truth.
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });
    mapProviderKeysToDossierCapabilities.mockReturnValue([]);
    // The version's files load, and the presence resolver detects the built
    // openai-chat chat route.
    getVersionFiles.mockResolvedValue([
      { path: "app/api/chat/route.ts", content: "// chat route" },
      { path: "components/chat-panel.tsx", content: "// ui" },
    ]);
    resolveDossiersPresentInVersion.mockReturnValue([openaiChatDossier()]);

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    const openaiChat = body.dossiers.find((d) => d.id === "openai-chat");
    expect(openaiChat).toBeDefined();
    expect(openaiChat?.capability).toBe("ai-chat");
    expect(body.counts.total).toBeGreaterThanOrEqual(1);
    // Perf (review round 2): the presence dossier is in the INITIAL union, so
    // the provisional derivation already covered it — no second derive needed.
    expect(deriveTier3BuildSpecForVersion).toHaveBeenCalledTimes(1);
  });

  // Perf/robustness (review round 2): a failing spec RE-derivation degrades to
  // the provisional spec instead of 500:ing the panel.
  it("degrades to the provisional spec when the re-derivation throws", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    // Provisional pass detects stripe via provider keys → reconciliation grows
    // the set → re-derive runs and FAILS.
    deriveTier3BuildSpecForVersion
      .mockResolvedValueOnce({ requirements: [stripeRequirement] })
      .mockRejectedValueOnce(new Error("transient files read error"));
    mapProviderKeysToDossierCapabilities.mockReturnValue(["payments"]);
    selectDossiersForRequest.mockReturnValue({
      selected: [stripeDossier()],
      poolSize: 10,
      byCapability: { payments: ["stripe-checkout"] },
    });
    validateTier3Readiness.mockReturnValue({ ready: true, missingByIntegration: [] });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    // Provisional spec still powers the response (stripe requirement present).
    expect(body.versionFilesAvailable).toBe(true);
    expect(body.counts.total).toBe(1);
  });

  // Codex P2 (PR #439): `extractBriefSummaryFromSnapshot` casts (does not
  // filter) the persisted array, so a legacy/malformed snapshot can carry
  // non-string entries in `requestedCapabilities`. The route must ignore the
  // junk (same tolerant pattern as `resolveSelectedDossiersFromSnapshot`)
  // instead of throwing `toLowerCase is not a function` and 500:ing.
  it("tolerates non-string entries in briefSummary.requestedCapabilities (legacy/malformed snapshot)", async () => {
    resolveSelectedDossiersFromSnapshot.mockReturnValue([]);
    deriveTier3BuildSpecForVersion.mockResolvedValue({ requirements: [] });
    extractBriefSummaryFromSnapshot.mockReturnValue({
      requestedCapabilities: [null, 42, undefined, "payments", { nested: true }],
    });
    selectDossiersForRequest.mockReturnValue({
      selected: [stripeDossier()],
      poolSize: 10,
      byCapability: { payments: ["stripe-checkout"] },
    });

    const res = await GET(request(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as DossierOverviewResponse;

    // Only the valid string capability survives the filter.
    expect(selectDossiersForRequest).toHaveBeenCalledWith({
      requestedCapabilities: ["payments"],
      // fix-isconfigured: the route now threads the project's stored env key
      // set so `configured` reflects the project, not platform process.env.
      configuredEnvKeys: new Set(),
    });
    expect(body.counts.total).toBe(1);
  });
});
