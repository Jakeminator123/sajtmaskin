import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// M#qe1 + M#qe2 (bug-swarm batch): runQuickEdit must (a) hold the per-version
// lease on the BASE version around the minor-version persist so it cannot race
// a concurrent verify/repair job, (b) decline retryable (`base_busy`) when
// another job owns the lease, (c) degrade to the unlocked path on lease-infra
// errors, and (d) never swallow a failed previewUrl persist silently.

const acquireVersionLease = vi.hoisted(() => vi.fn());
const releaseVersionLease = vi.hoisted(() => vi.fn());
const addAssistantMessageAndCreateDraftVersion = vi.hoisted(() => vi.fn());
const updateVersionPreviewUrl = vi.hoisted(() => vi.fn());
const tryPatchPreviewSession = vi.hoisted(() => vi.fn());
const startPreviewSession = vi.hoisted(() => vi.fn());
const warnLog = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/chat-repository-pg", () => ({
  acquireVersionLease,
  releaseVersionLease,
  addAssistantMessageAndCreateDraftVersion,
  updateVersionPreviewUrl,
}));

vi.mock("@/lib/gen/preview/preview-session", () => ({
  tryPatchPreviewSession,
  startPreviewSession,
}));

vi.mock("@/lib/utils/debug", () => ({
  warnLog,
  debugLog: vi.fn(),
}));

import { runQuickEdit } from "./service";
import { QuickEditBaseChangedError } from "./types";
import type { Version } from "@/lib/db/chat-repository-pg";
import {
  acquireChatGenerationLock,
  releaseChatGenerationLock,
  resetChatGenerationLocksForTests,
} from "@/lib/gen/stream/generation-lock";

const baseVersion = {
  id: "ver_base",
  edit_kind: "generation",
  parent_version_id: null,
  lifecycle_stage: "design",
} as unknown as Version;

const baseFiles = [{ path: "app/page.tsx", content: "export default function P(){return <div>old</div>}", language: "tsx" as const }];

const ops = [
  {
    kind: "replace_text" as const,
    path: "app/page.tsx",
    find: "old",
    replace: "new",
  },
];

