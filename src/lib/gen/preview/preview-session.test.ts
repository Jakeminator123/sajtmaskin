import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const updatePreviewHostSession = vi.hoisted(() => vi.fn());
const startPreviewHostSession = vi.hoisted(() => vi.fn());
const destroyPreviewHostSession = vi.hoisted(() => vi.fn());
const patchPreviewHostSession = vi.hoisted(() => vi.fn());
const fetchPreviewHostFilesManifest = vi.hoisted(() => vi.fn());
const fetchPreviewHostStatus = vi.hoisted(() => vi.fn());
// No verdict = old host: keeps the destroy + re-pin behaviour these tests pin.
const fetchPreviewHostReadinessVerdict = vi.hoisted(() => vi.fn(async () => null));
const buildCompleteProject = vi.hoisted(() => vi.fn());
const logPreviewLifecycleTelemetry = vi.hoisted(() => vi.fn());
const getStoredProjectEnvVarMap = vi.hoisted(() =>
  vi.fn(async () => ({ STRIPE_SECRET_KEY: "sk_from_project" })),
);

vi.mock("@/lib/gen/preview/lifecycle-telemetry", () => ({
  logPreviewLifecycleTelemetry,
}));

vi.mock("@/lib/data/redis", () => ({
  getRedis: () => null,
}));

vi.mock("@/lib/gen/preview/preview-host-client", () => ({
  destroyPreviewHostSession,
  fetchPreviewHostFilesManifest,
  fetchPreviewHostReadinessVerdict,
  fetchPreviewHostStatus,
  patchPreviewHostSession,
  startPreviewHostSession,
  updatePreviewHostSession,
}));

vi.mock("../export/project-scaffold", () => ({
  buildCompleteProject,
}));

vi.mock("../export/project-scaffold-ui-reader", () => ({
  collectRequiredUiComponents: vi.fn(() => []),
}));

vi.mock("../autofix/repair-generated-files", () => ({
  repairGeneratedFiles: vi.fn((files) => ({ files })),
}));

vi.mock("@/lib/projects/project-env-vars", () => ({
  getStoredProjectEnvVarMap,
}));

import {
  getActivePreviewSession,
  resetPreviewSessionStoreForTests,
  touchPreviewSessionAsync,
} from "./session-store";
import { hashPreviewFileContent } from "./preview-patch-plan";
import { startPreviewSession, tryPatchPreviewSession } from "./preview-session";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPreviewSessionStoreForTests();
  delete process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL;
  delete process.env.SAJTMASKIN_PREVIEW_PATCH_LANE;
  updatePreviewHostSession.mockReset();
  startPreviewHostSession.mockReset();
  destroyPreviewHostSession.mockReset();
  patchPreviewHostSession.mockReset();
  fetchPreviewHostFilesManifest.mockReset();
  fetchPreviewHostStatus.mockReset();
  buildCompleteProject.mockReset();
  logPreviewLifecycleTelemetry.mockReset();
  getStoredProjectEnvVarMap.mockClear();
});

