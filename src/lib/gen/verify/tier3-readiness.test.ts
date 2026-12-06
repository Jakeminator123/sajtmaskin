import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/config";
function setF2ProductPostcheck(value: boolean) {
  Object.defineProperty(FEATURES, "f2ProductPostcheck", { value, configurable: true });
}
import { productPostcheckLogMatchesCurrentFilesRevision } from "@/lib/db/services/version-errors";
import { interpretProductPostcheckLogs } from "./product-postcheck-verdict";

const getVersionFiles = vi.hoisted(() => vi.fn());
const detectIntegrationsFromVersionFiles = vi.hoisted(() => vi.fn());
const getStoredProjectEnvVarMap = vi.hoisted(() => vi.fn());
const loadPlaceholderKeySet = vi.hoisted(() => vi.fn());
const getEngineVersionErrorLogsForCategories = vi.hoisted(() => vi.fn());
const getRunningProductPostcheckClaimForVersion = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
const getChat = vi.hoisted(() => vi.fn());

vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles,
  isStoredCodeFileArray: (value: unknown) =>
    Array.isArray(value) &&
    value.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        typeof (entry as { path?: unknown }).path === "string" &&
        typeof (entry as { content?: unknown }).content === "string" &&
        (!("language" in entry) || typeof (entry as { language?: unknown }).language === "string"),
    )
      ? value
      : null,
}));
vi.mock("@/lib/gen/detect-integrations", () => ({ detectIntegrationsFromVersionFiles }));
vi.mock("@/lib/projects/project-env-vars", () => ({
  getStoredProjectEnvVarMap,
}));
vi.mock("@/lib/gen/preview/env-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gen/preview/env-local")>()),
  loadPlaceholderKeySet,
}));
vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: false }));
vi.mock("@/lib/db/services/version-errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/services/version-errors")>()),
  getEngineVersionErrorLogsForCategories,
}));
vi.mock("@/lib/db/services/product-postcheck-runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/services/product-postcheck-runs")>()),
  getRunningProductPostcheckClaimForVersion,
}));
vi.mock("@/lib/db/chat-repository-pg", () => ({ getVersionById, getChat }));

import {
  checkTier3ReadinessForVersion,
  deriveTier3BuildSpecForVersion,
  serverOwnedF3ReadinessParams,
} from "./tier3-readiness";
import type { ProductPostcheckPreviewProbe } from "./product-postcheck-preview-wait";

const clerkDetection = [
  {
    key: "clerk",
    provider: "clerk",
    name: "Clerk",
    intent: "auth",
    envVars: ["CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"],
    envEnforcement: {
      CLERK_SECRET_KEY: "build",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "build",
    },
  },
];

function readyPreview(versionId = "ver_f3", filesRevision = "rev_f3"): ProductPostcheckPreviewProbe {
  return {
    running: true,
    versionId,
    filesRevision,
    previewSessionId: "ps_1",
    lifecycleToken: "life_1",
    mutationRevision: 2,
    previewUrl: "http://127.0.0.1/",
    readinessState: "ready",
    httpReady: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getVersionFiles.mockResolvedValue([
    { path: "app/page.tsx", content: "export default function Page(){}" },
  ]);
  detectIntegrationsFromVersionFiles.mockReturnValue([]);
  getStoredProjectEnvVarMap.mockResolvedValue({});
  loadPlaceholderKeySet.mockReturnValue(new Set<string>());
  getEngineVersionErrorLogsForCategories.mockResolvedValue([
    {
      category: "product_postcheck.summary",
      meta: { verdict: "passed", productBlocked: false },
    },
  ]);
  getRunningProductPostcheckClaimForVersion.mockResolvedValue(null);
  getVersionById.mockResolvedValue({ id: "ver_f2", chat_id: "chat_1" });
});