it("returns a stale revision conflict and never touches preview when the repository declines the snapshot under lock", async () => {
  acquireVersionLease.mockResolvedValueOnce({ runId: "owned" });
  releaseVersionLease.mockResolvedValueOnce(true);
  addAssistantMessageAndCreateDraftVersion.mockRejectedValueOnce(new QuickEditBaseChangedError("stale_base_revision"));
  await expect(runQuickEdit(runParams())).resolves.toMatchObject({ ok: false, reason: "stale_base_revision" });
  expect(releaseVersionLease).toHaveBeenCalledWith("ver_base", "owned");
  expect(tryPatchPreviewSession).not.toHaveBeenCalled();
  expect(startPreviewSession).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

function runParams() {
  return {
    chatId: "chat_1",
    baseVersion,
    baseFiles,
    baseFilesRevision: "1".repeat(32),
    ops,
    appProjectId: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  acquireVersionLease.mockResolvedValue({ runId: "run_1" });
  releaseVersionLease.mockResolvedValue(undefined);
  addAssistantMessageAndCreateDraftVersion.mockResolvedValue({
    version: { id: "ver_new", files_revision: "revision_new" },
    message: { id: "msg_new" },
  });
  updateVersionPreviewUrl.mockResolvedValue(true);
  tryPatchPreviewSession.mockResolvedValue({
    ok: true,
    previewUrl: "https://preview.example/chat_1",
    previewSessionId: "ps_1",
    lifecycleToken: "life_1",
    patchMode: "patched",
  });
});

describe("runQuickEdit — base-version lease (M#qe1)", () => {
  it("acquires the lease on the base version before persisting and releases it after", async () => {
    const result = await runQuickEdit(runParams());
    expect(result).toMatchObject({ ok: true, versionId: "ver_new", filesRevision: "revision_new" });
    expect(acquireVersionLease).toHaveBeenCalledWith("ver_base", "quick_edit");
    expect(releaseVersionLease).toHaveBeenCalledWith("ver_base", "run_1");
    expect(acquireVersionLease.mock.invocationCallOrder[0]).toBeLessThan(
      addAssistantMessageAndCreateDraftVersion.mock.invocationCallOrder[0],
    );
  });

  it("declines with retryable base_busy when another job owns the lease", async () => {
    acquireVersionLease.mockResolvedValue(null);
    const result = await runQuickEdit(runParams());
    expect(result).toMatchObject({ ok: false, reason: "base_busy" });
    expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    expect(releaseVersionLease).not.toHaveBeenCalled();
  });

  it("aborts fail-closed when lease infra errors (missing table / DB) — never persists unlocked", async () => {
    acquireVersionLease.mockRejectedValue(new Error("relation does not exist"));
    const result = await runQuickEdit(runParams());
    expect(result).toMatchObject({ ok: false, reason: "lease_unavailable" });
    expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    expect(releaseVersionLease).not.toHaveBeenCalled();
    expect(warnLog).toHaveBeenCalledWith(
      "engine",
      expect.stringContaining("fail-closed"),
      expect.objectContaining({ baseVersionId: "ver_base" }),
    );
  });

  it("releases the lease even when the persist throws", async () => {
    addAssistantMessageAndCreateDraftVersion.mockRejectedValue(new Error("db down"));
    await expect(runQuickEdit(runParams())).rejects.toThrow("db down");
    expect(releaseVersionLease).toHaveBeenCalledWith("ver_base", "run_1");
  });
});

// Samma spärr som alla skrivare som inte är ett bygge (`withChatWriteLock`):
// ett bygge sparar sin version från sin gamla bas och skulle tappa ändringen.
describe("runQuickEdit — chattlåset runt sparningen", () => {
  afterEach(() => resetChatGenerationLocksForTests());

  it("sparar inget och rör inte förhandsvisningen medan ett bygge håller chattlåset, och lämnar tillbaka basens lease", async () => {
    const build = await acquireChatGenerationLock("chat_1");
    if (build.status !== "acquired") throw new Error("test setup: lock not acquired");
    const result = await runQuickEdit(runParams());
    expect(result).toMatchObject({ ok: false, reason: "generation_in_progress" });
    expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    expect(tryPatchPreviewSession).not.toHaveBeenCalled();
    expect(startPreviewSession).not.toHaveBeenCalled();
    expect(releaseVersionLease).toHaveBeenCalledWith("ver_base", "run_1");
    // Refusing leaves the build's lock alone.
    expect(await acquireChatGenerationLock("chat_1")).toEqual({ status: "held" });
    await releaseChatGenerationLock(build.lock);
  });

  it("håller låset under sparningen men inte under förhandsvisningen", async () => {
    const buildDuring: string[] = [];
    addAssistantMessageAndCreateDraftVersion.mockImplementationOnce(async () => {
      buildDuring.push(`save:${(await acquireChatGenerationLock("chat_1")).status}`);
      return { version: { id: "ver_new", files_revision: "revision_new" }, message: { id: "msg_new" } };
    });
    tryPatchPreviewSession.mockImplementationOnce(async () => {
      const build = await acquireChatGenerationLock("chat_1");
      buildDuring.push(`preview:${build.status}`);
      if (build.status === "acquired") await releaseChatGenerationLock(build.lock);
      return { ok: true, previewUrl: "https://preview.example/chat_1", previewSessionId: "ps_1", lifecycleToken: "life_1", patchMode: "patched" };
    });
    expect(await runQuickEdit(runParams())).toMatchObject({ ok: true, versionId: "ver_new" });
    expect(buildDuring).toEqual(["save:held", "preview:acquired"]);
  });
});

// Spår 05, steg 3: inspektorns textändring får aldrig skriva om basversionen.
// Den ska landa som en immutabel minorversion med majorn som förälder.
describe("runQuickEdit — textändring blir en ny minorversion", () => {
  it("persisterar en quick_edit-minor med basen som förälder och lämnar basen orörd", async () => {
    const result = await runQuickEdit(runParams());

    expect(result).toMatchObject({
      ok: true,
      versionId: "ver_new",
      previewSessionId: "ps_1",
      lifecycleToken: "life_1",
    });
    const [, , filesJson, options] =
      addAssistantMessageAndCreateDraftVersion.mock.calls[0] ?? [];
    expect(options).toMatchObject({
      editKind: "quick_edit",
      parentVersionId: "ver_base",
      sourceVersionId: "ver_base",
      sourceFilesRevision: "1".repeat(32),
      lifecycleStage: "design",
    });
    // Den nya versionen bär den ändrade filen ...
    expect(JSON.parse(filesJson as string)).toEqual([
      expect.objectContaining({
        path: "app/page.tsx",
        content: "export default function P(){return <div>new</div>}",
      }),
    ]);
    // ... och basversionens rad rörs inte: enbart minorn får previewUrl skriven.
    expect(baseFiles[0].content).toBe("export default function P(){return <div>old</div>}");
    expect(updateVersionPreviewUrl).toHaveBeenCalledWith("ver_new", expect.any(String));
    expect(updateVersionPreviewUrl).not.toHaveBeenCalledWith("ver_base", expect.anything());
  });

  // G6, F5 på #2254: bara kundens egen ändring (snabbändringsrutten) ger
  // versionen kundens spårrad; effektbrytaren är vår ändring och ger ingen.
  it.each([
    ["kundens ändring", { customerFiles: true }, true],
    ["effektbrytaren", {}, undefined],
  ])("%s: customerFiles på sparningen är %s", async (_label, extra, expected) => {
    expect((await runQuickEdit({ ...runParams(), ...extra })).ok).toBe(true);
    const [, , , options] = addAssistantMessageAndCreateDraftVersion.mock.calls[0] ?? [];
    expect((options as { customerFiles?: boolean }).customerFiles).toBe(expected);
  });
});

// Bug-swarm 2026-08-01 (dossier-env rehydrering): a quick edit changes files,
// never the dossier selection, so the minor version must inherit the base's
// persisted `selected_dossier_env_keys`, and the full-preview fallback must
// thread them into startPreviewSession — otherwise the rebuilt `.env.local`
// loses the F2 mock-seed and dossier demo mode silently disappears.
describe("runQuickEdit — dossier-env-nycklar ärvs och rehydreras", () => {
  const baseVersionWithKeys = {
    ...(baseVersion as unknown as Record<string, unknown>),
    selected_dossier_env_keys: ["STRIPE_SECRET_KEY", "EMAIL_FROM"],
  } as unknown as Version;

  it("minorversionen ärver basens persisterade env-nycklar", async () => {
    const result = await runQuickEdit({ ...runParams(), baseVersion: baseVersionWithKeys });
    expect(result.ok).toBe(true);
    const [, , , options] = addAssistantMessageAndCreateDraftVersion.mock.calls[0] ?? [];
    expect(options).toMatchObject({
      editKind: "quick_edit",
      selectedDossierEnvKeys: ["STRIPE_SECRET_KEY", "EMAIL_FROM"],
    });
  });

  it("fallback-starten trådar nycklarna till startPreviewSession när patch-lanen inte kan användas", async () => {
    tryPatchPreviewSession.mockResolvedValue({ ok: false, reason: "no_session" });
    startPreviewSession.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example/chat_1",
        previewSessionId: "ps_2",
        lifecycleToken: "life_2",
        startOutcome: "recreated",
      },
    });

    const result = await runQuickEdit({ ...runParams(), baseVersion: baseVersionWithKeys });
    expect(result.ok).toBe(true);
    expect(startPreviewSession).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        lifecycleStage: "design",
        selectedDossierEnvKeys: ["STRIPE_SECRET_KEY", "EMAIL_FROM"],
      }),
    );
  });

  it("bas utan nycklar ger null på minorn och undefined till fallback-starten", async () => {
    tryPatchPreviewSession.mockResolvedValue({ ok: false, reason: "no_session" });
    startPreviewSession.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://preview.example/chat_1",
        previewSessionId: "ps_2",
        lifecycleToken: "life_2",
        startOutcome: "recreated",
      },
    });

    const result = await runQuickEdit(runParams());
    expect(result.ok).toBe(true);
    const [, , , options] = addAssistantMessageAndCreateDraftVersion.mock.calls[0] ?? [];
    expect(options).toMatchObject({ selectedDossierEnvKeys: null });
    expect(startPreviewSession).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ selectedDossierEnvKeys: undefined }),
    );
  });
});

describe("runQuickEdit — previewUrl persist logging (M#qe2)", () => {
  it("logs a warning when the previewUrl persist fails instead of swallowing", async () => {
    updateVersionPreviewUrl.mockRejectedValue(new Error("write timeout"));
    const result = await runQuickEdit(runParams());
    expect(result.ok).toBe(true);
    expect(warnLog).toHaveBeenCalledWith(
      "engine",
      expect.stringContaining("Failed to persist previewUrl"),
      expect.objectContaining({ versionId: "ver_new", error: "write timeout" }),
    );
  });
});