describe("preview chain deadline and dedupe waiters", () => {
  const files = [{ path: "app/page.tsx", content: "export default function Page(){return <main/>}", language: "tsx" as const }];
  const options = { chatId: "deadline-chat", versionIdForSession: "new", skipProjectScaffold: true,
    skipRepair: true, preparedEnvLocalContents: "", previewDeadlineEpochMs: 1_100 };
  const started = { ok: true, previewSessionId: "session", previewUrl: "https://preview.example", lifecycleToken: "life",
    startOutcome: "recreated", mutationRevision: 1 };
  const seed = async (versionId = "old") => touchPreviewSessionAsync({ chatId: options.chatId, previewSessionId: "old-session",
    previewUrl: "https://old.example", versionId, lifecycleToken: "old-life", tier2Provider: "preview_host" });
  beforeEach(() => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    vi.spyOn(Date, "now").mockReturnValue(1_000);
  });

  it("expired entry neither starts nor tears down a session", async () => {
    await seed();
    vi.mocked(Date.now).mockReturnValue(1_100);
    expect(await startPreviewSession(files, { ...options, forceRestart: true })).toMatchObject({ ok: false,
      error: { stage: "preview-start", message: "Preview time budget exhausted" } });
    expect(startPreviewHostSession).not.toHaveBeenCalled();
    expect(destroyPreviewHostSession).not.toHaveBeenCalled();
  });

  it("passes the original deadline through resume/status and does not persist a late receipt or fallback", async () => {
    await seed("new");
    fetchPreviewHostStatus.mockImplementation(async () => {
      vi.mocked(Date.now).mockReturnValue(1_100);
      return { previewSessionId: "late-session", primaryUrl: "https://late.example", readinessState: "ready", httpReady: true };
    });
    expect(await startPreviewSession(files, options)).toMatchObject({ ok: false, error: { stage: "preview-start", message: "Preview time budget exhausted" } });
    expect(fetchPreviewHostStatus).toHaveBeenCalledWith("old-session", expect.objectContaining({ previewDeadlineEpochMs: 1_100,
      expectedVersionId: "new", expectedLifecycleToken: "old-life" }));
    expect(getActivePreviewSession(options.chatId)?.previewSessionId).toBe("old-session");
    expect(destroyPreviewHostSession).not.toHaveBeenCalled();
    expect(startPreviewHostSession).not.toHaveBeenCalled();
  });

  it("manifest, patch, update and fresh fallback share the original deadline", async () => {
    await seed("seed");
    updatePreviewHostSession.mockResolvedValueOnce({ ...started, previewSessionId: "old-session", lifecycleToken: "old-life" });
    await startPreviewSession(files, { ...options, versionIdForSession: "old", previewDeadlineEpochMs: undefined });
    const livePayload = updatePreviewHostSession.mock.calls[0][0].filesJson as Record<string, string>;
    const hashes = Object.fromEntries(Object.entries(livePayload).map(([path, content]) => [path, hashPreviewFileContent(content)]));
    hashes["app/page.tsx"] = hashPreviewFileContent("old page");
    updatePreviewHostSession.mockReset();
    process.env.SAJTMASKIN_PREVIEW_PATCH_LANE = "true";
    fetchPreviewHostFilesManifest.mockResolvedValue({ previewSessionId: "old-session", versionId: "old", running: true, files: hashes });
    patchPreviewHostSession.mockImplementation(async () => { vi.mocked(Date.now).mockReturnValue(1_040); return { ok: false, message: "fallback" }; });
    updatePreviewHostSession.mockImplementation(async () => { vi.mocked(Date.now).mockReturnValue(1_080); return { ok: false, message: "fallback" }; });
    startPreviewHostSession.mockImplementation(async () => { vi.mocked(Date.now).mockReturnValue(1_100); return started; });
    expect(await startPreviewSession(files, options)).toMatchObject({ ok: false, error: { stage: "preview-start", message: "Preview time budget exhausted" } });
    expect(fetchPreviewHostFilesManifest).toHaveBeenCalledWith("old-session", { previewDeadlineEpochMs: 1_100 });
    for (const request of [patchPreviewHostSession, updatePreviewHostSession, startPreviewHostSession]) {
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ previewDeadlineEpochMs: 1_100 }));
    }
    expect(getActivePreviewSession(options.chatId)?.previewSessionId).toBe("old-session");
  });

  it("update exhaustion prevents both pointer persistence and a fresh-start fallback", async () => {
    await seed();
    updatePreviewHostSession.mockImplementation(async () => { vi.mocked(Date.now).mockReturnValue(1_100); return started; });
    expect(await startPreviewSession(files, options)).toMatchObject({ ok: false, error: { stage: "preview-start", message: "Preview time budget exhausted" } });
    expect(getActivePreviewSession(options.chatId)?.previewSessionId).toBe("old-session");
    expect(startPreviewHostSession).not.toHaveBeenCalled();
  });

  it("a shorter dedupe waiter times out without aborting or shortening the operation", async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let finish!: (value: typeof started) => void;
    startPreviewHostSession.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const owner = startPreviewSession(files, { ...options, previewDeadlineEpochMs: 2_000 });
    await vi.advanceTimersByTimeAsync(0);
    const waiter = startPreviewSession(files, { ...options, previewDeadlineEpochMs: 1_050 });
    await vi.advanceTimersByTimeAsync(50);
    expect(await waiter).toMatchObject({ ok: false, error: { stage: "preview-start", message: "Preview time budget exhausted" } });
    finish(started);
    expect(await owner).toMatchObject({ ok: true });
    expect(startPreviewHostSession).toHaveBeenCalledTimes(1);
    expect(startPreviewHostSession).toHaveBeenCalledWith(expect.objectContaining({ previewDeadlineEpochMs: 2_000 }));
    expect(getActivePreviewSession(options.chatId)?.previewSessionId).toBe("session");
  });

  it("a longer dedupe waiter cannot mint a new operation window after its owner's deadline", async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let finish!: (value: typeof started) => void;
    startPreviewHostSession.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const owner = startPreviewSession(files, { ...options, previewDeadlineEpochMs: 1_050 });
    await vi.advanceTimersByTimeAsync(0);
    const waiter = startPreviewSession(files, { ...options, previewDeadlineEpochMs: 2_000 });
    await vi.advanceTimersByTimeAsync(50);
    expect(await owner).toMatchObject({ ok: false, error: { stage: "preview-start", message: "Preview time budget exhausted" } });
    finish(started);
    expect(await waiter).toMatchObject({ ok: false, error: { stage: "preview-start", message: "Preview time budget exhausted" } });
    expect(startPreviewHostSession).toHaveBeenCalledTimes(1);
    expect(getActivePreviewSession(options.chatId)).toBeNull();
  });
});