describe("checkTier3ReadinessForVersion (L1)", () => {
  it("allows the F2 build, holds the demo-only F3, and releases a wired result or an explicitly requested demo", async () => {
    const messages = [{ role: "user", id: "u", content: "Show live stock prices." }, { role: "assistant", id: "a", content: "" }];
    getChat.mockResolvedValue({ messages });
    getVersionById.mockResolvedValue({ id: "v2", chat_id: "chat_1", message_id: "a" });
    const files = [
      { path: "lib/stocks.ts", language: "ts", content: "export const demoQuotes = [120];" },
      { path: "components/video.tsx", language: "tsx", content: '<iframe src="https://www.youtube.com/embed/sample" />' },
      { path: "lib/news.ts", language: "ts", content: 'export const loadNews = () => fetch("https://news.example/articles");' },
    ];
    const base = { versionId: "v2", chatId: "chat_1", projectId: null, orchestrationSnapshot: null, preloadedFiles: files };
    const fork = { ...base, versionId: "v3", parentVersionId: "v2", requireF2Parent: true };
    expect((await checkTier3ReadinessForVersion(base)).ready).toBe(true);
    expect(await checkTier3ReadinessForVersion(fork)).toMatchObject({ ready: false, reason: "market_data_demo_only" });
    expect((await checkTier3ReadinessForVersion({ ...fork, preloadedFiles: [...files,
      { path: "app/api/quotes/route.ts", language: "ts", content: "export const GET = () => fetch(process.env.FEED!);" }] })).ready).toBe(true);
    messages[0].content = "Visa endast demokurser.";
    expect((await checkTier3ReadinessForVersion(fork)).ready).toBe(true);
  });
  describe("server policy receipts across UI and F3 readiness", () => {
    const disabled = {
      category: "product_postcheck.summary",
      meta: { verdict: "allowed_skip", skippedReason: "feature_disabled", attestedFilesRevision: "rev_n" },
    };
    const blocker = {
      category: "product_postcheck.summary",
      meta: { verdict: "blocked", productBlocked: true, attestedFilesRevision: "rev_n" },
    };
    function exposeCurrentLogs(rows: Array<{ category: string; meta: Record<string, unknown> }>) {
      const visible = rows.filter(row => productPostcheckLogMatchesCurrentFilesRevision(row.meta, "rev_n"));
      getEngineVersionErrorLogsForCategories.mockResolvedValue(visible);
      return interpretProductPostcheckLogs(visible);
    }
    const readiness = () => checkTier3ReadinessForVersion({
      versionId: "ver_f3", chatId: "chat_1", parentVersionId: "ver_f2", requireF2Parent: true,
      orchestrationSnapshot: null, projectId: "proj_1",
    });
    afterEach(() => { setF2ProductPostcheck(true); });

    it("real OFF exposes the canonical skip to the UI and releases the parent F3 gate", async () => {
      setF2ProductPostcheck(false);
      expect(exposeCurrentLogs([disabled])).toBe("allowed_skip");
      expect(await readiness()).toMatchObject({ ready: true });
    });

    it("OFF->ON invalidates old feature_disabled proof for both UI and F3", async () => {
      setF2ProductPostcheck(false);
      expect(exposeCurrentLogs([disabled])).toBe("allowed_skip");
      setF2ProductPostcheck(true);
      expect(exposeCurrentLogs([disabled])).toBe("pending");
      expect(await readiness()).toMatchObject({ ready: false, reason: "product_postcheck_pending" });
    });

    it("a client-selected filesRevision cannot hide a current blocker after flag ON", async () => {
      setF2ProductPostcheck(true);
      const forged = { category: disabled.category, meta: { verdict: "allowed_skip", skippedReason: "feature_disabled", filesRevision: "forged_newer" } };
      expect(exposeCurrentLogs([disabled, forged, blocker])).toBe("blocked");
      expect(await readiness()).toMatchObject({ ready: false, reason: "product_postcheck_blocked" });
    });

    it("an active claim holds F3 even while an OFF receipt remains visible", async () => {
      setF2ProductPostcheck(false);
      exposeCurrentLogs([disabled]);
      getRunningProductPostcheckClaimForVersion.mockResolvedValue({ status: "running" });
      expect(await readiness()).toMatchObject({ ready: false, reason: "product_postcheck_pending" });
    });
  });

  it("holds a proven Clerk to Auth0 migration before a cached passed postcheck can release", async () => {
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_1",
      orchestrationSnapshot: null,
      projectId: "proj_1",
      pendingApprovedProviderKeys: ["auth0"],
      preloadedFiles: [
        {
          path: "middleware.ts",
          content: 'import { clerkMiddleware } from "@clerk/nextjs/server"; // older bytes',
          language: "ts",
        },
        {
          path: "components/auth-buttons.tsx",
          content: "export function AuthButtons(){ return null; }",
          language: "tsx",
        },
        {
          path: "components/clerk-provider-shell.tsx",
          content: "export function ClerkProviderShell(){ return null; }",
          language: "tsx",
        },
        {
          path: "package.json",
          content: JSON.stringify({ dependencies: { "@clerk/nextjs": "^6.0.0" } }),
          language: "json",
        },
      ],
    });

    expect(result).toEqual({
      ready: false,
      ok: false,
      reason: "integration_migration_required",
      retryable: false,
    });
    expect(getEngineVersionErrorLogsForCategories).toHaveBeenCalledWith(
      "ver_1",
      ["product_postcheck.summary", "product_postcheck.skipped"],
    );
    expect(getStoredProjectEnvVarMap).not.toHaveBeenCalled();
  });

  it("projects file-detected Auth0 into a Tier3 build requirement", async () => {
    detectIntegrationsFromVersionFiles.mockReturnValue([
      {
        key: "auth0",
        provider: "auth0",
        name: "Auth0",
        intent: "env_vars",
        envVars: ["AUTH0_SECRET", "AUTH0_CLIENT_ID"],
        status: "detected",
      },
    ]);

    const spec = await deriveTier3BuildSpecForVersion("ver_1", [], {
      preloadedFiles: [
        {
          path: "lib/auth0.ts",
          content: 'import { Auth0Client } from "@auth0/nextjs-auth0/server";',
          language: "typescript",
        },
      ],
    });

    expect(spec?.requirements).toContainEqual(
      expect.objectContaining({
        key: "auth0",
        provider: "auth0",
        placeholderOkEnvKeys: expect.arrayContaining(["AUTH0_SECRET"]),
        warnOnlyEnvKeys: expect.arrayContaining(["AUTH0_CLIENT_ID"]),
      }),
    );
  });

  it("saknad F2-parent är never ready", async () => {
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_f3",
      chatId: "chat_1",
      parentVersionId: null,
      requireF2Parent: true,
      orchestrationSnapshot: null,
      projectId: "proj_1",
    });
    expect(result).toEqual({
      ready: false,
      ok: false,
      reason: "f3_parent_version_missing",
      retryable: false,
    });
    expect(getEngineVersionErrorLogsForCategories).not.toHaveBeenCalled();
    expect(getRunningProductPostcheckClaimForVersion).not.toHaveBeenCalled();
  });

  it("DB-fel vid parent-läsning är readiness_unavailable + retry", async () => {
    getVersionById.mockRejectedValue(new Error("db down"));
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_f3",
      chatId: "chat_1",
      parentVersionId: "ver_f2",
      requireF2Parent: true,
      orchestrationSnapshot: null,
      projectId: "proj_1",
    });
    expect(result).toEqual({
      ready: false,
      ok: false,
      reason: "readiness_unavailable",
      retryable: true,
    });
  });

  it("pending/indeterminate postcheck-dom släpper inte och är retrybar", async () => {
    getEngineVersionErrorLogsForCategories.mockResolvedValue([]);
    const pending = await checkTier3ReadinessForVersion({
      versionId: "ver_1",
      orchestrationSnapshot: null,
      projectId: "proj_1",
    });
    expect(pending).toMatchObject({
      ready: false,
      reason: "product_postcheck_pending",
      verdict: "pending",
      retryable: true,
    });

    getEngineVersionErrorLogsForCategories.mockRejectedValue(new Error("db down"));
    const indeterminate = await checkTier3ReadinessForVersion({
      versionId: "ver_1",
      orchestrationSnapshot: null,
      projectId: "proj_1",
    });
    expect(indeterminate).toMatchObject({
      ready: false,
      reason: "product_postcheck_indeterminate",
      verdict: "indeterminate",
      retryable: true,
    });
  });

  it("L6 running-claim håller F3 som pending även när äldre passed-summary finns", async () => {
    getRunningProductPostcheckClaimForVersion.mockResolvedValue({
      status: "running",
      runId: "run_live",
    });
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_1",
      orchestrationSnapshot: null,
      projectId: "proj_1",
    });
    expect(result).toMatchObject({
      ready: false,
      reason: "product_postcheck_pending",
      verdict: "pending",
      retryable: true,
    });
    expect(getEngineVersionErrorLogsForCategories).not.toHaveBeenCalled();
  });

  it("DB-fel i env-läsning är never ready + retry", async () => {
    detectIntegrationsFromVersionFiles.mockReturnValue(clerkDetection);
    getStoredProjectEnvVarMap.mockRejectedValue(new Error("env db down"));
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_1",
      orchestrationSnapshot: null,
      projectId: "proj_1",
    });
    expect(result).toEqual({
      ready: false,
      ok: false,
      reason: "readiness_unavailable",
      retryable: true,
    });
  });

  it("L7: passed + ofullständig preview-tupel släpper inte", async () => {
    getVersionFiles.mockRejectedValue(new Error("version storage unavailable"));
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_f3",
      filesRevision: "rev_f3",
      previewIdentity: {
        ...readyPreview(),
        readinessState: "starting",
        httpReady: false,
      },
      orchestrationSnapshot: null,
      projectId: null,
    });
    expect(result).toEqual({
      ready: false,
      ok: false,
      reason: "preview_not_ready",
      retryable: true,
    });
    expect(getVersionFiles).not.toHaveBeenCalled();
  });

  it("(f) passed + ready L7-preview + env ok → ready", async () => {
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_f3",
      filesRevision: "rev_f3",
      previewIdentity: readyPreview(),
      orchestrationSnapshot: null,
      projectId: null,
    });
    expect(result.ready).toBe(true);
    expect(result.ok).toBe(true);
  });

  it("(g) route och server-verify ger identiskt svar för samma input", async () => {
    const shared = {
      versionId: "ver_f3",
      chatId: "chat_1",
      parentVersionId: "ver_f2",
      filesRevision: "rev_f3",
      preloadedFiles: [
        { path: "app/page.tsx", content: "export default function Page(){}", language: "tsx" },
      ],
      orchestrationSnapshot: { selectedDossierIds: ["clerk-auth"] },
      projectId: "proj_1",
    };
    const routeParams = serverOwnedF3ReadinessParams(shared);
    const serverParams = serverOwnedF3ReadinessParams(shared);
    expect(routeParams).toEqual(serverParams);

    const [routeResult, serverResult] = await Promise.all([
      checkTier3ReadinessForVersion(routeParams),
      checkTier3ReadinessForVersion(serverParams),
    ]);
    expect(routeResult).toEqual(serverResult);
    expect(routeResult.ready).toBe(true);
  });

  it("allowed_skip kräver inte live preview-tupel", async () => {
    getEngineVersionErrorLogsForCategories.mockResolvedValue([
      {
        category: "product_postcheck.summary",
        meta: { verdict: "allowed_skip" },
      },
    ]);
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_f3",
      filesRevision: "rev_f3",
      previewIdentity: {
        ...readyPreview(),
        running: false,
        readinessState: "starting",
        httpReady: false,
      },
      orchestrationSnapshot: null,
      projectId: null,
    });
    expect(result.ready).toBe(true);
  });

  it("treats one malformed preloaded file as an unavailable atomic set", async () => {
    const malformed = [
      { path: "app/page.tsx", content: "export default null" },
      { path: "app/route.ts", content: 42 },
    ] as never;

    await expect(
      deriveTier3BuildSpecForVersion("ver_malformed", [], { preloadedFiles: malformed }),
    ).resolves.toBeNull();
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_malformed",
      preloadedFiles: malformed,
      orchestrationSnapshot: null,
      projectId: "proj_1",
    });

    expect(result).toEqual({
      ready: false,
      ok: false,
      reason: "version_files_unavailable",
      retryable: true,
    });
    expect(detectIntegrationsFromVersionFiles).not.toHaveBeenCalled();
    expect(getStoredProjectEnvVarMap).not.toHaveBeenCalled();
  });

  it("keeps proven Postgres while pending Upstash maps to its canonical analytics dossier", async () => {
    getStoredProjectEnvVarMap.mockResolvedValue({
      DATABASE_URL: "postgres://example",
      UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "token",
    });
    const result = await checkTier3ReadinessForVersion({
      versionId: "ver_postgres_upstash",
      orchestrationSnapshot: {
        contractIntegrations: [
          {
            kind: "database",
            providerKey: "postgres",
            dossierCapability: "database",
            selectionSource: "explicit",
            provider: "Postgres",
            name: "Postgres",
            reason: "Explicit database contract",
            status: "chosen",
          },
        ],
      },
      pendingApprovedProviderKeys: ["upstash"],
      preloadedFiles: [
        {
          path: "package.json",
          content: JSON.stringify({ dependencies: { pg: "^8.0.0" } }),
          language: "json",
        },
        {
          path: "lib/db.ts",
          content: 'import { Pool } from "pg"; export const db = new Pool();',
          language: "ts",
        },
      ],
      projectId: "proj_1",
    });

    expect(result.ready).toBe(true);
    expect(result).toMatchObject({
      spec: {
        requirements: [
          expect.objectContaining({
            key: "upstash",
            featureRuntimeEnvKeys: expect.arrayContaining([
              "UPSTASH_REDIS_REST_URL",
              "UPSTASH_REDIS_REST_TOKEN",
            ]),
          }),
        ],
      },
    });
  });
});