describe("startPreviewSession update path", () => {
  function runtimeBoundaryFiles(count: number) {
    return Array.from({ length: count }, (_, index) => ({
      path: `src/file-${index}.ts`,
      content: `export const value${index} = ${index};`,
      language: "typescript" as const,
    }));
  }

  it("rejects an over-budget final update payload after runtime file injection", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    await touchPreviewSessionAsync({
      chatId: "chat-update-budget",
      previewSessionId: "ps-update-budget",
      previewUrl: "https://preview-host.example.com/chat-update-budget",
      versionId: "version-old",
      tier2Provider: "preview_host",
    });

    const result = await startPreviewSession(runtimeBoundaryFiles(499), {
      chatId: "chat-update-budget",
      versionIdForSession: "version-new",
      skipProjectScaffold: true,
      skipRepair: true,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { stage: "preview-start" },
    });
    expect(updatePreviewHostSession).not.toHaveBeenCalled();
    expect(startPreviewHostSession).not.toHaveBeenCalled();
  });

  it("rejects an over-budget final fresh payload after runtime file injection", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";

    const result = await startPreviewSession(runtimeBoundaryFiles(499), {
      chatId: "chat-fresh-budget",
      versionIdForSession: "version-new",
      skipProjectScaffold: true,
      skipRepair: true,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { stage: "preview-start" },
    });
    expect(startPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).not.toHaveBeenCalled();
  });

  it("reuses a prepared import env snapshot without reloading project env", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    startPreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-prepared-env",
      previewUrl: "https://preview-host.example.com/chat-prepared-env",
      startOutcome: "recreated",
    });
    const preparedEnv = "NEXT_PUBLIC_SAJTMASKIN_PROJECT_ID=project-prepared\n";

    const result = await startPreviewSession(
      [
        { path: "package.json", content: '{"dependencies":{"next":"16.4.6"}}', language: "json" },
        {
          path: "app/page.jsx",
          content: "export default function Page(){return <main/>;}",
          language: "jsx",
        },
      ],
      {
        appProjectId: "project-prepared",
        preparedEnvLocalContents: preparedEnv,
        chatId: "chat-prepared-env",
        versionIdForSession: "version-prepared-env",
        skipProjectScaffold: true,
        skipRepair: true,
      },
    );

    expect(result.ok).toBe(true);
    expect(startPreviewHostSession.mock.calls[0]?.[0]?.filesJson?.[".env.local"]).toBe(
      preparedEnv,
    );
    expect(startPreviewHostSession.mock.calls[0]?.[0]?.filesJson).toHaveProperty(
      ["app/api/placeholder/route.js"],
      expect.stringContaining("function GET(request)"),
    );
    expect(startPreviewHostSession.mock.calls[0]?.[0]?.filesJson).not.toHaveProperty(["app/api/placeholder/route.ts"]);
    expect(startPreviewHostSession.mock.calls[0]?.[0]?.filesJson?.["next.config.mjs"]).toBe("export default {};\n");
    expect(getStoredProjectEnvVarMap).not.toHaveBeenCalled();
  });

  it("reuses a prepared import env snapshot on update without reloading project env", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    updatePreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-prepared-update",
      previewUrl: "https://preview-host.example.com/chat-prepared-update",
      startOutcome: "recreated",
    });
    await touchPreviewSessionAsync({
      chatId: "chat-prepared-update",
      previewSessionId: "ps-prepared-update",
      previewUrl: "https://preview-host.example.com/chat-prepared-update",
      versionId: "version-old",
      tier2Provider: "preview_host",
    });
    const preparedEnv = "NEXT_PUBLIC_SAJTMASKIN_PROJECT_ID=project-prepared-update\n";

    const result = await startPreviewSession(
      [
        { path: "package.json", content: '{"dependencies":{"next":"16.4.6"}}', language: "json" },
        {
          path: "src/app/page.js",
          content: "export default function Page(){return <main/>;}",
          language: "js",
        },
      ],
      {
        appProjectId: "project-prepared-update",
        preparedEnvLocalContents: preparedEnv,
        chatId: "chat-prepared-update",
        versionIdForSession: "version-new",
        skipProjectScaffold: true,
        skipRepair: true,
      },
    );

    expect(result.ok).toBe(true);
    expect(updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson?.[".env.local"]).toBe(
      preparedEnv,
    );
    expect(updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson).toHaveProperty(
      ["src/app/api/placeholder/route.js"],
      expect.stringContaining("function GET(request)"),
    );
    expect(Object.keys(updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson)).not.toContain("app/api/placeholder/route.ts");
    expect(updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson?.["next.config.mjs"]).toBe("export default {};\n");
    expect(getStoredProjectEnvVarMap).not.toHaveBeenCalled();
  });

  it("resends files when the same version id now has a different content revision", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    updatePreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-rewrite",
      previewUrl: "https://preview-host.example.com/chat-rewrite",
      startOutcome: "resumed",
    });
    await touchPreviewSessionAsync({
      chatId: "chat-rewrite",
      previewSessionId: "ps-rewrite",
      previewUrl: "https://preview-host.example.com/chat-rewrite",
      versionId: "version-rewritten-in-place",
      filesRevision: "revision-n",
      tier2Provider: "preview_host",
    });

    const result = await startPreviewSession(
      [
        {
          path: "app/page.tsx",
          content: "export default () => <main>N+1</main>",
          language: "typescript",
        },
      ],
      {
        chatId: "chat-rewrite",
        versionIdForSession: "version-rewritten-in-place",
        filesRevisionForSession: "revision-n-plus-1",
        skipProjectScaffold: true,
        skipRepair: true,
      },
    );

    expect(result.ok).toBe(true);
    expect(fetchPreviewHostStatus).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(getActivePreviewSession("chat-rewrite")).toMatchObject({
      versionId: "version-rewritten-in-place",
      filesRevision: "revision-n-plus-1",
    });
  });

  it("regenerates .env.local when reusing an older preview-host session", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    updatePreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-existing",
      previewUrl: "https://preview-host.example.com/chat-1",
      startOutcome: "recreated",
    });

    await touchPreviewSessionAsync({
      chatId: "chat-1",
      previewSessionId: "ps-existing",
      previewUrl: "https://preview-host.example.com/chat-1",
      versionId: "version-old",
      tier2Provider: "preview_host",
    });

    const result = await startPreviewSession(
      [
        {
          path: "app/page.tsx",
          content: "export default function Page(){return <main/>;}",
          language: "typescript",
        },
        {
          path: ".env.local",
          content: "MODEL_KEY=from_model\nSTRIPE_SECRET_KEY=sk_from_model",
          language: "text",
        },
      ],
      {
        appProjectId: "proj-1",
        chatId: "chat-1",
        versionIdForSession: "version-new",
        skipProjectScaffold: true,
        skipRepair: true,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.result.startOutcome).toBe("recreated");
    }
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(startPreviewHostSession).not.toHaveBeenCalled();

    const filesJson = updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson as
      Record<string, string> | undefined;
    expect(filesJson?.[".env.local"]).toContain("MODEL_KEY=from_model");
    expect(filesJson?.[".env.local"]).toContain("STRIPE_SECRET_KEY=sk_from_model");
    expect(filesJson?.[".env.local"]).toContain("NEXT_PUBLIC_SAJTMASKIN_PROJECT_ID=proj-1");
  });

  it("never lets the pipeline-authored placeholder .env.local shadow user env-panel values", async () => {
    // Provenance regression (2026-07-09): the scaffold merge's own placeholder
    // `.env.local` (marker-headed) used to be passed as the "generated"
    // (highest-priority) layer, so a stale placeholder like
    // `STRIPE_SECRET_KEY=sk_test_placeholder…` OVERRODE the user's real value
    // from the env panel in the VM. The marker file must be dropped; the
    // user layer (mocked above as sk_from_project) must win.
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    updatePreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-existing",
      previewUrl: "https://preview-host.example.com/chat-3",
      startOutcome: "resumed",
    });

    await touchPreviewSessionAsync({
      chatId: "chat-3",
      previewSessionId: "ps-existing",
      previewUrl: "https://preview-host.example.com/chat-3",
      versionId: "version-old",
      tier2Provider: "preview_host",
    });

    const pipelineEnvLocal = [
      "# Sajtmaskin — placeholder .env.local for local development (not production secrets)",
      "# Same keys as tier-2 preview runtime; override with real values when deploying.",
      "",
      "STRIPE_SECRET_KEY=sk_test_placeholder_preview_not_real",
      "PIPELINE_ONLY_KEY=stale_pipeline_value",
    ].join("\n");

    const result = await startPreviewSession(
      [
        {
          path: "app/page.tsx",
          content: "export default function Page(){return <main/>;}",
          language: "typescript",
        },
        { path: ".env.local", content: pipelineEnvLocal, language: "text" },
      ],
      {
        appProjectId: "proj-3",
        chatId: "chat-3",
        versionIdForSession: "version-new",
        skipProjectScaffold: true,
        skipRepair: true,
      },
    );

    expect(result.ok).toBe(true);
    const filesJson = updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson as
      Record<string, string> | undefined;
    expect(filesJson?.[".env.local"]).toContain("STRIPE_SECRET_KEY=sk_from_project");
    expect(filesJson?.[".env.local"]).not.toContain("sk_test_placeholder_preview_not_real");
    expect(filesJson?.[".env.local"]).not.toContain("PIPELINE_ONLY_KEY");
  });

  it("builds preview .env.local after scaffolding even when the persisted scope has no env artifact", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    buildCompleteProject.mockReturnValueOnce([
      {
        path: "app/page.tsx",
        content: "export default function Page(){return <main/>;}",
        language: "typescript",
      },
    ]);
    updatePreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-existing",
      previewUrl: "https://preview-host.example.com/chat-2",
      startOutcome: "resumed",
    });

    await touchPreviewSessionAsync({
      chatId: "chat-2",
      previewSessionId: "ps-existing",
      previewUrl: "https://preview-host.example.com/chat-2",
      versionId: "version-old",
      tier2Provider: "preview_host",
    });

    const result = await startPreviewSession(
      [
        {
          path: "app/page.tsx",
          content: "export default function Page(){return <main/>;}",
          language: "typescript",
        },
      ],
      {
        appProjectId: "proj-2",
        chatId: "chat-2",
        versionIdForSession: "version-new",
        skipRepair: true,
      },
    );

    expect(result.ok).toBe(true);
    expect(buildCompleteProject).toHaveBeenCalledOnce();
    const filesJson = updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson as
      Record<string, string> | undefined;
    expect(filesJson?.[".env.local"]).toContain("NEXT_PUBLIC_SAJTMASKIN_PROJECT_ID=proj-2");
    expect(filesJson?.[".env.local"]).toContain("STRIPE_SECRET_KEY=sk_from_project");
  });

  it("forceRestart destroys the prior preview-host session before starting fresh", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    let finishDestroy!: (value: { ok: true; destroyed: true }) => void;
    destroyPreviewHostSession.mockReturnValueOnce(
      new Promise((resolve) => {
        finishDestroy = resolve;
      }),
    );
    startPreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-new",
      previewUrl: "https://preview-host.example.com/chat-3",
      startOutcome: "recreated",
      lifecycleToken: "life-new",
    });

    await touchPreviewSessionAsync({
      chatId: "chat-3",
      previewSessionId: "ps-old",
      previewUrl: "https://preview-host.example.com/chat-3",
      versionId: "version-old",
      lifecycleToken: "life-old",
      tier2Provider: "preview_host",
    });

    const resultPromise = startPreviewSession(
      [
        {
          path: "app/page.tsx",
          content: "export default function Page(){return <main/>;}",
          language: "typescript",
        },
      ],
      {
        chatId: "chat-3",
        versionIdForSession: "version-new",
        forceRestart: true,
        skipProjectScaffold: true,
        skipRepair: true,
      },
    );

    await vi.waitFor(() => expect(destroyPreviewHostSession).toHaveBeenCalledOnce());
    expect(startPreviewHostSession).not.toHaveBeenCalled();
    finishDestroy({ ok: true, destroyed: true });
    const result = await resultPromise;

    expect(result.ok).toBe(true);
    expect(destroyPreviewHostSession).toHaveBeenCalledWith({
      previewSessionId: "ps-old",
      lifecycleToken: "life-old",
    });
    expect(startPreviewHostSession).toHaveBeenCalledOnce();
    expect(getActivePreviewSession("chat-3")).toMatchObject({
      previewSessionId: "ps-new",
      lifecycleToken: "life-new",
    });
  });
});

describe("startPreviewSession follow-up Fast Edit Lane", () => {
  const HOST_BASE = "https://preview-host.example.com";
  const PREVIEW_URL = "https://preview-host.example.com/chat-patch";
  const PAGE_V1 = "export default function Page(){return <main>Version ett</main>;}";
  const PAGE_V2 = "export default function Page(){return <main>Version tva</main>;}";
  const ABOUT_PAGE = "export default function About(){return <main>Om oss</main>;}";

  function file(path: string, content: string) {
    return { path, content, language: "typescript" as const };
  }

  function hashesOf(payload: Record<string, string>): Record<string, string> {
    return Object.fromEntries(
      Object.entries(payload).map(([path, content]) => [path, hashPreviewFileContent(content)]),
    );
  }

  async function runFollowUp(
    versionId: string,
    files: Array<{ path: string; content: string; language: "typescript" }>,
  ) {
    return startPreviewSession(files, {
      appProjectId: "proj-patch",
      chatId: "chat-patch",
      versionIdForSession: versionId,
      skipProjectScaffold: true,
      skipRepair: true,
    });
  }

  /**
   * Run one follow-up through the full-update path and return the exact payload
   * it pushed — that IS what the host would be holding afterwards, so hashing it
   * gives a realistic manifest (including the generated `.env.local`) for the
   * next follow-up to diff against.
   */
  async function primeLiveSession(
    baseVersionId: string,
    files: Array<{ path: string; content: string; language: "typescript" }>,
  ): Promise<Record<string, string>> {
    await touchPreviewSessionAsync({
      chatId: "chat-patch",
      previewSessionId: "ps-live",
      previewUrl: PREVIEW_URL,
      versionId: "version-seed",
      tier2Provider: "preview_host",
    });
    fetchPreviewHostFilesManifest.mockResolvedValueOnce(null);
    updatePreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-live",
      previewUrl: PREVIEW_URL,
      startOutcome: "resumed",
    });
    await runFollowUp(baseVersionId, files);
    const payload = updatePreviewHostSession.mock.calls[0]?.[0]?.filesJson as Record<
      string,
      string
    >;
    expect(payload).toBeTruthy();
    updatePreviewHostSession.mockReset();
    fetchPreviewHostFilesManifest.mockReset();
    logPreviewLifecycleTelemetry.mockReset();
    return payload;
  }

  function mockManifest(
    versionId: string,
    payload: Record<string, string>,
    running = true,
    extras: { booting?: boolean } = {},
  ) {
    fetchPreviewHostFilesManifest.mockResolvedValue({
      previewSessionId: "ps-live",
      versionId,
      running,
      files: hashesOf(payload),
      ...extras,
    });
  }

  function mockPatchOk(hostVersionId: string | null, patchMode = "patched") {
    patchPreviewHostSession.mockResolvedValue({
      ok: true,
      previewSessionId: "ps-live",
      previewUrl: PREVIEW_URL,
      startOutcome: "resumed",
      patchMode,
      patchReason: null,
      hostVersionId,
    });
  }

  function mockUpdateOk() {
    updatePreviewHostSession.mockResolvedValue({
      ok: true,
      previewSessionId: "ps-live",
      previewUrl: PREVIEW_URL,
      startOutcome: "resumed",
    });
  }

  beforeEach(() => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = HOST_BASE;
    process.env.SAJTMASKIN_PREVIEW_PATCH_LANE = "true";
  });

  it("patches only the changed and removed paths instead of a full update", async () => {
    const livePayload = await primeLiveSession("version-a", [
      file("app/page.tsx", PAGE_V1),
      file("app/about/page.tsx", ABOUT_PAGE),
    ]);
    mockManifest("version-a", livePayload);
    mockPatchOk("version-b");

    const result = await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(result.ok).toBe(true);
    expect(updatePreviewHostSession).not.toHaveBeenCalled();
    expect(patchPreviewHostSession).toHaveBeenCalledOnce();
    const patchArgs = patchPreviewHostSession.mock.calls[0]?.[0];
    expect(patchArgs.versionId).toBe("version-b");
    expect(patchArgs.expectedBaseVersionId).toBe("version-a");
    expect(patchArgs.files).toEqual({ "app/page.tsx": PAGE_V2 });
    expect(patchArgs.removedPaths).toEqual(["app/about/page.tsx"]);
    // Session pointer must advance so resume ("same chat+version -> reuse")
    // and /status keep agreeing with the host.
    expect(getActivePreviewSession("chat-patch")?.versionId).toBe("version-b");
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "preview_followup_lane",
        lane: "patch",
        patchMode: "patched",
        versionId: "version-b",
        baseVersionId: "version-a",
        changedFiles: 1,
        removedPaths: 1,
      }),
    );
    if (result.ok) {
      expect(result.result.startOutcome).toBe("resumed");
      // A hot patch inherits the previous boot's receipt — never a per-version
      // runtime-ready claim (M#pv1 false-green guard).
      expect(result.result.runtimeReady).toBe(false);
    }
  });

  it("falls back to a full update when the host serves a different base version", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-someone-else", livePayload);
    mockUpdateOk();

    const result = await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(result.ok).toBe(true);
    expect(patchPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "host_version_mismatch" }),
    );
  });

  it("falls back to a full update when the host runtime is not running", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-a", livePayload, false);
    mockUpdateOk();

    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(patchPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "runtime_not_running" }),
    );
  });

  // Proven 2026-09-08, chat 4a2aa301…: validate-images rewrote files_json
  // (same versionId, new files_revision) while the first boot was still
  // installing. The second /preview-session took /update because the patch
  // lane bailed on !manifest.running — host went ready → stop → reload → boot
  // again (+13s). Same-version rewrite + host still on that version must patch.
  it("patches a same-version revision bump while the host is still booting", async () => {
    const livePayload = await primeLiveSession("version-v1", [file("app/page.tsx", PAGE_V1)]);
    await touchPreviewSessionAsync({
      chatId: "chat-patch",
      previewSessionId: "ps-live",
      previewUrl: PREVIEW_URL,
      versionId: "version-v1",
      filesRevision: "revision-n",
      tier2Provider: "preview_host",
      writeIntent: "authoritative",
    });
    mockManifest("version-v1", livePayload, false, { booting: true });
    mockPatchOk("version-v1");

    const pageFixed = "export default function Page(){return <main>ersatt unsplash</main>;}";
    const result = await startPreviewSession([file("app/page.tsx", pageFixed)], {
      appProjectId: "proj-patch",
      chatId: "chat-patch",
      versionIdForSession: "version-v1",
      filesRevisionForSession: "revision-n-plus-1",
      skipProjectScaffold: true,
      skipRepair: true,
    });

    expect(result.ok).toBe(true);
    expect(updatePreviewHostSession).not.toHaveBeenCalled();
    expect(patchPreviewHostSession).toHaveBeenCalledOnce();
    const patchArgs = patchPreviewHostSession.mock.calls[0]?.[0];
    expect(patchArgs.versionId).toBe("version-v1");
    expect(patchArgs.expectedBaseVersionId).toBe("version-v1");
    expect(patchArgs.files?.["app/page.tsx"]).toBe(pageFixed);
    expect(getActivePreviewSession("chat-patch")).toMatchObject({
      versionId: "version-v1",
      filesRevision: "revision-n-plus-1",
    });
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "preview_followup_lane",
        lane: "patch",
        versionId: "version-v1",
        baseVersionId: "version-v1",
      }),
    );
    if (result.ok) {
      expect(result.result.startOutcome).toBe("resumed");
      expect(result.result.runtimeReady).toBe(false);
      expect(result.result.filesRevision).toBe("revision-n-plus-1");
    }
  });

  it("falls back to a full update for a same-version rewrite when the host is dead (not booting)", async () => {
    const livePayload = await primeLiveSession("version-v1", [file("app/page.tsx", PAGE_V1)]);
    await touchPreviewSessionAsync({
      chatId: "chat-patch",
      previewSessionId: "ps-live",
      previewUrl: PREVIEW_URL,
      versionId: "version-v1",
      filesRevision: "revision-n",
      tier2Provider: "preview_host",
      writeIntent: "authoritative",
    });
    mockManifest("version-v1", livePayload, false, { booting: false });
    mockUpdateOk();

    const result = await startPreviewSession([file("app/page.tsx", PAGE_V2)], {
      appProjectId: "proj-patch",
      chatId: "chat-patch",
      versionIdForSession: "version-v1",
      filesRevisionForSession: "revision-n-plus-1",
      skipProjectScaffold: true,
      skipRepair: true,
    });

    expect(result.ok).toBe(true);
    expect(patchPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "runtime_not_running" }),
    );
  });

  it("falls back to a full update for a same-version rewrite when the host omits booting", async () => {
    const livePayload = await primeLiveSession("version-v1", [file("app/page.tsx", PAGE_V1)]);
    await touchPreviewSessionAsync({
      chatId: "chat-patch",
      previewSessionId: "ps-live",
      previewUrl: PREVIEW_URL,
      versionId: "version-v1",
      filesRevision: "revision-n",
      tier2Provider: "preview_host",
      writeIntent: "authoritative",
    });
    mockManifest("version-v1", livePayload, false);
    mockUpdateOk();

    await startPreviewSession([file("app/page.tsx", PAGE_V2)], {
      appProjectId: "proj-patch",
      chatId: "chat-patch",
      versionIdForSession: "version-v1",
      filesRevisionForSession: "revision-n-plus-1",
      skipProjectScaffold: true,
      skipRepair: true,
    });

    expect(patchPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "runtime_not_running" }),
    );
  });

  it("falls back to a full update when a structural path changed", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    // Host holds a different .env.local than the one this follow-up would push
    // (e.g. the env panel changed): Next reads env at boot, so it must restart.
    mockManifest("version-a", { ...livePayload, ".env.local": "STALE_ENV=1" });
    mockUpdateOk();

    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(patchPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "structural_change" }),
    );
  });

  it("falls back to a full update when the host manifest is unavailable (older host)", async () => {
    await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    fetchPreviewHostFilesManifest.mockResolvedValue(null);
    mockUpdateOk();

    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(patchPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "manifest_unavailable" }),
    );
  });

  it("falls back to a full update when the host refuses or fails the patch", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-a", livePayload);
    patchPreviewHostSession.mockResolvedValue({
      ok: false,
      message: "preview-host session advanced past the expected base version",
      retryable: false,
      baseMismatch: true,
    });
    mockUpdateOk();

    const result = await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(result.ok).toBe(true);
    expect(patchPreviewHostSession).toHaveBeenCalledOnce();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(getActivePreviewSession("chat-patch")?.versionId).toBe("version-b");
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "host_patch_failed" }),
    );
  });

  it("falls back to a full update when the host did not pin the new versionId", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-a", livePayload);
    // Host answered 200 but its session still reports the OLD version: the
    // version binding is not guaranteed, so the full update must re-pin it.
    mockPatchOk("version-a");
    mockUpdateOk();

    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(patchPreviewHostSession).toHaveBeenCalledOnce();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    // The update path stays the authority for the binding: it sends the new
    // version and it is what advances the app-side session pointer.
    expect(updatePreviewHostSession.mock.calls[0]?.[0]?.versionId).toBe("version-b");
    expect(getActivePreviewSession("chat-patch")?.versionId).toBe("version-b");
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "host_version_not_recorded" }),
    );
  });

  it("falls back to a full update when the host echoes NO versionId at all", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-a", livePayload);
    // Host answered 200 but without any versionId echo (older host build or a
    // stripped field). Silence is NOT confirmation: the strict binding guard
    // must treat it like a mismatch and let the full update re-pin.
    mockPatchOk(null);
    mockUpdateOk();

    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(patchPreviewHostSession).toHaveBeenCalledOnce();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(getActivePreviewSession("chat-patch")?.versionId).toBe("version-b");
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        lane: "update",
        reason: "host_version_not_recorded",
        detail: "host=none",
      }),
    );
  });

  // Version/revision binding: preview session + versionId + the revision that
  // was actually patched must stay bound. A VM that never received the patch
  // can never "approve" (report ready for) the new version.
  it("resumes a patched version only while the host still reports that exact version", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-a", livePayload);
    mockPatchOk("version-b");
    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);
    expect(getActivePreviewSession("chat-patch")?.versionId).toBe("version-b");

    // Reopen/bootstrap for the same version -> resume branch. The host confirms
    // BOTH the version and readiness: since the readiness contract landed,
    // liveness alone is no longer a runtime-ready receipt (an unknown or
    // `starting` verdict is pending, never success).
    fetchPreviewHostStatus.mockResolvedValueOnce({
      previewSessionId: "ps-live",
      primaryUrl: PREVIEW_URL,
      readinessState: "ready",
      httpReady: true,
      readinessError: null,
      regeneratedLockfile: null,
    });
    const reopened = await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(fetchPreviewHostStatus).toHaveBeenCalledWith("ps-live", {
      expectedVersionId: "version-b",
      expectedLifecycleToken: null,
    });
    expect(reopened.ok).toBe(true);
    if (reopened.ok) {
      expect(reopened.result.startOutcome).toBe("resumed");
      expect(reopened.result.runtimeReady).toBe(true);
    }
    expect(startPreviewHostSession).not.toHaveBeenCalled();
  });

  it("never lets a stale VM approve the patched version — a mismatched host forces a rebuild", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-a", livePayload);
    mockPatchOk("version-b");
    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    // The host is serving some other revision, so the version-pinned status
    // check returns null (see fetchPreviewHostStatus version pinning).
    fetchPreviewHostStatus.mockResolvedValueOnce(null);
    destroyPreviewHostSession.mockResolvedValueOnce({ ok: true, destroyed: true });
    startPreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-fresh",
      previewUrl: PREVIEW_URL,
      startOutcome: "recreated",
    });

    const reopened = await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(reopened.ok).toBe(true);
    if (reopened.ok) {
      // No stale "ready" receipt: the session is rebuilt instead of resumed.
      expect(reopened.result.startOutcome).toBe("recreated");
      expect(reopened.result.runtimeReady).toBe(false);
    }
    expect(destroyPreviewHostSession).toHaveBeenCalledWith({ previewSessionId: "ps-live" });
    expect(startPreviewHostSession).toHaveBeenCalledOnce();
  });

  it("refuses a resume receipt when the app session pointer advanced while status was in flight", async () => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    await touchPreviewSessionAsync({
      chatId: "chat-resume-race",
      previewSessionId: "ps-old",
      previewUrl: PREVIEW_URL,
      versionId: "version-a",
      filesRevision: "revision-a",
      lifecycleToken: "life-old",
      mutationRevision: 1,
      writeIntent: "authoritative",
    });
    fetchPreviewHostStatus.mockImplementationOnce(async () => {
      await touchPreviewSessionAsync({
        chatId: "chat-resume-race",
        previewSessionId: "ps-new",
        previewUrl: "https://preview-host.example.com/chat-resume-race-new",
        versionId: "version-b",
        filesRevision: "revision-b",
        lifecycleToken: "life-new",
        mutationRevision: 2,
        writeIntent: "authoritative",
      });
      return {
        previewSessionId: "ps-old",
        primaryUrl: PREVIEW_URL,
        lifecycleToken: "life-old",
        mutationRevision: 1,
        readinessState: "ready",
        httpReady: true,
        readinessError: null,
        regeneratedLockfile: null,
      };
    });

    const result = await startPreviewSession([file("app/page.tsx", PAGE_V1)], {
      chatId: "chat-resume-race",
      versionIdForSession: "version-a",
      filesRevisionForSession: "revision-a",
      skipProjectScaffold: true,
      skipRepair: true,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        stage: "preview-start",
        message: "Preview session lifecycle was superseded before its resume receipt was stored.",
      },
    });
    expect(getActivePreviewSession("chat-resume-race")).toMatchObject({
      previewSessionId: "ps-new",
      versionId: "version-b",
      lifecycleToken: "life-new",
      mutationRevision: 2,
    });
    expect(destroyPreviewHostSession).not.toHaveBeenCalled();
  });

  it("never touches the host manifest when the patch lane flag is off", async () => {
    const livePayload = await primeLiveSession("version-a", [file("app/page.tsx", PAGE_V1)]);
    mockManifest("version-a", livePayload);
    mockUpdateOk();
    delete process.env.SAJTMASKIN_PREVIEW_PATCH_LANE;

    await runFollowUp("version-b", [file("app/page.tsx", PAGE_V2)]);

    expect(fetchPreviewHostFilesManifest).not.toHaveBeenCalled();
    expect(patchPreviewHostSession).not.toHaveBeenCalled();
    expect(updatePreviewHostSession).toHaveBeenCalledOnce();
    expect(logPreviewLifecycleTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ lane: "update", reason: "patch_lane_disabled" }),
    );
  });
});

// Strikt versionsbindning: patchvägen får bara röra en session vars pekare ÄR
// den bas diffen härleddes ur. Både "pekar på en annan version" och "har ingen
// version alls" är samma sak för en partiell patch — vi vet inte vad som ligger
// i workspacet, och att merga in en delmängd ger ett hybrid-filset med en
// preview-URL som ser giltig ut.
describe("tryPatchPreviewSession — strikt bas-versionsbindning", () => {
  beforeEach(() => {
    process.env.SAJTMASKIN_PREVIEW_HOST_BASE_URL = "https://preview-host.example.com";
    process.env.SAJTMASKIN_PREVIEW_PATCH_LANE = "true";
  });

  it.each([false, true])("pushes a quick edit only when the runtime config is already pinned (%s)", async (projected) => {
    await touchPreviewSessionAsync({
      chatId: "chat-verbatim",
      previewSessionId: "ps-verbatim",
      previewUrl: "https://preview-host.example.com/chat-verbatim",
      versionId: "version-base",
      tier2Provider: "preview_host",
    });
    fetchPreviewHostFilesManifest.mockResolvedValueOnce({
      versionId: "version-base",
      running: false,
      files: projected ? { "next.config.mjs": hashPreviewFileContent("export default {};\n") } : {},
    });
    patchPreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-verbatim",
      previewUrl: "https://preview-host.example.com/chat-verbatim",
      hostVersionId: "version-next",
      patchMode: "booted",
    });
    const result = await tryPatchPreviewSession({
      chatId: "chat-verbatim",
      versionId: "version-next",
      expectedBaseVersionId: "version-base",
      targetFiles: [{ path: "package.json", content: '{"dependencies":{"next":"16.4.6"}}', language: "json" }],
      changedFiles: { "app/page.jsx": "updated" },
    });
    expect(result.ok).toBe(projected);
    if (projected) {
      expect(patchPreviewHostSession).toHaveBeenCalledWith(expect.objectContaining({
        expectedBaseVersionId: "version-base",
        files: { "app/page.jsx": "updated" },
      }));
    } else {
      expect(result).toEqual({ ok: false, reason: "runtime_config_changed" });
      expect(patchPreviewHostSession).not.toHaveBeenCalled();
    }
  });

  it("patchar när den lagrade pekaren är exakt den förväntade basen", async () => {
    await touchPreviewSessionAsync({
      chatId: "chat-strict",
      previewSessionId: "ps-strict",
      previewUrl: "https://preview-host.example.com/chat-strict",
      versionId: "version-base",
      tier2Provider: "preview_host",
    });
    patchPreviewHostSession.mockResolvedValueOnce({
      ok: true,
      previewSessionId: "ps-strict",
      previewUrl: "https://preview-host.example.com/chat-strict",
      hostVersionId: "version-next",
      patchMode: "patched",
    });

    const result = await tryPatchPreviewSession({
      chatId: "chat-strict",
      versionId: "version-next",
      filesRevision: "revision-next",
      targetFiles: [],
      changedFiles: { "app/page.tsx": "x" },
      expectedBaseVersionId: "version-base",
    });

    expect(result.ok).toBe(true);
    expect(patchPreviewHostSession).toHaveBeenCalledOnce();
    expect(getActivePreviewSession("chat-strict")).toMatchObject({
      versionId: "version-next",
      filesRevision: "revision-next",
    });
  });

  it("vägrar när den lagrade pekaren är en annan version", async () => {
    await touchPreviewSessionAsync({
      chatId: "chat-strict",
      previewSessionId: "ps-strict",
      previewUrl: "https://preview-host.example.com/chat-strict",
      versionId: "version-other",
      tier2Provider: "preview_host",
    });

    const result = await tryPatchPreviewSession({
      chatId: "chat-strict",
      versionId: "version-next",
      targetFiles: [],
      changedFiles: { "app/page.tsx": "x" },
      expectedBaseVersionId: "version-base",
    });

    expect(result).toEqual({ ok: false, reason: "base_mismatch" });
    expect(patchPreviewHostSession).not.toHaveBeenCalled();
  });

  it("vägrar när sessionen saknar version helt — okänd mark är inte en träff", async () => {
    await touchPreviewSessionAsync({
      chatId: "chat-strict",
      previewSessionId: "ps-strict",
      previewUrl: "https://preview-host.example.com/chat-strict",
      versionId: "",
      tier2Provider: "preview_host",
    });

    const result = await tryPatchPreviewSession({
      chatId: "chat-strict",
      versionId: "version-next",
      targetFiles: [],
      changedFiles: { "app/page.tsx": "x" },
      expectedBaseVersionId: "version-base",
    });

    expect(result).toEqual({ ok: false, reason: "base_mismatch" });
    expect(patchPreviewHostSession).not.toHaveBeenCalled();
  });
});
