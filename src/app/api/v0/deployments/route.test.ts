import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());
const deploymentRows = vi.hoisted(() =>
  vi.fn(async (): Promise<Array<Record<string, unknown>>> => []),
);
const getVersionFiles = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const getAppProjectByIdForRequest = vi.hoisted(() => vi.fn());
const getStoredProjectEnvVarMap = vi.hoisted(() => vi.fn());
const readAllowPlaceholdersInF3 = vi.hoisted(() => vi.fn());
const prepareCredits = vi.hoisted(() => vi.fn());
const createDeploymentRecord = vi.hoisted(() => vi.fn());
const updateDeploymentStatus = vi.hoisted(() => vi.fn());
// #519 bugbot (review round 3): the route no longer calls the granular
// `getLinkedDomainForChat`/`getLinkedDomainProjectIdForChat`/
// `getLatestVercelProjectIdForChat` directly — it calls the ONE canonical
// resolver (POST) / the ONE shared generic-order helper (GET) so domain and
// project-id can never diverge again. Mocked at THAT boundary; the
// resolver's own internal priority logic is covered separately in
// `src/lib/deployment.test.ts`.
const resolveCanonicalVercelProjectForDomain = vi.hoisted(() => vi.fn());
const resolveLatestOrCachedVercelProjectId = vi.hoisted(() => vi.fn());
const setLatestDeploymentLiveUrlForChat = vi.hoisted(() => vi.fn());
const getLatestReadyDeploymentIdentityForChat = vi.hoisted(() => vi.fn());
const proveCanonicalHttps = vi.hoisted(() => vi.fn());
const createVercelDeployment = vi.hoisted(() => vi.fn());
const getVercelDeployment = vi.hoisted(() => vi.fn());
const getVercelProjectProductionIdentity = vi.hoisted(() => vi.fn());
const ensureVercelProjectDomain = vi.hoisted(() => vi.fn());
const ensureVercelProject = vi.hoisted(() => vi.fn());
const checkVercelProjectDomain = vi.hoisted(() => vi.fn());
const ensureProjectPublishedIdentity = vi.hoisted(() => vi.fn());
const getProjectById = vi.hoisted(() => vi.fn());
const getProjectData = vi.hoisted(() => vi.fn());
const setProjectVercelLink = vi.hoisted(() => vi.fn());
const markProjectBrandedDomainVerified = vi.hoisted(() => vi.fn());
const clearProjectBrandedDomainVerification = vi.hoisted(() => vi.fn());
const clearProjectCustomDomainVerification = vi.hoisted(() => vi.fn());
const touchProjectBrandedDomainCheckedAt = vi.hoisted(() => vi.fn());
const syncEnvVarsToVercelProject = vi.hoisted(() =>
  vi.fn(async () => ({ synced: 0, errors: [] as string[] })),
);

vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: deploymentRows,
        }),
      }),
    }),
  },
  dbConfigured: false,
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

vi.mock("@/lib/bot-protection", () => ({
  requireNotBot: () => null,
}));

vi.mock("@/lib/credits/server", () => ({
  prepareCredits,
}));

vi.mock("@/lib/deployment", () => ({
  createDeploymentRecord,
  updateDeploymentStatus,
  resolveCanonicalVercelProjectForDomain,
  resolveLatestOrCachedVercelProjectId,
  setLatestDeploymentLiveUrlForChat,
  getLatestReadyDeploymentIdentityForChat,
}));

vi.mock("@/lib/deploy/canonical-https-proof", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/deploy/canonical-https-proof")>()),
  proveCanonicalHttps,
}));

vi.mock("@/lib/vercel/vercel-deploy", () => ({
  createVercelDeployment,
  getVercelDeployment,
  getVercelProjectProductionIdentity,
  mapVercelReadyStateToStatus: vi.fn(() => ({ status: "ready" })),
  buildGeneratedVercelProjectName: (name: string) => name,
  sanitizeVercelProjectName: (name: string) => name,
  ensureVercelProjectDomain,
  ensureVercelProject,
  checkVercelProjectDomain,
  syncEnvVarsToVercelProject,
  toVercelFilesFromTextFiles: (files: Array<{ name: string; content: string }>) => files,
}));

vi.mock("@/lib/db/services/projects", () => ({
  clearProjectBrandedDomainVerification,
  clearProjectCustomDomainVerification,
  ensureProjectPublishedIdentity,
  getProjectById,
  getProjectData,
  markProjectBrandedDomainVerified,
  setProjectVercelLink,
  touchProjectBrandedDomainCheckedAt,
}));

vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles,
  getVersionFilesSnapshot,
}));

// BB#deploy2: routen loggar deploy-fel när dess statusskrivningar vinner
// error-övergången. Mockad så tester aldrig rör bus/RAG-sidoeffekter.
const logDeployError = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/deploy/deploy-error-log", () => ({
  logDeployError,
}));

vi.mock("@/lib/tenant", () => ({
  getAppProjectByIdForRequest,
  getEngineVersionForChatByIdForRequest,
  getChatByIdForRequest: vi.fn(),
  getChatByV0ChatIdForRequest: vi.fn(),
  getEngineChatByIdForRequest,
}));

vi.mock("@/lib/projects/project-env-vars", () => ({
  getStoredProjectEnvVarMap,
  readAllowPlaceholdersInF3,
}));

// F2-advisory-lås (SM-083): deploy-POST läser versionens senaste gate-verdikt
// ur `engine_version_error_logs`. Default = inga rader (ingen advisory) så
// övriga tester är opåverkade; fail-closed-testet låter läsningen kasta.
const getEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn(async () => []));
vi.mock("@/lib/db/services/version-errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/services/version-errors")>()),
  getEngineVersionErrorLogs,
  createEngineVersionErrorLogs,
}));

const { GET, POST } = await import("./route");
const { DeploymentInProgressError } = await import("@/lib/deploy/deployment-in-progress");
const {
  CANONICAL_HTTPS_PROOF_KIND,
  sealCanonicalHttpsProof,
} = await import("@/lib/deploy/canonical-https-proof");

describe("POST /api/v0/deployments", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv(
      "SAJTMASKIN_BRANDED_PILOT_ALLOWLIST",
      JSON.stringify([{ projectId: "proj_1", versionId: "ver_1", filesRevision: "revision_1" }]),
    );
    prepareCredits.mockImplementation(() => {
      throw new Error("prepareCredits should not run for precheckOnly tests");
    });
    getStoredProjectEnvVarMap.mockResolvedValue({});
    readAllowPlaceholdersInF3.mockResolvedValue(false);
    syncEnvVarsToVercelProject.mockResolvedValue({ synced: 0, errors: [] });
    // BB#deploy2: updateDeploymentStatus returnerar transition-info; default =
    // ingen error-övergång (tester som testar transitionen overridar själva).
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });
    // Default: ingen domän kopplad (dagens beteende) → projektnamn-låset
    // (A2) släpper alltid igenom om inte ett test explicit kopplar en domän.
    // Mirrors the resolver's OWN default fallthrough (no fresher deployment
    // override known) so tests that only set `vercel_project_id` on the
    // owned/app project — without overriding the resolver mock — keep
    // resolving to that cached id, exactly like before this refactor.
    resolveCanonicalVercelProjectForDomain.mockImplementation(
      async (_chatId: string, owned?: { vercel_project_id?: string | null }) => ({
        domain: null,
        source: "none" as const,
        projectId: owned?.vercel_project_id?.trim() || null,
      }),
    );
    resolveLatestOrCachedVercelProjectId.mockImplementation(
      async (_chatId: string, cache?: string | null) => cache?.trim() || null,
    );
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_1", name: "Demo" });
    getProjectData.mockResolvedValue(null);
    getProjectById.mockResolvedValue(null);
    setProjectVercelLink.mockResolvedValue(null);
    ensureProjectPublishedIdentity.mockResolvedValue({
      publishedSlug: "demo",
      brandedDomain: null,
      brandedDomainVerifiedAt: null,
      customDomain: null,
      customDomainVerifiedAt: null,
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: null,
      productionAliasStatus: "missing",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue(null);
    getVercelProjectProductionIdentity.mockResolvedValue(null);
    proveCanonicalHttps.mockResolvedValue({
      status: "not_ready",
      verdict: "invalid",
      reason: "https_not_ready",
    });
    checkVercelProjectDomain.mockResolvedValue(true);
    markProjectBrandedDomainVerified.mockResolvedValue({ id: "proj_1" });
    touchProjectBrandedDomainCheckedAt.mockResolvedValue(undefined);
    ensureVercelProjectDomain.mockResolvedValue({ name: "demo.sites.example", verified: true });
    // Tenant-scoped resolver: version + owned engine chat resolve together.
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: { id: "ver_1", chat_id: "chat_1", files_revision: "revision_1" },
    });
    getEngineChatByIdForRequest.mockResolvedValue(null);
    deploymentRows.mockResolvedValue([]);
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
    ]);
    // H01: by default the files snapshot is the SAME row the release gate read
    // (no in-place save between the two reads), so its revision and lifecycle
    // fields match the gated row. Tests that simulate an in-place save
    // override this mock with a different revision/state.
    getVersionFilesSnapshot.mockImplementation(async (versionId: string) => {
      const gated = (await getEngineVersionForChatByIdForRequest.mock.results.at(-1)?.value)
        ?.version;
      return {
        files: await getVersionFiles(versionId),
        filesJson: "[]",
        filesRevision: gated?.files_revision ?? null,
        lifecycleStage: gated?.lifecycle_stage === "integrations" ? "integrations" : "design",
        verificationState: gated?.verification_state ?? "pending",
        releaseState: gated?.release_state ?? "draft",
        parentVersionId: null,
      };
    });
    getEngineVersionErrorLogs.mockResolvedValue([]);
  });

  it.each([false, true])(
    "package-tree block is structured and non-ready in precheck (fallback=%s)",
    async (fallback) => {
      if (fallback) {
        getEngineVersionErrorLogs.mockResolvedValue([
          {
            category: "preview:install-peer-fallback",
            meta: { usedFallback: true, filesRevision: "revision_1" },
          },
        ]);
      } else {
        getVersionFiles.mockResolvedValue([
          {
            path: "package.json",
            content: JSON.stringify({
              dependencies: { next: "14.2.25", react: "^19" },
            }),
          },
        ]);
      }
      const res = await POST(
        new Request("http://localhost/api/v0/deployments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly: true }),
        }),
      );
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.packageTreeGate).toMatchObject({
        allowed: false,
        code: fallback ? "DEPLOY_INSTALL_PEER_FALLBACK" : "DEPLOY_PACKAGE_TREE_ERESOLVE",
      });
      expect(json.deployReadiness.ready).toBe(false);
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])("blocks unresolved cross-contract peers before provider/credit commit (precheck=%s)", async (precheckOnly) => {
    const commit = vi.fn();
    if (!precheckOnly) prepareCredits.mockResolvedValue({ ok: true, commit, refund: vi.fn() });
    getVersionFiles.mockResolvedValue([{ path: "package.json", content: JSON.stringify({ dependencies: { next: "^13.0.0", react: "18.0.0" } }) }]);
    const res = await POST(new Request("http://localhost/api/v0/deployments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly }),
    }));
    const json = await res.json();
    expect(res.status).toBe(precheckOnly ? 200 : 409);
    if (precheckOnly) {
      expect(json.deployReadiness.ready).toBe(false);
      expect(json.packageTreeGate.conflict.code).toBe("next_react_peer_resolution_required");
    } else {
      expect(json.code).toBe("DEPLOY_PACKAGE_TREE_ERESOLVE");
    }
    if (precheckOnly) expect(prepareCredits).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });

  it("precheckOnly returns 200 with deployReadiness without calling credits", async () => {
    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      precheckOnly?: boolean;
      deployReadiness?: { ready: boolean; missingEnv: string[] };
      fileCount?: number;
    };
    expect(json.precheckOnly).toBe(true);
    expect(json.fileCount).toBe(1);
    expect(json.deployReadiness?.ready).toBe(true);
    expect(json.deployReadiness?.missingEnv).toEqual([]);
  });
  it.each(["pnpm-lock.yaml", "yarn.lock"])("honors %s peer evidence when deploy preserves the original tree", async (path) => {
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: JSON.stringify({ dependencies: { next: "^13.0.0", react: "18.0.0" } }) },
      { path, content: path.startsWith("pnpm") ? "lockfileVersion: 9.0\nimporters:\n  .:\n    dependencies:\n      next:\n        specifier: ^13.0.0\n        version: 13.0.0(react@18.0.0)\n      react:\n        specifier: 18.0.0\n        version: 18.0.0\n" : '"next@^13.0.0":\n  version "13.0.0"\nreact@18.0.0:\n  version "18.0.0"\n' },
    ]);
    const response = await POST(new Request("http://localhost/api/v0/deployments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly: true, skipAutoFix: true }),
    }));
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.packageTreeGate).toEqual({ allowed: true });
    expect(data.deployReadiness.ready).toBe(true);
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });
  it("does not reuse pnpm evidence after default pre-deploy fixes deliberately remove that lock", async () => {
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: JSON.stringify({ dependencies: { next: "^13.0.0", react: "18.0.0" } }) },
      { path: "pnpm-lock.yaml", content: "specifiers:\n  next: ^13.0.0\n  react: 18.0.0\ndependencies:\n  next: 13.0.0\n  react: 18.0.0\n" },
    ]);
    const response = await POST(new Request("http://localhost/api/v0/deployments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly: true }),
    }));
    const data = await response.json();
    expect(data.fixesApplied).toContain("Removed lockfiles to prefer npm: pnpm-lock.yaml");
    expect(data.packageTreeGate.conflict.code).toBe("next_react_peer_resolution_required");
    expect(data.deployReadiness.ready).toBe(false);
  });

  it.each([true, false])("does not trust a stale pnpm specifier in a preserved deploy tree (precheck=%s)", async (precheckOnly) => {
    const commit = vi.fn();
    if (!precheckOnly) prepareCredits.mockResolvedValue({ ok: true, commit, refund: vi.fn() });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: JSON.stringify({ dependencies: { next: "^13.0.0", react: "18.0.0" } }) },
      { path: "pnpm-lock.yaml", content: "importers:\n  .:\n    dependencies:\n      next:\n        specifier: 13.0.0\n        version: 13.0.0\n      react:\n        specifier: 18.0.0\n        version: 18.0.0\n" },
    ]);
    const response = await POST(new Request("http://localhost/api/v0/deployments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly, skipAutoFix: true }),
    }));
    const data = await response.json();
    expect(response.status).toBe(precheckOnly ? 200 : 409);
    if (precheckOnly) {
      expect(data.deployReadiness.ready).toBe(false);
      expect(data.packageTreeGate.conflict.code).toBe("next_react_peer_resolution_required");
      expect(prepareCredits).not.toHaveBeenCalled();
    } else expect(data.code).toBe("DEPLOY_PACKAGE_TREE_ERESOLVE");
    expect(commit).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });
  it.each([true, false])("holds an unlocked open-ended Next range before credit commit or provider call (precheck=%s)", async (precheckOnly) => {
    const commit = vi.fn();
    if (!precheckOnly) prepareCredits.mockResolvedValue({ ok: true, commit, refund: vi.fn() });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: JSON.stringify({ dependencies: { next: ">=14", react: "17.0.2" } }) },
    ]);
    const response = await POST(new Request("http://localhost/api/v0/deployments", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly, skipAutoFix: true }),
    }));
    const data = await response.json();
    expect(response.status).toBe(precheckOnly ? 200 : 409);
    if (precheckOnly) {
      expect(data.deployReadiness.ready).toBe(false);
      expect(data.packageTreeGate.conflict.code).toBe("next_react_peer_resolution_required");
      expect(prepareCredits).not.toHaveBeenCalled();
    } else expect(data.code).toBe("DEPLOY_PACKAGE_TREE_ERESOLVE");
    expect(commit).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });
  it.each([true, false])("blocks native aliases and the effective npm shrinkwrap before credit commit/provider (precheck=%s)", async (precheckOnly) => {
    const commit = vi.fn();
    if (!precheckOnly) prepareCredits.mockResolvedValue({ ok: true, commit, refund: vi.fn() });
    const lock = (next: string) => JSON.stringify({ packages: { "node_modules/next": { version: next }, "node_modules/react": { version: "19.0.0" } } });
    for (const files of [
      [{ path: "package.json", content: JSON.stringify({ dependencies: { next: "npm:next@14.2.25", react: "npm:react@19.0.0" } }) }],
      [
        { path: "package.json", content: JSON.stringify({ dependencies: { next: ">=14 <16", react: "^19" } }) },
        { path: "package-lock.json", content: lock("15.5.4") },
        { path: "npm-shrinkwrap.json", content: lock("14.2.25") },
      ],
    ]) {
      getVersionFiles.mockResolvedValue(files);
      const response = await POST(new Request("http://localhost/api/v0/deployments", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly }),
      }));
      const data = await response.json();
      expect(response.status).toBe(precheckOnly ? 200 : 409);
      if (precheckOnly) {
        expect(data.deployReadiness.ready).toBe(false);
        expect(data.packageTreeGate.conflict.code).toBe("next_react_peer_eresolve");
      } else expect(data.code).toBe("DEPLOY_PACKAGE_TREE_ERESOLVE");
    }
    expect(commit).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });

  it("precheckOnly surfaces placeholder-covered Stripe env as warning, not blocker", async () => {
    // STRIPE_SECRET_KEY is in `41-tier3-stub-placeholders.env.txt`, so it
    // counts as `placeholderCoveredKeys` rather than `missingEnvKeys`. The
    // deploy gate (matching the F3 readiness gate) treats placeholder-covered
    // keys as warnings — the deploy can still proceed and Vercel gets the
    // user-stored value (or none, surfaced via the warning).
    getVersionFiles.mockResolvedValue([
      {
        path: "lib/pay.ts",
        content:
          'import Stripe from "stripe";\nexport const x = new Stripe(process.env.STRIPE_SECRET_KEY!);\n',
      },
    ]);

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      deployReadiness?: {
        ready: boolean;
        missingEnv: string[];
        warnings: string[];
      };
    };
    expect(json.deployReadiness?.ready).toBe(true);
    expect(json.deployReadiness?.missingEnv).not.toContain("STRIPE_SECRET_KEY");
    expect(json.deployReadiness?.warnings.some((w) => w.includes("STRIPE_SECRET_KEY"))).toBe(true);
  });

  // BUG-fix: deploy must align with the readiness route's F2/F3 env logic.
  // Previously `resolveEnvRequirementsFromVersionFiles` was called WITHOUT
  // `lifecycleStage`/`selectedDossiers` in the deploy route, so every version
  // was evaluated with F2 (`design`) logic — an F3 (`integrations`) version's
  // tier-3-stub-covered key (e.g. Stripe) was silently treated as merely
  // "placeholder covered" (warning) instead of genuinely missing (blocker),
  // even though the readiness route already blocked the same version.
  it("precheckOnly lets a tier-3 placeholder-covered key deploy in F3 (placeholders alltid tillåtna, 2026-07-22)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: { id: "ver_1", chat_id: "chat_1", lifecycle_stage: "integrations" },
    });
    getVersionFiles.mockResolvedValue([
      {
        path: "lib/pay.ts",
        content:
          'import Stripe from "stripe";\nexport const x = new Stripe(process.env.STRIPE_SECRET_KEY!);\n',
      },
    ]);

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      deployReadiness?: { ready: boolean; missingEnv: string[] };
    };
    // Ägarbeslut 2026-07-22: placeholder-täckta build-nycklar blockerar inte
    // längre F3-deploy — sajten publiceras i demoläge och nyckeln fylls i via
    // Byggblock (samma beteende som F2-warning-vägen i testet ovan).
    expect(json.deployReadiness?.ready).toBe(true);
    expect(json.deployReadiness?.missingEnv ?? []).not.toContain("STRIPE_SECRET_KEY");
  });

  // Product decision: placeholder-covered / feature-runtime env keys must
  // NEVER hard-block deploy (demo sites with an info sign stay publishable).
  // They now also carry a structured, per-key warning naming the degraded
  // integration instead of only a flat joined string.
  it("precheckOnly surfaces a structured envWarnings entry naming the degraded integration", async () => {
    getVersionFiles.mockResolvedValue([
      {
        path: "lib/pay.ts",
        content:
          'import Stripe from "stripe";\nexport const x = new Stripe(process.env.STRIPE_SECRET_KEY!);\n',
      },
    ]);

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      deployReadiness?: { ready: boolean };
      envWarnings?: Array<{ key: string; integration: string; reason: string; message: string }>;
    };
    expect(json.deployReadiness?.ready).toBe(true);
    expect(json.envWarnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "STRIPE_SECRET_KEY",
          integration: "Stripe",
          reason: "placeholder",
        }),
      ]),
    );
  });

  it.each([true, false])("holds unresolved React specs and invalid effective pnpm schemas before provider/credit commit (precheck=%s)", async (precheckOnly) => {
    const commit = vi.fn();
    if (!precheckOnly) prepareCredits.mockResolvedValue({ ok: true, commit, refund: vi.fn() });
    for (const invalidSchema of [false, true]) {
      getVersionFiles.mockResolvedValue(invalidSchema ? [
        { path: "package.json", content: JSON.stringify({ packageManager: "pnpm@10.28.1", dependencies: { next: "^13.0.0", react: "18.0.0" } }) },
        { path: "pnpm-lock.yaml", content: "lockfileVersion: '999.0'\nimporters:\n  .:\n    dependencies:\n      next:\n        specifier: ^13.0.0\n        version: 13.0.0\n      react:\n        specifier: 18.0.0\n        version: 18.0.0\n" },
      ] : [
        { path: "package.json", content: JSON.stringify({ dependencies: { next: "14.2.25", react: "https://registry.npmjs.org/react/-/react-19.0.0.tgz" } }) },
      ]);
      const response = await POST(new Request("http://localhost/api/v0/deployments", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly, skipAutoFix: invalidSchema }),
      }));
      const data = await response.json();
      if (precheckOnly) {
        expect(data.deployReadiness.ready).toBe(false);
        expect(data.packageTreeGate.conflict.code).toBe("next_react_peer_resolution_required");
        expect(prepareCredits).not.toHaveBeenCalled();
      } else expect(data.code).toBe("DEPLOY_PACKAGE_TREE_ERESOLVE");
    }
    expect(commit).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });

  it("precheckOnly runs auto-fix by default (K-007): removes pnpm-lock, no skip message in fixesApplied", async () => {
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "pnpm-lock.yaml", content: "lockfile:\n" },
    ]);

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      precheckOnly?: boolean;
      fixesApplied?: string[];
      fileCount?: number;
    };
    expect(json.precheckOnly).toBe(true);
    expect(json.fileCount).toBe(1);
    expect(json.fixesApplied?.some((f) => /Removed lockfiles|pnpm/i.test(f))).toBe(true);
    expect(json.fixesApplied?.some((f) => /skip|hoppats|skipped/i.test(f))).toBe(false);
  });

  it("precheckOnly with skipAutoFix skips applyPreDeployFixes and records skip in fixesApplied", async () => {
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "pnpm-lock.yaml", content: "lockfile: ignored when skip\n" },
    ]);

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
        skipAutoFix: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      precheckOnly?: boolean;
      fixesApplied?: string[];
      fileCount?: number;
    };
    expect(json.precheckOnly).toBe(true);
    expect(json.fileCount).toBe(2);
    expect(json.fixesApplied?.some((f) => /skip|hoppats|skipped/i.test(f))).toBe(true);
  });

  it("precheckOnly lists package.json in deployReadiness.invalidFiles when JSON is invalid", async () => {
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: "{ not valid package json" },
    ]);

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      deployReadiness?: { ready: boolean; invalidFiles?: string[]; warnings?: string[] };
    };
    expect(json.deployReadiness?.invalidFiles).toEqual(["package.json"]);
    expect(json.deployReadiness?.warnings?.some((w) => w.includes("package.json"))).toBe(true);
  });

  // Pengaväg (Codex P1 på PR #391): refunden får ALDRIG hoppas över för att en
  // best-effort status-/telemetri-skrivning kastar i deploy-catch:en. Charge
  // lyckas → Vercel-anropet fejlar (aldrig live) → status-skrivningen fejlar
  // OCKSÅ → refunden ska ändå köras.
  it("refunds the pre-deploy charge even when the error-status write rejects (Codex P1)", async () => {
    const commit = vi.fn(async () => undefined);
    const refund = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockRejectedValue(new Error("Vercel exploded"));
    updateDeploymentStatus.mockRejectedValue(new Error("status write failed"));

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(commit).toHaveBeenCalledTimes(1);
    // Kärnan i P1: refund körs trots att updateDeploymentStatus rejectar.
    expect(refund).toHaveBeenCalledTimes(1);
    expect(setProjectVercelLink).not.toHaveBeenCalled();
  });

  // F-11 (bugglistan 2026-12-14), G10: debiteringen saknade nyckel och en
  // återbetalning som kastade loggades bara och försvann.
  describe("deploy credit refund (F-11)", () => {
    const deployRequest = () => new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
    });

    it("keys the charge on the deployment row", async () => {
      const commit = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund: vi.fn(async () => undefined) }));
      createDeploymentRecord.mockResolvedValue("dep_keyed");
      createVercelDeployment.mockRejectedValue(new Error("Vercel exploded"));

      await POST(deployRequest());
      expect(commit).toHaveBeenCalledExactlyOnceWith({
        rejectIfNegative: true,
        idempotencyKey: "deploy:dep_keyed",
      });
    });

    it("retries a refund that failed once, without an alarm", async () => {
      const alarm = vi.spyOn(console, "error").mockImplementation(() => {});
      const refund = vi.fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error("db blip"))
        .mockResolvedValueOnce(undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit: vi.fn(async () => undefined), refund }));
      createDeploymentRecord.mockResolvedValue("dep_retry");
      createVercelDeployment.mockRejectedValue(new Error("Vercel exploded"));

      await POST(deployRequest());
      expect(refund).toHaveBeenCalledTimes(2);
      expect(alarm).not.toHaveBeenCalledWith("[credits] deploy_refund_failed", expect.anything(), expect.anything());
      expect(createEngineVersionErrorLogs).not.toHaveBeenCalled();
      alarm.mockRestore();
    });

    it("alarms and leaves a version log for manual correction when the refund keeps failing", async () => {
      const alarm = vi.spyOn(console, "error").mockImplementation(() => {});
      const refund = vi.fn(async () => { throw new Error("db down"); });
      prepareCredits.mockImplementation(async () => ({
        ok: true, commit: vi.fn(async () => undefined), refund, cost: 30, user: { id: "user_1" },
      }));
      createDeploymentRecord.mockResolvedValue("dep_stuck");
      createVercelDeployment.mockRejectedValue(new Error("Vercel exploded"));

      const res = await POST(deployRequest());
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(refund).toHaveBeenCalledTimes(2);
      expect(alarm).toHaveBeenCalledWith(
        "[credits] deploy_refund_failed",
        { deploymentId: "dep_stuck", chatId: "chat_1", credits: 30, idempotencyKey: "deploy:dep_stuck" },
        expect.any(Error),
      );
      expect(createEngineVersionErrorLogs).toHaveBeenCalledExactlyOnceWith(
        [expect.objectContaining({
          chatId: "chat_1",
          versionId: "ver_1",
          level: "error",
          category: "deploy:credit-refund-failed",
          meta: { deploymentId: "dep_stuck", userId: "user_1", credits: 30, idempotencyKey: "deploy:dep_stuck" },
        })],
        { lockTimeoutMs: 2_000 },
      );
      alarm.mockRestore();
    });
  });

  // SM-228 (G10): debiteringen nycklas på deploy-raden, och varje anrop fick en
  // egen rad, så två samtidiga publiceringar av samma version (två flikar, en
  // egen API-klient) debiterades båda. Raden skapas nu under ett lås per
  // version (`createDeploymentRecord`, prövat mot Postgres i
  // `scripts/db/deployment-publish-claim.postgres.test.ts`); här prövas att
  // rutten nekar före debitering och Vercel när en publicering redan pågår.
  describe("one publish per version at a time (SM-228)", () => {
    const deployRequest = () => new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
    });

    beforeEach(() => {
      createVercelDeployment.mockResolvedValue({
        vercelDeploymentId: "dpl_1",
        vercelProjectId: "vp_1",
        url: "https://example.vercel.app",
        inspectorUrl: null,
        readyState: "READY",
      });
    });

    it("refuses a publish while another publish of the same version is in flight, before any charge", async () => {
      const commit = vi.fn(async () => undefined);
      const refund = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
      createDeploymentRecord.mockRejectedValue(new DeploymentInProgressError("dep_first"));

      const res = await POST(deployRequest());

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error:
          "En publicering av den här versionen pågår redan. Vänta tills den är klar och försök sedan igen. Inga credits drogs för det här försöket.",
        code: "DEPLOY_ALREADY_IN_PROGRESS",
        inProgressDeploymentId: "dep_first",
        retryable: true,
      });
      expect(commit).not.toHaveBeenCalled();
      expect(refund).not.toHaveBeenCalled();
      expect(ensureVercelProject).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
      // Den pågående publiceringens rad är inte den här förfrågans: rör den inte.
      expect(updateDeploymentStatus).not.toHaveBeenCalled();
    });

    it("charges two concurrent publishes of one version once", async () => {
      const commit = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund: vi.fn(async () => undefined) }));
      // Låsets utfall för två samtidiga anrop: det första får raden, det andra
      // ser den pågående publiceringen.
      createDeploymentRecord
        .mockResolvedValueOnce("dep_first")
        .mockRejectedValueOnce(new DeploymentInProgressError("dep_first"));

      const responses = await Promise.all([POST(deployRequest()), POST(deployRequest())]);

      expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
      expect(commit).toHaveBeenCalledExactlyOnceWith({
        rejectIfNegative: true,
        idempotencyKey: "deploy:dep_first",
      });
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    it("lets the next publish through after a failed one, charged once and the failed one refunded", async () => {
      const commit = vi.fn(async () => undefined);
      const refund = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
      createDeploymentRecord.mockResolvedValueOnce("dep_failed").mockResolvedValueOnce("dep_next");
      createVercelDeployment.mockRejectedValueOnce(new Error("Vercel exploded"));

      const failed = await POST(deployRequest());
      expect(failed.status).toBeGreaterThanOrEqual(500);
      // Det misslyckade försöket stängs (`error`), så det spärrar inte nästa.
      expect(updateDeploymentStatus).toHaveBeenCalledWith("dep_failed", "error");
      expect(refund).toHaveBeenCalledTimes(1);

      const next = await POST(deployRequest());
      expect(next.status).toBe(200);
      expect(commit.mock.calls).toEqual([
        [{ rejectIfNegative: true, idempotencyKey: "deploy:dep_failed" }],
        [{ rejectIfNegative: true, idempotencyKey: "deploy:dep_next" }],
      ]);
    });

    it("answers 500 without a charge when the claim itself fails", async () => {
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      const commit = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund: vi.fn(async () => undefined) }));
      createDeploymentRecord.mockRejectedValue(new Error("db down"));

      const res = await POST(deployRequest());

      expect(res.status).toBe(500);
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
      quiet.mockRestore();
    });
  });

  // A#2 (tenant/security): the version + its engine chat are resolved through the
  // tenant-scoped `getEngineVersionForChatByIdForRequest`. When it returns null
  // (no such version, version not in chat, orphan chat with no owned project, or
  // a chat owned by another tenant) the deploy must 404 BEFORE any credit charge
  // or Vercel call — so a known chatId+versionId for a foreign/orphan chat can no
  // longer be published under the caller's own projectId.
  it("returns 404 when the version/chat is not owned by the requester (orphan/cross-tenant)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);
    prepareCredits.mockImplementation(() => {
      throw new Error("prepareCredits must not run before the tenant guard resolves");
    });

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "foreign_chat",
        versionId: "foreign_version",
        projectId: "my_own_project",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(404);
    expect(getEngineVersionForChatByIdForRequest).toHaveBeenCalledWith(
      req,
      "foreign_chat",
      "foreign_version",
    );
  });

  // A#2: a body `projectId` may only CONFIRM the chat's owned project — it can
  // never redirect the publish to a different project id.
  it("returns 409 when body projectId does not match the chat's owned project", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: { id: "ver_1", chat_id: "chat_1" },
    });

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        projectId: "another_project",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(409);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toMatch(/does not match chat ownership/i);
  });

  // A#425 #5 (test gap): a version that failed the quality gate must 409 even if
  // the deploy API is called directly, not just via the readiness UI.
  it("returns 409 DEPLOY_VERSION_FAILED for a version that failed the quality gate", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: { id: "ver_1", chat_id: "chat_1", verification_state: "failed" },
    });

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
        precheckOnly: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(409);
    const json = (await res.json()) as { code?: string };
    expect(json.code).toBe("DEPLOY_VERSION_FAILED");
  });

  // Publicera-lås (Ö1): F3/integrations får ENDAST publiceras när versionen är
  // bevisat grön (`verification_state === "passed"` eller `release_state ===
  // "promoted"`). En F3-version som aldrig nått grön ReleaseGate (pending/
  // verifying/repair_available) ska 409:a på den skarpa deploy-vägen — dessa
  // tester failar om gaten tas bort ur route:n.
  describe("F3 ReleaseGate publish lock (Ö1)", () => {
    const mockHappyDeployInfra = () => {
      const commit = vi.fn(async () => undefined);
      const refund = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
      createDeploymentRecord.mockResolvedValue("dep_1");
      createVercelDeployment.mockResolvedValue({
        vercelDeploymentId: "dpl_1",
        vercelProjectId: "vp_1",
        url: "https://example.vercel.app",
        inspectorUrl: null,
        readyState: "READY",
      });
      updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });
      return { commit, refund };
    };

    const deployRequest = () =>
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      });

    it.each(["pending", "verifying", "repair_available"] as const)(
      "returns 409 DEPLOY_RELEASE_GATE_NOT_GREEN for an F3 version in state %s (no charge, no Vercel call)",
      async (verificationState) => {
        const { commit } = mockHappyDeployInfra();
        getEngineVersionForChatByIdForRequest.mockResolvedValue({
          chat: { id: "chat_1", project_id: "proj_1" },
          version: {
            id: "ver_1",
            chat_id: "chat_1",
            lifecycle_stage: "integrations",
            verification_state: verificationState,
          },
        });

        const res = await POST(deployRequest());
        expect(res.status).toBe(409);
        const json = (await res.json()) as { code?: string; error?: string };
        expect(json.code).toBe("DEPLOY_RELEASE_GATE_NOT_GREEN");
        expect(json.error).toMatch(/ReleaseGate/);
        expect(commit).not.toHaveBeenCalled();
        expect(createVercelDeployment).not.toHaveBeenCalled();
      },
    );

    it("allows deploy of an F3 version with verification_state passed", async () => {
      mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "integrations",
          verification_state: "passed",
          files_revision: "revision_1",
        },
      });

      const res = await POST(deployRequest());
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
      // H01: the response names the revision that was gated and published.
      const json = (await res.json()) as { filesRevision?: string | null };
      expect(json.filesRevision).toBe("revision_1");
    });

    it("allows deploy of a promoted F3 version", async () => {
      mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "integrations",
          release_state: "promoted",
          verification_state: "passed",
          files_revision: "revision_1",
        },
      });

      const res = await POST(deployRequest());
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    // H01: the gate judged the row read first; the files come from a second
    // read. An in-place save in between (code view → same versionId) changes
    // the revision and resets verification. The deploy must not ship that
    // unverified content under the earlier approval.
    it("H01: returns 409 DEPLOY_VERSION_CHANGED when the snapshot revision differs from the gated row (no charge, no Vercel call)", async () => {
      const { commit } = mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "integrations",
          verification_state: "passed",
          files_revision: "rev_A",
        },
      });
      getVersionFilesSnapshot.mockResolvedValue({
        files: [{ path: "package.json", content: '{"name":"edited-in-place"}' }],
        filesJson: '[{"path":"package.json","content":"{\\"name\\":\\"edited-in-place\\"}"}]',
        filesRevision: "rev_B",
        lifecycleStage: "integrations",
        verificationState: "pending",
        releaseState: "draft",
        parentVersionId: null,
      });

      const res = await POST(deployRequest());
      expect(res.status).toBe(409);
      const json = (await res.json()) as { code?: string; retryable?: boolean };
      expect(json.code).toBe("DEPLOY_VERSION_CHANGED");
      expect(json.retryable).toBe(true);
      expect(commit).not.toHaveBeenCalled();
      expect(createDeploymentRecord).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    it("H01: re-runs the release gate on the snapshot row when the revision matches but the state is no longer green", async () => {
      const { commit } = mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "integrations",
          verification_state: "passed",
          files_revision: "rev_A",
        },
      });
      getVersionFilesSnapshot.mockResolvedValue({
        files: [{ path: "package.json", content: '{"name":"demo","private":true}' }],
        filesJson: "[]",
        filesRevision: "rev_A",
        lifecycleStage: "integrations",
        verificationState: "pending",
        releaseState: "draft",
        parentVersionId: null,
      });

      const res = await POST(deployRequest());
      expect(res.status).toBe(409);
      const json = (await res.json()) as { code?: string };
      expect(json.code).toBe("DEPLOY_RELEASE_GATE_NOT_GREEN");
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    it("keeps the soft F2 gate: a design version with pending state deploys fine", async () => {
      mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "design",
          verification_state: "pending",
        },
      });

      const res = await POST(deployRequest());
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    it("still blocks a failed F2 version with 409 DEPLOY_VERSION_FAILED on the real deploy path", async () => {
      const { commit } = mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "design",
          verification_state: "failed",
        },
      });

      const res = await POST(deployRequest());
      expect(res.status).toBe(409);
      const json = (await res.json()) as { code?: string };
      expect(json.code).toBe("DEPLOY_VERSION_FAILED");
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    it("precheckOnly reports the F3 gate as releaseGate instead of throwing", async () => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "integrations",
          verification_state: "pending",
        },
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly: true }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        releaseGate?: { allowed: boolean; code?: string; message?: string };
      };
      expect(json.releaseGate?.allowed).toBe(false);
      expect(json.releaseGate?.code).toBe("DEPLOY_RELEASE_GATE_NOT_GREEN");
    });
  });

  // F2-advisory-lås (SM-083, 2026-09-11): en designversion som promotades med
  // typecheck-varningar renderar i previewn men fäller Vercels `next build`
  // (prod 2026-09-10, chat 5d809cc1). Deploy-POST 409:ar på det senaste
  // gate-verdiktet. Review #1329: läsningen av verdiktet är FAIL-CLOSED — ett
  // DB-fel får inte tolkas som «inga varningar».
  describe("F2 typecheck-advisory publish lock (SM-083)", () => {
    const mockHappyDeployInfra = () => {
      const commit = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({
        ok: true,
        commit,
        refund: vi.fn(async () => undefined),
      }));
      createDeploymentRecord.mockResolvedValue("dep_1");
      createVercelDeployment.mockResolvedValue({
        vercelDeploymentId: "dpl_1",
        vercelProjectId: "vp_1",
        url: "https://example.vercel.app",
        inspectorUrl: null,
        readyState: "READY",
      });
      updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });
      return { commit };
    };

    const deployRequest = (extra: Record<string, unknown> = {}) =>
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", ...extra }),
      });

    const designVersion = (overrides: Record<string, unknown> = {}) => ({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: {
        id: "ver_1",
        chat_id: "chat_1",
        lifecycle_stage: "design",
        verification_state: "pending",
        release_state: "promoted",
        ...overrides,
      },
    });

    const advisoryVerdictRow = {
      id: "log_1",
      version_id: "ver_1",
      category: "preflight:quality-gate",
      level: "warning",
      message: "Quality gate: typecheck advisory",
      meta: { advisory: true, advisoryChecks: ["typecheck"] },
      created_at: new Date("2026-09-10T15:06:00Z"),
    };

    it("returns 409 DEPLOY_TYPECHECK_ADVISORY for a design version whose latest verdict is a typecheck advisory (no charge, no Vercel call)", async () => {
      const { commit } = mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue(designVersion());
      getEngineVersionErrorLogs.mockResolvedValue([advisoryVerdictRow]);

      const res = await POST(deployRequest());
      expect(res.status).toBe(409);
      const json = (await res.json()) as { code?: string };
      expect(json.code).toBe("DEPLOY_TYPECHECK_ADVISORY");
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    it("also blocks the server-verify writer form (quality-gate:typecheck-advisory, no preflight row)", async () => {
      const { commit } = mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue(designVersion());
      getEngineVersionErrorLogs.mockResolvedValue([
        {
          ...advisoryVerdictRow,
          category: "quality-gate:typecheck-advisory",
          meta: { advisory: true, advisoryChecks: ["typecheck"], failedChecks: ["typecheck"] },
        },
      ]);

      const res = await POST(deployRequest());
      expect(res.status).toBe(409);
      const json = (await res.json()) as { code?: string };
      expect(json.code).toBe("DEPLOY_TYPECHECK_ADVISORY");
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    it("lets the same design version deploy once the latest verdict is a clean pass", async () => {
      mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue(designVersion());
      getEngineVersionErrorLogs.mockResolvedValue([
        {
          ...advisoryVerdictRow,
          id: "log_2",
          level: "info",
          meta: { passed: true, repass: true },
          created_at: new Date("2026-09-10T15:20:00Z"),
        },
        advisoryVerdictRow,
      ]);

      const res = await POST(deployRequest());
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    it("precheckOnly reports the advisory as typecheckGate instead of throwing", async () => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue(designVersion());
      getEngineVersionErrorLogs.mockResolvedValue([advisoryVerdictRow]);

      const res = await POST(deployRequest({ precheckOnly: true }));
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        typecheckGate?: { allowed: boolean; code?: string };
      };
      expect(json.typecheckGate?.allowed).toBe(false);
      expect(json.typecheckGate?.code).toBe("DEPLOY_TYPECHECK_ADVISORY");
    });

    // Granskningen av #2114 (N10–N12): deploy skickar versionens aktuella
    // filrevision till verdiktläsningen. Utan den spärrar en bakgrundsrad för
    // äldre filer en version som redan är rättad.
    it.each([
      ["rev_old", true],
      ["rev_current", false],
    ])("a background typecheck advisory stamped %s locks only the current files (stale=%s)", async (rowRevision, stale) => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue(designVersion({ files_revision: "rev_current" }));
      getEngineVersionErrorLogs.mockResolvedValue([
        {
          ...advisoryVerdictRow,
          category: "quality-gate:typecheck-advisory",
          meta: { background: true, advisory: true, advisoryChecks: ["typecheck"], filesRevision: rowRevision },
        },
      ]);

      const res = await POST(deployRequest({ precheckOnly: true }));
      expect(res.status).toBe(200);
      const json = (await res.json()) as { typecheckGate?: { allowed: boolean; code?: string } };
      expect(json.typecheckGate?.allowed).toBe(stale);
      if (!stale) expect(json.typecheckGate?.code).toBe("DEPLOY_TYPECHECK_ADVISORY");
    });

    it("fails closed: a failing error-log read returns 503 DEPLOY_GATE_LOGS_UNAVAILABLE and never publishes", async () => {
      const { commit } = mockHappyDeployInfra();
      getEngineVersionForChatByIdForRequest.mockResolvedValue(designVersion());
      getEngineVersionErrorLogs.mockRejectedValue(new Error("db read failed"));

      const res = await POST(deployRequest());
      expect(res.status).toBe(503);
      const json = (await res.json()) as { code?: string };
      expect(json.code).toBe("DEPLOY_GATE_LOGS_UNAVAILABLE");
      expect(commit).not.toHaveBeenCalled();
      expect(createDeploymentRecord).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    it("precheckOnly also fails closed on a failing error-log read", async () => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue(designVersion());
      getEngineVersionErrorLogs.mockRejectedValue(new Error("db read failed"));

      const res = await POST(deployRequest({ precheckOnly: true }));
      expect(res.status).toBe(503);
      const json = (await res.json()) as { code?: string };
      expect(json.code).toBe("DEPLOY_GATE_LOGS_UNAVAILABLE");
    });
  });

  // Projektnamn-lås (Ö2 / A2): en kopplad custom-domän sitter på Vercel-
  // PROJEKTET (namn-baserat). Byter användaren `projectName` vid ompublicering
  // skapas ett nytt Vercel-projekt medan domänen blir kvar (orphan) på det
  // gamla. Så länge en domän är kopplad ska projektnamnet vara LÅST: ett
  // avvikande `projectName` ger 409 `DEPLOY_DOMAIN_LOCKED_PROJECT_NAME` FÖRE
  // credit-commit och Vercel-anrop. Dessa tester failar om guarden tas bort.
  describe("Domain project-name lock (Ö2)", () => {
    const mockHappyDeployInfra = () => {
      const commit = vi.fn(async () => undefined);
      const refund = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
      createDeploymentRecord.mockResolvedValue("dep_1");
      createVercelDeployment.mockResolvedValue({
        vercelDeploymentId: "dpl_1",
        vercelProjectId: "vp_1",
        url: "https://example.vercel.app",
        inspectorUrl: null,
        readyState: "READY",
      });
      updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });
      return { commit, refund };
    };

    // #486 Fix A: a body `projectName` is only ever a DISPLAY-name edit once
    // the project already has a persisted `vercel_project_name` — the deploy
    // target below (~830+) always reuses that persisted name and ignores the
    // incoming one, so this can never actually retarget hosting. The lock
    // must not false-positive on a pure display-name change (previously 409'd
    // here even though nothing about the hosting target would change).
    it("allows a pure display-name change when a domain is linked but a Vercel project is already persisted (#486 Fix A)", async () => {
      const { commit } = mockHappyDeployInfra();
      // #519 bugbot round 3: the route now gets domain + project id from ONE
      // canonical resolver call — mock that boundary directly (its own
      // priority logic is covered in `deployment.test.ts`).
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: null,
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        vercel_project_name: "old-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "new-project",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(commit).toHaveBeenCalled();
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    // (BB#deploy4) The lock's "current project" and the real deploy target
    // must both follow the canonical resolver's project id — not just the
    // best-effort `vercel_project_name` cache, which can be empty/stale when
    // a previous link-write failed. Otherwise a differing display name could
    // either false-lock, or (worse) the deploy could create/reuse a
    // DIFFERENT Vercel project than the one the domain actually resolves to.
    it("(BB#deploy4) derives the lock + deploy target from the canonical resolver's project id when vercel_project_name is empty/stale", async () => {
      const { commit } = mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: "vp_real",
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        name: "Demo",
        vercel_project_name: null,
        vercel_project_id: null,
      });
      ensureVercelProject.mockResolvedValue({
        id: "vp_real",
        name: "real-provider-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "some-new-display-name",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(commit).toHaveBeenCalled();
      expect(ensureVercelProject).toHaveBeenCalledWith(expect.any(String), "vp_real");
      expect(createVercelDeployment).toHaveBeenCalledWith(
        expect.objectContaining({ projectName: "real-provider-project" }),
      );
    });

    // #519 P1 (Codex review round 2): the domain-carrying row can be OLDER
    // than the latest deployment row overall, and the two can carry
    // DIFFERENT project ids. The domain-row's own id must win — a republish
    // must target the project the domain sits on, never drift to a
    // newer/unrelated project and orphan the domain. The resolver's OWN
    // divergence-resolution logic (legacy-row id beats latest-overall) is
    // unit-tested in `deployment.test.ts`; this test verifies the ROUTE
    // correctly applies whatever project id the resolver hands back.
    it("(#519 P1) route applies the canonical resolver's project id for the deploy target (legacy-row divergence resolved upstream)", async () => {
      const { commit } = mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: "vp_domain_row",
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        name: "Demo",
        vercel_project_name: null,
        vercel_project_id: null,
      });
      ensureVercelProject.mockResolvedValue({
        id: "vp_domain_row",
        name: "domain-row-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          // A pure display-name edit — must not be treated as retargeting,
          // and must never silently deploy to a different project.
          projectName: "some-new-display-name",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(commit).toHaveBeenCalled();
      expect(ensureVercelProject).toHaveBeenCalledWith(expect.any(String), "vp_domain_row");
      expect(createVercelDeployment).toHaveBeenCalledWith(
        expect.objectContaining({ projectName: "domain-row-project" }),
      );
    });

    // #519 bugbot round 3 (finding 1): app_projects-owned domains (custom /
    // branded) must NEVER be resolved against the legacy `deployments.domain`
    // row's id — that row can be stale/unrelated. The lock + deploy target
    // must follow the SAME generic order the domain itself is governed by
    // (latest-deployment-overall, else app_projects cache), exactly what
    // `resolveCanonicalVercelProjectForDomain`'s `source: "custom"` branch
    // returns.
    it("(bugbot #519 finding 1) app_projects custom domain wins over a stale legacy deployments.domain row", async () => {
      const { commit } = mockHappyDeployInfra();
      // The app_projects-owned custom domain is what's actually locking —
      // its project id must be the generic one (`vp_current`), never the
      // stale legacy row's `vp_stale_legacy_row` (a real chat could have
      // both: an old `/api/domains/save` row AND a later-added, unrelated
      // custom domain on `app_projects`).
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "kund.example",
        source: "custom",
        projectId: "vp_current",
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        name: "Demo",
        vercel_project_name: null,
        vercel_project_id: null,
        custom_domain: "kund.example",
        custom_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
      });
      ensureVercelProject.mockResolvedValue({
        id: "vp_current",
        name: "current-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "some-new-display-name",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(commit).toHaveBeenCalled();
      expect(ensureVercelProject).toHaveBeenCalledWith(expect.any(String), "vp_current");
      expect(createVercelDeployment).toHaveBeenCalledWith(
        expect.objectContaining({ projectName: "current-project" }),
      );
    });

    // #519 P1: the normal case (domain row and latest-deployment-overall
    // agree on the same project) must stay unchanged.
    it("(#519 P1) normal case: domain row and latest-deployment-overall agree — unchanged behavior", async () => {
      const { commit } = mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: "vp_same",
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        name: "Demo",
        vercel_project_name: null,
        vercel_project_id: null,
      });
      ensureVercelProject.mockResolvedValue({
        id: "vp_same",
        name: "same-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "renamed-display",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(commit).toHaveBeenCalled();
      expect(ensureVercelProject).toHaveBeenCalledWith(expect.any(String), "vp_same");
    });

    it("allows the deploy when a domain is linked but no projectName is sent (same project reused)", async () => {
      mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: null,
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        vercel_project_name: "old-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    it("allows the deploy when a domain is linked and projectName matches the persisted name", async () => {
      mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: null,
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        vercel_project_name: "old-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "old-project",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    it("allows a new projectName when NO domain is linked (today's behavior)", async () => {
      mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: null,
        source: "none",
        projectId: null,
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        vercel_project_name: "old-project",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "brand-new-project",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    // Legacy row (no persisted vercel_project_name/id at all): the fallback
    // generated name is genuinely determined by the incoming projectName, so
    // this IS real retargeting — precheckOnly must still report it as locked.
    it("precheckOnly reports the lock as projectNameLock instead of throwing (legacy row, genuine retargeting)", async () => {
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: null,
      });
      getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_1" });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "new-project",
          precheckOnly: true,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        precheckOnly?: boolean;
        projectNameLock?: {
          locked: boolean;
          domain: string | null;
          currentProjectName: string;
          requestedProjectName: string | null;
        };
      };
      expect(json.precheckOnly).toBe(true);
      expect(json.projectNameLock?.locked).toBe(true);
      expect(json.projectNameLock?.domain).toBe("mysite.example");
      expect(json.projectNameLock?.requestedProjectName).toBe("new-project");
    });

    // Legacy-rad: en kopplad domän men ingen persistad `vercel_project_name`.
    // Låset faller tillbaka på `sajtmaskin-${chatId}` och ska fortfarande
    // blockera ett avvikande projektnamn (domänen sitter på fallback-projektet).
    it("locks a legacy row without vercel_project_name against a differing projectName", async () => {
      const { commit } = mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: null,
      });
      getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_1" });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "renamed-project",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(409);
      const json = (await res.json()) as {
        code?: string;
        projectNameLock?: { currentProjectName: string };
      };
      expect(json.code).toBe("DEPLOY_DOMAIN_LOCKED_PROJECT_NAME");
      // Fallback-namnet är `sajtmaskin-${chatId}` när ingen persisterad finns.
      expect(json.projectNameLock?.currentProjectName).toBe("sajtmaskin-chat_1");
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    // Bugbot på #519: en whitespace-only `vercel_project_name` får inte räknas
    // som "känt projekt" — då jämför låset två identiska genererade fallbacks
    // (låser aldrig) medan deployen kan träffa ett annat projekt än domänens.
    // Ska bete sig exakt som legacy-raden ovan: äkta retargeting → 409.
    it("treats a whitespace-only vercel_project_name as no known project (lock still applies)", async () => {
      const { commit } = mockHappyDeployInfra();
      resolveCanonicalVercelProjectForDomain.mockResolvedValue({
        domain: "mysite.example",
        source: "legacy-row",
        projectId: null,
      });
      getAppProjectByIdForRequest.mockResolvedValue({
        id: "proj_1",
        vercel_project_name: "   ",
      });

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "renamed-project",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(409);
      const json = (await res.json()) as { code?: string };
      expect(json.code).toBe("DEPLOY_DOMAIN_LOCKED_PROJECT_NAME");
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });
  });

  // A#425 #4 (test gap): happy-path POST must insert the deployment row keyed by
  // the ENGINE ids after the legacy-FK drop, so a FK regression would be caught.
  it("creates the deployment record with the engine chat/version ids on a successful publish", async () => {
    const commit = vi.fn(async () => undefined);
    const refund = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: null,
      url: "https://example.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(createDeploymentRecord).toHaveBeenCalledWith({
      chatId: "chat_1",
      versionId: "ver_1",
    });
  });

  it("reuses the latest deployment project when the app-project cache is missing", async () => {
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit: vi.fn(async () => undefined),
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Legacy site",
      vercel_project_id: null,
      vercel_project_name: null,
    });
    // No domain linked — the resolver's "none" branch still resolves the
    // generic latest-deployment/app_projects-cache order for the project id.
    resolveCanonicalVercelProjectForDomain.mockResolvedValue({
      domain: null,
      source: "none",
      projectId: "vp_legacy",
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_legacy",
      name: "legacy-provider-project",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_legacy",
      url: "legacy-provider-project.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(ensureVercelProject).toHaveBeenCalledWith(expect.any(String), "vp_legacy");
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({ projectName: "legacy-provider-project" }),
    );
  });

  it("prefers the latest deployment project over a stale app-project cache", async () => {
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit: vi.fn(async () => undefined),
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Republished site",
      vercel_project_id: "vp_stale",
      vercel_project_name: "stale-provider-project",
      custom_domain: "republished.example",
      custom_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
    });
    // A verified custom domain is active (source: "custom") — its project id
    // is the generic order's fresh result, never the stale cached one.
    resolveCanonicalVercelProjectForDomain.mockResolvedValue({
      domain: "republished.example",
      source: "custom",
      projectId: "vp_fresh",
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_fresh",
      name: "fresh-provider-project",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_fresh",
      url: "fresh-provider-project.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(ensureVercelProject).toHaveBeenCalledWith(expect.any(String), "vp_fresh");
    expect(checkVercelProjectDomain).toHaveBeenCalledWith("vp_fresh", "republished.example");
    expect(setProjectVercelLink).toHaveBeenCalledWith(
      "proj_1",
      expect.objectContaining({
        vercelProjectId: "vp_fresh",
        vercelProjectName: "fresh-provider-project",
      }),
    );
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ vercelProjectId: "vp_fresh" }),
    );
  });

  it("falls back to the app-project cache when deployment lookup is unavailable", async () => {
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit: vi.fn(async () => undefined),
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Cached site",
      vercel_project_id: "vp_cached",
      vercel_project_name: "cached-provider-project",
    });
    // The resolver's own resilience to a transient DB read failure (falling
    // back to the app_projects cache) is unit-tested in `deployment.test.ts`;
    // here we assert the route correctly applies whatever it returns.
    resolveCanonicalVercelProjectForDomain.mockResolvedValue({
      domain: null,
      source: "none",
      projectId: "vp_cached",
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_cached",
      name: "cached-provider-project",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_cached",
      url: "cached-provider-project.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(ensureVercelProject).toHaveBeenCalledWith(expect.any(String), "vp_cached");
  });

  it("records an approved review while keeping branded activation closed", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    ensureVercelProject.mockResolvedValue({ id: "vp_1", name: "demo" });
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: null,
      url: "demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", projectName: "demo" }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(commit.mock.invocationCallOrder[0]).toBeLessThan(
      ensureVercelProject.mock.invocationCallOrder[0],
    );
    expect(ensureProjectPublishedIdentity).not.toHaveBeenCalled();
    expect(ensureVercelProjectDomain).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      url: "https://demo.vercel.app",
      brandedDomain: null,
      brandedPilotGate: {
        blocked: false,
        existingAlias: false,
        review: { allowed: true, reason: "eligible" },
        activation: { allowed: false, reason: "activation_not_ready" },
      },
    });
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({
        vercelProjectId: "vp_1",
        providerUrl: "demo.vercel.app",
        url: "https://demo.vercel.app",
      }),
    );
  });

  it("denies an unreviewed redeploy before charging or touching Vercel so the approved live version remains", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockResolvedValue({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    });
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: {
        id: "ver_2",
        chat_id: "chat_1",
        files_revision: "revision_2",
      },
    });
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      branded_domain: "demo.sites.sajtmaskin.se",
      branded_domain_verified_at: new Date("2026-09-01"),
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_2" }),
      }),
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "DEPLOY_BRANDED_ALIAS_REPUBLISH_BLOCKED",
      brandedPilotGate: {
        blocked: true,
        existingAlias: true,
        review: { reason: "version_not_reviewed" },
        activation: { reason: "version_not_reviewed" },
      },
    });
    expect(commit).not.toHaveBeenCalled();
    expect(createDeploymentRecord).not.toHaveBeenCalled();
    expect(ensureVercelProjectDomain).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });

  it("reports a changed raw source revision without blocking an ordinary provider precheck", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockResolvedValue({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    });
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "package.json", content: '{"name":"edited"}' }],
      filesJson: '[{"path":"package.json","content":"edited"}]',
      filesRevision: "revision_after_review",
      lifecycleStage: "design",
      verificationState: "pending",
      parentVersionId: null,
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly: true }),
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      brandedPilotGate: {
        blocked: false,
        existingAlias: false,
        review: { allowed: false, reason: "version_content_changed" },
        activation: { allowed: false, reason: "version_content_changed" },
      },
    });
    expect(commit).not.toHaveBeenCalled();
    expect(createDeploymentRecord).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });

  it("does not exempt an unreviewed version when custom and branded aliases share the project", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "false");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockResolvedValue({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    });
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      branded_domain: "demo.sites.sajtmaskin.se",
      branded_domain_verified_at: new Date("2026-09-01"),
      custom_domain: "kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "DEPLOY_BRANDED_ALIAS_REPUBLISH_BLOCKED",
      brandedPilotGate: { blocked: true, existingAlias: true },
    });
    expect(commit).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });

  it("lets an existing verified custom-domain project without a branded alias use its normal path", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    vi.stubEnv("SAJTMASKIN_BRANDED_PILOT_ALLOWLIST", "[]");
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly: true }),
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      brandedPilotGate: {
        blocked: false,
        existingAlias: false,
        review: { reason: "version_not_reviewed" },
        activation: { reason: "version_not_reviewed" },
      },
    });
  });

  it("reports auth review denial without blocking an ordinary provider precheck", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockResolvedValue({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    });
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: {
        id: "chat_1",
        project_id: "proj_1",
        orchestration_snapshot: { requestedCapabilities: ["auth"] },
      },
      version: {
        id: "ver_1",
        chat_id: "chat_1",
        files_revision: "revision_1",
      },
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1", precheckOnly: true }),
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      brandedPilotGate: {
        blocked: false,
        existingAlias: false,
        review: { allowed: false, reason: "auth_capability" },
        activation: { allowed: false, reason: "auth_capability" },
      },
    });
    expect(commit).not.toHaveBeenCalled();
    expect(createVercelDeployment).not.toHaveBeenCalled();
  });

  // #486 Fix A: a display-name-only edit must not look like retargeting once
  // the branded domain's Vercel project is already persisted (previously
  // locked here even though the deploy target would stay on "stable-provider"
  // regardless of the requested name).
  it("allows a display-name change once a branded domain is assigned to an already-persisted Vercel project (#486 Fix A)", async () => {
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      vercel_project_name: "stable-provider",
      branded_domain: "demo.sites.sajtmaskin.se",
      branded_domain_verified_at: new Date(),
    });
    resolveCanonicalVercelProjectForDomain.mockResolvedValue({
      domain: "demo.sites.sajtmaskin.se",
      source: "branded",
      projectId: null,
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          projectName: "other-provider",
          precheckOnly: true,
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.projectNameLock).toMatchObject({
      locked: false,
      domain: "demo.sites.sajtmaskin.se",
      currentProjectName: "stable-provider",
    });
  });

  it("does not reserve or attach a prospective branded alias", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit: vi.fn(async () => undefined),
      refund: vi.fn(async () => undefined),
    }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    ensureVercelProject.mockResolvedValue({ id: "vp_1", name: "demo" });
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.url).toBe("https://demo.vercel.app");
    expect(body.brandedDomain).toBeNull();
    expect(body.domainWarnings).toEqual([]);
    expect(ensureProjectPublishedIdentity).not.toHaveBeenCalled();
    expect(ensureVercelProjectDomain).not.toHaveBeenCalled();
    expect(clearProjectBrandedDomainVerification).not.toHaveBeenCalled();
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ url: "https://demo.vercel.app" }),
    );
  });

  it("keeps a pending branded alias inactive and preserves a legacy provider URL", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_1",
      vercel_project_name: "demo",
      published_slug: "demo",
      branded_domain: "demo.sites.sajtmaskin.se",
      branded_domain_verified_at: null,
      custom_domain: null,
      custom_domain_verified_at: null,
    });
    checkVercelProjectDomain.mockResolvedValue(true);
    deploymentRows.mockResolvedValue([
      {
        id: "dep_legacy_provider",
        chatId: "chat_1",
        versionId: "ver_1",
        status: "ready",
        url: "legacy-provider.vercel.app",
        providerUrl: null,
        inspectorUrl: null,
        vercelDeploymentId: null,
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-07-10T00:00:00Z"),
        updatedAt: new Date("2026-07-10T00:00:00Z"),
      },
    ]);

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

    expect(res.status).toBe(200);
    expect(checkVercelProjectDomain).toHaveBeenCalledWith("vp_1", "demo.sites.sajtmaskin.se");
    expect(markProjectBrandedDomainVerified).not.toHaveBeenCalled();
    expect(setLatestDeploymentLiveUrlForChat).not.toHaveBeenCalled();
    expect(touchProjectBrandedDomainCheckedAt).toHaveBeenCalledWith(
      "proj_1",
      "demo.sites.sajtmaskin.se",
    );
    const body = await res.json();
    expect(body.project.brandedDomainVerifiedAt).toBeNull();
    expect(body.deployments).toEqual([
      expect.objectContaining({
        id: "dep_legacy_provider",
        providerUrl: null,
        url: "https://legacy-provider.vercel.app",
      }),
    ]);
  });

  it("uses the latest deployment project for history domain reconciliation", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_stale",
      vercel_project_name: "stale-provider-project",
      custom_domain: "republished.example",
      custom_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
    });
    resolveLatestOrCachedVercelProjectId.mockResolvedValue("vp_fresh");

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

    expect(res.status).toBe(200);
    expect(checkVercelProjectDomain).toHaveBeenCalledWith("vp_fresh", "republished.example");
    const body = await res.json();
    expect(body.project.vercelProjectId).toBe("vp_fresh");
  });

  it("throttles pending branded-domain checks during repeated history reloads", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_1",
      branded_domain: "demo.sites.sajtmaskin.se",
      branded_domain_verified_at: null,
      branded_domain_checked_at: new Date(),
    });

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

    expect(res.status).toBe(200);
    expect(checkVercelProjectDomain).not.toHaveBeenCalled();
    expect(markProjectBrandedDomainVerified).not.toHaveBeenCalled();
  });

  it("records a pending branded-domain check so later reloads are throttled", async () => {
    vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
    vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_1",
      branded_domain: "demo.sites.sajtmaskin.se",
      branded_domain_verified_at: null,
      branded_domain_checked_at: null,
    });
    checkVercelProjectDomain.mockResolvedValue(false);

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

    expect(res.status).toBe(200);
    expect(clearProjectBrandedDomainVerification).toHaveBeenCalledWith(
      "proj_1",
      "demo.sites.sajtmaskin.se",
    );
  });

  // #486 Fix C: a VERIFIED branded domain must still be periodically
  // rechecked (mirrors the unconditional custom-domain recheck above) — the
  // old guard (`!brandedDomainVerifiedAt`) skipped this block entirely once
  // verified, so a domain removed/misconfigured on the provider AFTER
  // verification stayed "verified" forever.
  describe("branded-domain recheck when already verified (#486 Fix C)", () => {
    // VADE #519: an already-verified branded domain that stays `configured`
    // on a throttled recheck must NOT re-stamp the live URL every time —
    // only `markProjectBrandedDomainVerified` (which itself always advances
    // `branded_domain_checked_at`) runs, so the throttle clock still moves.
    it("recheck runs once the throttle window has passed for a verified domain, but does NOT re-stamp liveUrl", async () => {
      vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
      vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
      getEngineChatByIdForRequest.mockResolvedValue({
        id: "chat_1",
        project_id: "proj_1",
      });
      getProjectById.mockResolvedValue({
        id: "proj_1",
        vercel_project_id: "vp_1",
        branded_domain: "demo.sites.sajtmaskin.se",
        branded_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
        branded_domain_checked_at: new Date("2026-07-10T00:00:00Z"),
      });
      checkVercelProjectDomain.mockResolvedValue(true);
      markProjectBrandedDomainVerified.mockResolvedValue({
        id: "proj_1",
        branded_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
      });

      const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

      expect(res.status).toBe(200);
      expect(checkVercelProjectDomain).toHaveBeenCalledWith("vp_1", "demo.sites.sajtmaskin.se");
      // Throttle clock still moves (markProjectBrandedDomainVerified always
      // advances branded_domain_checked_at)...
      expect(markProjectBrandedDomainVerified).toHaveBeenCalledWith(
        "proj_1",
        "demo.sites.sajtmaskin.se",
      );
      // ...but the live URL is NOT re-stamped on a mere "still verified"
      // recheck (no transition happened).
      expect(setLatestDeploymentLiveUrlForChat).not.toHaveBeenCalled();
    });

    it("does not promote an unverified alias while runtime activation is closed", async () => {
      vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
      vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
      getEngineChatByIdForRequest.mockResolvedValue({
        id: "chat_1",
        project_id: "proj_1",
      });
      getProjectById.mockResolvedValue({
        id: "proj_1",
        vercel_project_id: "vp_1",
        branded_domain: "demo.sites.sajtmaskin.se",
        branded_domain_verified_at: null,
        branded_domain_checked_at: null,
        custom_domain: "kund.example",
        custom_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
      });
      checkVercelProjectDomain.mockResolvedValue(true);
      const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

      expect(res.status).toBe(200);
      expect(markProjectBrandedDomainVerified).not.toHaveBeenCalled();
      expect(setLatestDeploymentLiveUrlForChat).not.toHaveBeenCalled();
      expect(touchProjectBrandedDomainCheckedAt).toHaveBeenCalledWith(
        "proj_1",
        "demo.sites.sajtmaskin.se",
      );
      const body = await res.json();
      expect(body.project.brandedDomainVerifiedAt).toBeNull();
    });

    it("a definitive false revokes a previously verified domain", async () => {
      vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
      vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
      getEngineChatByIdForRequest.mockResolvedValue({
        id: "chat_1",
        project_id: "proj_1",
      });
      getProjectById.mockResolvedValue({
        id: "proj_1",
        vercel_project_id: "vp_1",
        branded_domain: "demo.sites.sajtmaskin.se",
        branded_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
        branded_domain_checked_at: new Date("2026-07-10T00:00:00Z"),
      });
      checkVercelProjectDomain.mockResolvedValue(false);

      const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

      expect(res.status).toBe(200);
      expect(clearProjectBrandedDomainVerification).toHaveBeenCalledWith(
        "proj_1",
        "demo.sites.sajtmaskin.se",
      );
      expect(touchProjectBrandedDomainCheckedAt).not.toHaveBeenCalled();
      const body = await res.json();
      expect(body.project.brandedDomainVerifiedAt).toBeFalsy();
    });

    it("a transient null keeps the verification and only advances the check clock", async () => {
      vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
      vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
      getEngineChatByIdForRequest.mockResolvedValue({
        id: "chat_1",
        project_id: "proj_1",
      });
      const verifiedAt = new Date("2026-07-10T00:00:00Z");
      getProjectById.mockResolvedValue({
        id: "proj_1",
        vercel_project_id: "vp_1",
        branded_domain: "demo.sites.sajtmaskin.se",
        branded_domain_verified_at: verifiedAt,
        branded_domain_checked_at: verifiedAt,
      });
      checkVercelProjectDomain.mockResolvedValue(null);

      const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

      expect(res.status).toBe(200);
      expect(touchProjectBrandedDomainCheckedAt).toHaveBeenCalledWith(
        "proj_1",
        "demo.sites.sajtmaskin.se",
      );
      expect(clearProjectBrandedDomainVerification).not.toHaveBeenCalled();
      const body = await res.json();
      expect(body.project.brandedDomainVerifiedAt).toBeTruthy();
    });
  });

  // #519 bugbot round 3, finding 2: the GET branded-domain recheck must
  // resolve its project id through the SAME shared helper
  // (`resolveLatestOrCachedVercelProjectId`) the POST-side lock/deploy-target
  // uses for its custom/branded branches — never the legacy
  // `deployments.domain` row's id (GET never even reads that row). This is
  // now a STRUCTURAL guarantee (one shared function), not just a coincidence
  // of matching values; these tests lock the wiring down.
  describe("GET recheck project-id source matches POST's (bugbot #519 finding 2)", () => {
    it("resolves effectiveVercelProjectId via the shared helper with the app_project's own chat + cache", async () => {
      vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
      vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
      getEngineChatByIdForRequest.mockResolvedValue({
        id: "chat_1",
        project_id: "proj_1",
      });
      getProjectById.mockResolvedValue({
        id: "proj_1",
        vercel_project_id: "vp_cache",
        branded_domain: "demo.sites.sajtmaskin.se",
        branded_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
        branded_domain_checked_at: new Date("2026-07-10T00:00:00Z"),
      });
      resolveLatestOrCachedVercelProjectId.mockResolvedValue("vp_resolved");
      checkVercelProjectDomain.mockResolvedValue(true);

      const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

      expect(res.status).toBe(200);
      // The SAME function POST's custom/branded branches call, with the
      // SAME two arguments (chat id + the app_project's cache) — a stale
      // legacy `deployments.domain` row (which POST's legacy-row branch
      // alone may prefer) can never leak into this call.
      expect(resolveLatestOrCachedVercelProjectId).toHaveBeenCalledWith("chat_1", "vp_cache");
      // The recheck ran against whatever the shared helper resolved to, not
      // the raw cache value.
      expect(checkVercelProjectDomain).toHaveBeenCalledWith(
        "vp_resolved",
        "demo.sites.sajtmaskin.se",
      );
    });

    // A definitive `false` must revoke when it is checked against the
    // CORRECT (shared-helper-resolved) project — the exact case bugbot
    // flagged as dangerous when GET and POST could resolve different ids.
    it("a definitive false against the shared-helper-resolved project still revokes correctly", async () => {
      vi.stubEnv("SAJTMASKIN_BRANDED_LIVE_URLS", "true");
      vi.stubEnv("SAJTMASKIN_LIVE_SITE_DOMAIN", "sites.sajtmaskin.se");
      getEngineChatByIdForRequest.mockResolvedValue({
        id: "chat_1",
        project_id: "proj_1",
      });
      getProjectById.mockResolvedValue({
        id: "proj_1",
        vercel_project_id: "vp_stale_cache",
        branded_domain: "demo.sites.sajtmaskin.se",
        branded_domain_verified_at: new Date("2026-07-10T00:00:00Z"),
        branded_domain_checked_at: new Date("2026-07-10T00:00:00Z"),
      });
      // The shared helper resolves a DIFFERENT (fresher) id than the raw
      // cache — the recheck must use THAT one, and a definitive false
      // against it is a real revoke, not a false positive against a stale id.
      resolveLatestOrCachedVercelProjectId.mockResolvedValue("vp_fresh");
      checkVercelProjectDomain.mockResolvedValue(false);

      const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

      expect(res.status).toBe(200);
      expect(checkVercelProjectDomain).toHaveBeenCalledWith("vp_fresh", "demo.sites.sajtmaskin.se");
      expect(clearProjectBrandedDomainVerification).toHaveBeenCalledWith(
        "proj_1",
        "demo.sites.sajtmaskin.se",
      );
      const body = await res.json();
      expect(body.project.brandedDomainVerifiedAt).toBeFalsy();
    });
  });

  it("GET live production identity keeps A after preview READY and failed C", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_1",
    });
    resolveLatestOrCachedVercelProjectId.mockResolvedValue("vp_1");
    getVercelProjectProductionIdentity.mockResolvedValue({
      vercelProjectId: "vp_1",
      productionDeploymentId: "dpl_a",
    });
    deploymentRows.mockResolvedValue([
      {
        id: "dep_c",
        chatId: "chat_1",
        versionId: "ver_c",
        status: "error",
        url: null,
        providerUrl: null,
        vercelDeploymentId: "dpl_c",
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-09-12T00:00:00Z"),
        updatedAt: new Date("2026-09-12T00:00:00Z"),
      },
      {
        id: "dep_b",
        chatId: "chat_1",
        versionId: "ver_b",
        status: "ready",
        url: "https://demo-8fyovx8jc-team.vercel.app",
        providerUrl: "https://demo-8fyovx8jc-team.vercel.app",
        vercelDeploymentId: "dpl_b",
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-09-11T00:00:00Z"),
        updatedAt: new Date("2026-09-11T00:00:00Z"),
      },
      {
        id: "dep_a",
        chatId: "chat_1",
        versionId: "ver_a",
        status: "ready",
        url: "https://demo.vercel.app",
        providerUrl: "https://demo.vercel.app",
        vercelDeploymentId: "dpl_a",
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-09-10T00:00:00Z"),
        updatedAt: new Date("2026-09-10T00:00:00Z"),
      },
    ]);

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.production).toEqual({ deploymentId: "dep_a", versionId: "ver_a" });
    expect(getVercelProjectProductionIdentity).toHaveBeenCalledWith("vp_1");
  });

  it("only falls back to legacy Vercel hosts in deployment history", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      branded_domain: "old.sites.sajtmaskin.se",
      branded_domain_verified_at: null,
      custom_domain: null,
      custom_domain_verified_at: null,
    });
    deploymentRows.mockResolvedValue([
      {
        id: "dep_stale_domain",
        chatId: "chat_1",
        versionId: "ver_1",
        status: "ready",
        url: "https://old.sites.sajtmaskin.se",
        providerUrl: null,
        inspectorUrl: null,
        vercelDeploymentId: null,
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-07-10T00:00:00Z"),
        updatedAt: new Date("2026-07-10T00:00:00Z"),
      },
      {
        id: "dep_legacy_provider",
        chatId: "chat_1",
        versionId: "ver_2",
        status: "ready",
        url: "legacy-provider.vercel.app",
        providerUrl: null,
        inspectorUrl: null,
        vercelDeploymentId: null,
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-07-09T00:00:00Z"),
        updatedAt: new Date("2026-07-09T00:00:00Z"),
      },
    ]);

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deployments).toEqual([
      expect.objectContaining({ id: "dep_stale_domain", url: null }),
      expect.objectContaining({
        id: "dep_legacy_provider",
        url: "https://legacy-provider.vercel.app",
      }),
    ]);
  });

  // BUG-fix: the ZIP/download export already strips the generated F2
  // placeholder `.env.local` (see `strip-env-local-for-zip.ts`) but the
  // deploy file-assembly did not, so it could ship to Vercel and shadow the
  // project's real configured env values. `env.example` must still ship
  // (Next.js never reads it, so it is harmless documentation).
  it("never includes the generated .env.local in the Vercel deploy files payload", async () => {
    const commit = vi.fn(async () => undefined);
    const refund = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://example.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: ".env.local", content: "STRIPE_SECRET_KEY=sk_test_placeholder_preview_not_real\n" },
      { path: "env.example", content: "STRIPE_SECRET_KEY=\n" },
      { path: "public/binary.txt", content: "base64:AP8BgA==", language: "binary" },
    ]);

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    const call = createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string; language?: string }> };
    const filePaths = call.files.map((f) => f.name);
    expect(filePaths).not.toContain(".env.local");
    expect(filePaths).toContain("env.example");
    expect(filePaths).toContain("package.json");
    expect(call.files.find((file) => file.name === "public/binary.txt")).toMatchObject({ content: "base64:AP8BgA==", language: "binary" });
  });

  it.each(["false", "true"])("preserves configured env and customer redirects with the canonical flag=%s", async (flag) => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", flag);
    const commit = vi.fn(async () => undefined);
    const refund = vi.fn(async () => undefined);
    const configuredEnv = {
      OPENAI_API_KEY: "openai-runtime-sentinel",
      RESEND_API_KEY: "resend-runtime-sentinel",
      CONTACT_EMAIL_TO: "shoes@example.test",
      NEXT_PUBLIC_SITE_URL: "https://customer.example",
    };
    const customerConfig = JSON.stringify({
      redirects: [{ source: "/old", destination: "/new", permanent: true }],
    });
    prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
    getStoredProjectEnvVarMap.mockResolvedValue(configuredEnv);
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://example.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: customerConfig },
      {
        path: "env.example",
        content: "OPENAI_API_KEY=\nRESEND_API_KEY=\nCONTACT_EMAIL_TO=\n",
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const expectedEnv = {
      OPENAI_API_KEY: "openai-runtime-sentinel",
      RESEND_API_KEY: "resend-runtime-sentinel",
      CONTACT_EMAIL_TO: "shoes@example.test",
      NEXT_PUBLIC_SITE_URL: "https://customer.example",
    };
    expect((await res.json()).canonicalAddressGate).toEqual({
      requested: flag === "true",
      enabled: false,
      reason: flag === "true" ? "missing_alias" : "feature_disabled",
      redirectApplied: false,
      noindexApplied: false,
      pendingAddress: null,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({ envVars: expectedEnv }),
    );
    expect(syncEnvVarsToVercelProject).toHaveBeenCalledWith("vp_1", expectedEnv);

    const deployCall = createVercelDeployment.mock.calls[0][0] as {
      files: Array<{ name: string; content: string }>;
    };
    const envExample = deployCall.files.find((file) => file.name === "env.example");
    expect(deployCall.files.find((file) => file.name === "vercel.json")?.content).toBe(customerConfig);
    expect(envExample?.content).toContain("OPENAI_API_KEY=");
    expect(envExample?.content).toContain("RESEND_API_KEY=");
    expect(envExample?.content).toContain("CONTACT_EMAIL_TO=");
    for (const value of Object.values(configuredEnv)) {
      expect(envExample?.content).not.toContain(value);
    }
  });

  it("sets verified SITE_URL on SEO opt-out and rewrites leftover example.com files", async () => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      {
        path: "app/layout.tsx",
        content: 'const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://example.com";',
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          seo: { optIn: false },
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.canonicalAddressGate).toMatchObject({
      requested: false,
      enabled: false,
      redirectApplied: false,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://www.kund.se" },
      }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    expect(files.find((file) => file.name === "app/layout.tsx")?.content).toContain(
      "https://www.kund.se",
    );
    expect(files.find((file) => file.name === "app/layout.tsx")?.content).not.toContain(
      "https://example.com",
    );
    expect(proveCanonicalHttps).not.toHaveBeenCalled();
  });

  it.each([
    "https://demo-git-feat-x-team.vercel.app",
    "https://demo-8fyovx8jc-team.vercel.app",
  ])("does not let a previous preview READY %s become SITE_URL or noindex the production host", async (previewUrl) => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: previewUrl,
      providerUrl: previewUrl,
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: "{}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.canonicalAddressGate).toMatchObject({
      requested: false,
      enabled: false,
      redirectApplied: false,
      noindexApplied: false,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://demo.vercel.app" },
      }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    const vercelJson = JSON.parse(files.find((file) => file.name === "vercel.json")?.content ?? "{}");
    expect(JSON.stringify(vercelJson)).not.toContain("noindex");
    expect(JSON.stringify(vercelJson)).not.toContain(new URL(previewUrl).hostname);
    expect(getLatestReadyDeploymentIdentityForChat).toHaveBeenCalledWith("chat_1", {
      vercelProjectId: "vp_1",
      attestedProductionHost: "demo.vercel.app",
      verifiedCustomerHosts: [null, null],
      allowLastWorkingProvider: false,
    });
  });

  it("does not let an unverified custom last-working URL set SITE_URL or noindex the production host", async () => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: null,
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: "https://www.kund.se",
      providerUrl: "https://demo.vercel.app",
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: "{}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).canonicalAddressGate).toMatchObject({
      noindexApplied: false,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://demo.vercel.app" },
      }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    expect(JSON.stringify(files)).not.toContain("noindex");
  });

  it("does not let an unverified branded last-working URL set SITE_URL or noindex", async () => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    // Do not set branded_domain on the project: A4 blocks republish with 409
    // whenever that column is populated. The stale host lives in deployments.url.
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: "https://demo.sites.sajtmaskin.se",
      providerUrl: "https://demo.vercel.app",
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: "{}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).canonicalAddressGate).toMatchObject({ noindexApplied: false });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://demo.vercel.app" },
      }),
    );
  });

  it("uses the attested alias for a legacy per-deployment READY without custom domain or env", async () => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "sajtmaskin-lotta-bonanova-ec66b7c6",
      productionProviderAlias: "sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app",
      productionAliasStatus: "attested",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: "https://sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app",
      providerUrl: "https://sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app",
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      {
        path: "app/layout.tsx",
        content: 'const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://example.com";',
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: {
          NEXT_PUBLIC_SITE_URL: "https://sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app",
        },
      }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    const layout = files.find((file) => file.name === "app/layout.tsx")?.content ?? "";
    expect(layout).toContain("https://sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app");
    expect(layout).not.toContain("https://example.com");
    const body = await res.json();
    expect(body.url).toBe("https://sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app");
    expect(body.canonicalAddressGate).toMatchObject({ noindexApplied: false });
  });

  it("rewrites leftover example.com when no policy URL exists", async () => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      {
        path: "app/layout.tsx",
        content: 'const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://example.com";',
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    const layout = files.find((file) => file.name === "app/layout.tsx")?.content ?? "";
    expect(layout).not.toContain("https://example.com");
    expect(layout).toContain("process.env.NEXT_PUBLIC_SITE_URL");
  });

  it("keeps configured SITE_URL when alias status is unknown after create", async () => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getStoredProjectEnvVarMap.mockResolvedValue({
      NEXT_PUBLIC_SITE_URL: "https://customer.example",
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: null,
      productionAliasStatus: "unknown",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: "https://sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app",
      providerUrl: "https://sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app",
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      {
        path: "app/layout.tsx",
        content: 'const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://example.com";',
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://customer.example" },
      }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    const layout = files.find((file) => file.name === "app/layout.tsx")?.content ?? "";
    expect(layout).not.toContain("https://example.com");
    expect(layout).not.toContain("sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app");
  });

  it("keeps configured SITE_URL when attested alias is missing and last READY is a per-deployment host", async () => {
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getStoredProjectEnvVarMap.mockResolvedValue({
      NEXT_PUBLIC_SITE_URL: "https://customer.example",
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: null,
      productionAliasStatus: "missing",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: "https://demo-8fyovx8jc-team.vercel.app",
      providerUrl: "https://demo-8fyovx8jc-team.vercel.app",
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).canonicalAddressGate).toMatchObject({
      requested: false,
      enabled: false,
      noindexApplied: false,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://customer.example" },
      }),
    );
  });

  it("does not noindex the attested alias when a verified custom domain fails HTTPS", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    proveCanonicalHttps.mockResolvedValue({
      status: "not_ready",
      verdict: "invalid",
      reason: "cert_mismatch",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: "{}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toBe("https://demo.vercel.app");
    expect(body.url).not.toBe("https://www.kund.se");
    expect(body.canonicalAddressGate).toMatchObject({
      requested: true,
      noindexApplied: false,
      redirectApplied: false,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://demo.vercel.app" },
      }),
    );
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ url: "https://demo.vercel.app" }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    expect(JSON.stringify(files)).not.toContain("noindex");
    expect(JSON.stringify(files)).not.toContain("X-Robots-Tag");
  });

  it("keeps the persisted alias on GET refresh when custom is verified without HTTPS", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_1",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    checkVercelProjectDomain.mockResolvedValue(true);
    deploymentRows.mockResolvedValue([
      {
        id: "dep_refresh",
        chatId: "chat_1",
        versionId: "ver_1",
        status: "building",
        url: "https://demo.vercel.app",
        providerUrl: "https://demo.vercel.app",
        inspectorUrl: null,
        vercelDeploymentId: "dpl_refresh",
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-09-15T00:00:00Z"),
        updatedAt: new Date("2026-09-15T00:00:00Z"),
      },
    ]);
    getVercelDeployment.mockResolvedValue({
      readyState: "READY",
      url: "https://demo-8fyovx8jc-team.vercel.app",
      inspectorUrl: null,
      vercelProjectId: "vp_1",
    });

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_refresh",
      "ready",
      expect.objectContaining({ url: "https://demo.vercel.app" }),
    );
    expect(updateDeploymentStatus).not.toHaveBeenCalledWith(
      "dep_refresh",
      "ready",
      expect.objectContaining({ url: "https://www.kund.se" }),
    );
    expect(body.deployments).toEqual([
      expect.objectContaining({
        id: "dep_refresh",
        url: "https://demo.vercel.app",
      }),
    ]);
  });

  it("does not null an attested production alias on GET refresh after POST", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_1",
    });
    deploymentRows.mockResolvedValue([
      {
        id: "dep_refresh",
        chatId: "chat_1",
        versionId: "ver_1",
        status: "building",
        url: "https://sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app",
        providerUrl: "https://sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app",
        inspectorUrl: null,
        vercelDeploymentId: "dpl_refresh",
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-09-15T00:00:00Z"),
        updatedAt: new Date("2026-09-15T00:00:00Z"),
      },
    ]);
    getVercelDeployment.mockResolvedValue({
      readyState: "READY",
      url: "https://sajtmaskin-lotta-bonanova-ec66b7c6-8fyovx8jc.vercel.app",
      inspectorUrl: null,
      vercelProjectId: "vp_1",
    });

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));
    const body = await res.json();
    const refreshPatch = updateDeploymentStatus.mock.calls.find(
      (call) => call[0] === "dep_refresh",
    )?.[2] as { url?: string | null } | undefined;

    expect(res.status).toBe(200);
    expect(refreshPatch).toEqual(
      expect.objectContaining({ url: "https://sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app" }),
    );
    expect(refreshPatch).not.toHaveProperty("url", null);
    expect(body.deployments).toEqual([
      expect.objectContaining({
        id: "dep_refresh",
        url: "https://sajtmaskin-lotta-bonanova-ec66b7c6.vercel.app",
      }),
    ]);
  });

  it("shows the stored policy URL on GET instead of resolveLiveUrl custom", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "proj_1",
    });
    getProjectById.mockResolvedValue({
      id: "proj_1",
      vercel_project_id: "vp_1",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    checkVercelProjectDomain.mockResolvedValue(true);
    deploymentRows.mockResolvedValue([
      {
        id: "dep_ready",
        chatId: "chat_1",
        versionId: "ver_1",
        status: "ready",
        url: "https://demo.vercel.app",
        providerUrl: "https://demo.vercel.app",
        inspectorUrl: null,
        vercelDeploymentId: "dpl_ready",
        vercelProjectId: "vp_1",
        createdAt: new Date("2026-09-15T00:00:00Z"),
        updatedAt: new Date("2026-09-15T00:00:00Z"),
      },
    ]);

    const res = await GET(new Request("http://localhost/api/v0/deployments?chatId=chat_1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(getVercelDeployment).not.toHaveBeenCalled();
    expect(body.deployments).toEqual([
      expect.objectContaining({
        id: "dep_ready",
        url: "https://demo.vercel.app",
      }),
    ]);
    expect(body.deployments[0].url).not.toBe("https://www.kund.se");
  });

  it("does not noindex the attested alias when HTTPS proof is unknown", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    proveCanonicalHttps.mockResolvedValue({
      status: "not_ready",
      verdict: "unknown",
      reason: "unknown_status",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: "{}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toBe("https://demo.vercel.app");
    expect(body.url).not.toBe("https://www.kund.se");
    expect(body.canonicalAddressGate).toMatchObject({
      requested: true,
      enabled: false,
      noindexApplied: false,
      redirectApplied: false,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://demo.vercel.app" },
      }),
    );
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ url: "https://demo.vercel.app" }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    expect(JSON.stringify(files)).not.toContain("noindex");
  });

  it("keeps env when alias is unknown and last-working is a unique deployment host", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getStoredProjectEnvVarMap.mockResolvedValue({
      NEXT_PUBLIC_SITE_URL: "https://customer.example",
    });
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: null,
      productionAliasStatus: "unknown",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: "https://demo-8fyovx8jc-team.vercel.app",
      providerUrl: "https://demo-8fyovx8jc-team.vercel.app",
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo-8fyovx8jc-team.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.canonicalAddressGate).toMatchObject({
      requested: true,
      enabled: false,
      reason: "provider_unknown",
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://customer.example" },
      }),
    );
    expect(body.url).not.toBe("https://www.kund.se");
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ url: null }),
    );
  });

  it("does not persist custom when alias is unknown and there is no last-working policy", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: null,
      productionAliasStatus: "unknown",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue(null);
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo-8fyovx8jc-team.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toBeNull();
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ url: null }),
    );
  });

  it("noindexes only the provider alias when a verified custom domain has valid HTTPS", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    proveCanonicalHttps.mockResolvedValue({
      status: "ready",
      proof: sealCanonicalHttpsProof({
        kind: CANONICAL_HTTPS_PROOF_KIND,
        version: 1,
        origin: "https://www.kund.se",
        hostname: "www.kund.se",
        projectId: "proj_1",
        vercelProjectId: "vp_1",
        verifiedAt: "2026-09-15T01:00:00.000Z",
        certificateHosts: ["www.kund.se"],
        serverName: "www.kund.se",
        statusCode: 200,
      }),
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: "{}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.url).toBe("https://www.kund.se");
    expect(body.canonicalAddressGate).toMatchObject({
      requested: true,
      enabled: true,
      redirectApplied: true,
      noindexApplied: true,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://www.kund.se" },
      }),
    );
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ url: "https://www.kund.se" }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    const vercelJson = JSON.parse(files.find((file) => file.name === "vercel.json")?.content ?? "{}");
    expect(vercelJson.headers).toEqual([
      {
        source: "/:path*",
        has: [{ type: "host", value: { eq: "demo.vercel.app" } }],
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }],
      },
    ]);
    expect(JSON.stringify(vercelJson.headers)).not.toContain("www.kund.se");
  });

  it("does not noindex the attested alias when there is no custom domain", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: "{}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).canonicalAddressGate).toMatchObject({
      requested: true,
      noindexApplied: false,
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://demo.vercel.app" },
      }),
    );
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_1",
      "ready",
      expect.objectContaining({ url: "https://demo.vercel.app" }),
    );
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    expect(JSON.stringify(files)).not.toContain("noindex");
  });

  it("does not apply host redirects on a protected preview deploy", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
      { path: "vercel.json", content: '{"redirects":[{"source":"/old","destination":"/new"}]}' },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: "chat_1",
          versionId: "ver_1",
          target: "preview",
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).canonicalAddressGate).toMatchObject({
      requested: true,
      reason: "preview_protected",
      redirectApplied: false,
      noindexApplied: true,
    });
    const files = (
      createVercelDeployment.mock.calls[0][0] as { files: Array<{ name: string; content: string }> }
    ).files;
    const vercelJson = JSON.parse(files.find((file) => file.name === "vercel.json")?.content ?? "{}");
    expect(vercelJson.redirects).toEqual([{ source: "/old", destination: "/new" }]);
    expect(proveCanonicalHttps).not.toHaveBeenCalled();
  });

  it("keeps last-working SITE_URL when provider status is unknown", async () => {
    vi.stubEnv("SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT", "true");
    const commit = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({
      ok: true,
      commit,
      refund: vi.fn(async () => undefined),
    }));
    getAppProjectByIdForRequest.mockResolvedValue({
      id: "proj_1",
      name: "Demo",
      vercel_project_id: "vp_1",
      custom_domain: "www.kund.se",
      custom_domain_verified_at: new Date("2026-09-01"),
    });
    checkVercelProjectDomain.mockResolvedValue(null);
    ensureVercelProject.mockResolvedValue({
      id: "vp_1",
      name: "demo",
      productionProviderAlias: "demo.vercel.app",
      productionAliasStatus: "attested",
    });
    getLatestReadyDeploymentIdentityForChat.mockResolvedValue({
      url: "https://www.kund.se",
      providerUrl: "https://demo.vercel.app",
      vercelProjectId: "vp_1",
    });
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://demo.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    getVersionFiles.mockResolvedValue([
      { path: "package.json", content: '{"name":"demo","private":true}' },
    ]);

    const res = await POST(
      new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      }),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).canonicalAddressGate).toMatchObject({
      requested: true,
      enabled: false,
      reason: "provider_unknown",
    });
    expect(createVercelDeployment).toHaveBeenCalledWith(
      expect.objectContaining({
        envVars: { NEXT_PUBLIC_SITE_URL: "https://www.kund.se" },
      }),
    );
    expect(proveCanonicalHttps).not.toHaveBeenCalled();
  });

  // BUG-fix: env-var project sync errors used to be swallowed into a
  // `console.warn` only — the caller (and therefore the UI) had no way to
  // know integrations might not survive a future dashboard-triggered
  // rebuild. Surface it as a warning in the response instead.
  it("surfaces syncEnvVarsToVercelProject errors as envSyncWarnings in the response", async () => {
    const commit = vi.fn(async () => undefined);
    const refund = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: "vp_1",
      url: "https://example.vercel.app",
      inspectorUrl: null,
      readyState: "READY",
    });
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });
    syncEnvVarsToVercelProject.mockResolvedValue({
      synced: 0,
      errors: ["Vercel env sync failed (HTTP 500)"],
    });

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { envSyncWarnings?: string[] };
    expect(json.envSyncWarnings?.some((w) => w.includes("Vercel env sync failed"))).toBe(true);
  });

  it("does NOT refund when Vercel accepted the deploy and a later write fails", async () => {
    const commit = vi.fn(async () => undefined);
    const refund = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
    createDeploymentRecord.mockResolvedValue("dep_1");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_1",
      vercelProjectId: null,
      url: "https://example.vercel.app",
      inspectorUrl: null,
      readyState: "QUEUED",
    });
    // Status-skrivningen EFTER lyckad deploy kastar → felet bubblar, men
    // deployen är live: ingen refund (annars gratis deploy).
    updateDeploymentStatus.mockRejectedValue(new Error("status write failed"));

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: "chat_1",
        versionId: "ver_1",
      }),
    });

    const res = await POST(req);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(refund).not.toHaveBeenCalled();
  });

  // R1 (Codex #443): the deploy env gate must block on the SAME list as the F3
  // readiness gate — `buildBlockingKeys` (build-enforcement keys), NOT the
  // broader `missingEnvKeys`. `feature-runtime`/`warn-only` keys (e.g. Resend
  // `EMAIL_FROM`/`CONTACT_EMAIL_TO`) only degrade a single feature at runtime,
  // so they must not 409 the deploy while readiness reports `canDeploy:true`.
  describe("R1: deploy env gate blocks on buildBlockingKeys, not missingEnvKeys", () => {
    const mockHappyDeployInfra = () => {
      const commit = vi.fn(async () => undefined);
      const refund = vi.fn(async () => undefined);
      prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
      createDeploymentRecord.mockResolvedValue("dep_1");
      createVercelDeployment.mockResolvedValue({
        vercelDeploymentId: "dpl_1",
        vercelProjectId: "vp_1",
        url: "https://example.vercel.app",
        inspectorUrl: null,
        readyState: "READY",
      });
      updateDeploymentStatus.mockResolvedValue({ transitionedToError: false });
      return { commit, refund };
    };

    it("does NOT block deploy on a missing feature-runtime env key, and still surfaces it as a warning", async () => {
      mockHappyDeployInfra();
      // F3 version referencing an invented email-recipient key. The resolver
      // classifies `CONTACT_EMAIL_TO` as `feature-runtime` (custom-email group):
      // it lands in `missingEnvKeys` (unconfigured, no placeholder) but NOT in
      // `buildBlockingKeys`. Pre-fix this 409'd `DEPLOY_MISSING_ENV` even though
      // readiness reported `canDeploy:true` — now the deploy proceeds.
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "integrations",
          verification_state: "passed",
        },
      });
      getVersionFiles.mockResolvedValue([
        {
          path: "app/api/contact/route.ts",
          content:
            "export async function POST() {\n  const to = process.env.CONTACT_EMAIL_TO;\n  return Response.json({ to });\n}\n",
        },
      ]);

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
      const json = (await res.json()) as {
        envWarnings?: Array<{ key: string; reason: string }>;
        deployReadiness?: { missingEnv: string[] };
      };
      // The key is not blocking, but it is still surfaced: structured warning
      // AND the legacy `missingEnv` observability list.
      expect(
        json.envWarnings?.some(
          (w) => w.key === "CONTACT_EMAIL_TO" && w.reason === "feature-runtime",
        ),
      ).toBe(true);
      expect(json.deployReadiness?.missingEnv).toContain("CONTACT_EMAIL_TO");
    });

    it("still returns 409 DEPLOY_MISSING_ENV for a missing build-enforcement key (no charge, no Vercel call)", async () => {
      const { commit } = mockHappyDeployInfra();
      // A custom `process.env.*` reference the pipeline cannot classify lands
      // in the `custom-env` bucket, which stays `build`-enforcement (the
      // conservative default). Unconfigured + no placeholder → it is in
      // `buildBlockingKeys` and must keep hard-blocking the deploy.
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "integrations",
          verification_state: "passed",
        },
      });
      getVersionFiles.mockResolvedValue([
        {
          path: "lib/secret.ts",
          content: "export const token = process.env.MY_SECRET_TOKEN;\n",
        },
      ]);

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(409);
      const json = (await res.json()) as {
        code?: string;
        buildBlockingKeys?: string[];
        deployReadiness?: { missingEnv: string[] };
      };
      expect(json.code).toBe("DEPLOY_MISSING_ENV");
      expect(json.buildBlockingKeys).toContain("MY_SECRET_TOKEN");
      // A hard env block must not charge credits or hit Vercel.
      expect(commit).not.toHaveBeenCalled();
      expect(createVercelDeployment).not.toHaveBeenCalled();
    });

    it("does NOT block an F2 (design) deploy on a placeholder-covered build key (env-flow-f2-mute)", async () => {
      mockHappyDeployInfra();
      // F2-regression (bugbot high på #461): i design-stadiet ligger en
      // tier-3-placeholder-täckt build-nyckel (Stripe) i `buildBlockingKeys`
      // (allowPlaceholdersInF3 är alltid false där) men INTE i
      // `missingEnvKeys`. F2-gaten måste därför fortsätta blocka på
      // `missingEnvKeys` — demo-sajter med infoskylt ska förbli publicerbara.
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "design",
          verification_state: "pending",
        },
      });
      getVersionFiles.mockResolvedValue([
        {
          path: "lib/pay.ts",
          content:
            'import Stripe from "stripe";\nexport const x = new Stripe(process.env.STRIPE_SECRET_KEY!);\n',
        },
      ]);

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
    });

    it("does NOT block an F2 (design) deploy on missing feature-runtime keys (M#li2, prod 2026-08-01)", async () => {
      mockHappyDeployInfra();
      // Prod chat 7a4d609f: readiness said `canDeploy:true` with
      // `missingEnvKeys:["EMAIL_FROM","CONTACT_EMAIL_TO"]` (feature-runtime,
      // resend-contact-form dossier), but the F2 backstop blocked on the whole
      // `missingEnvKeys` → 409 `DEPLOY_MISSING_ENV`. The F2 gate now uses the
      // shared `designDeployBlockingKeys` (build-enforcement subset).
      //
      // Fixture reproduces the REAL prod detection path in design stage
      // (custom-env regex scan is suppressed there): the dossier's server +
      // client files make version-presence select `resend-contact-form`, the
      // `resend` import triggers registry detection, and the dossier cluster
      // enriches it with `EMAIL_FROM`/`CONTACT_EMAIL_TO` (all feature-runtime).
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat_1", project_id: "proj_1" },
        version: {
          id: "ver_1",
          chat_id: "chat_1",
          lifecycle_stage: "design",
          verification_state: "pending",
        },
      });
      getVersionFiles.mockResolvedValue([
        {
          path: "app/api/contact/route.ts",
          content:
            'import { Resend } from "resend";\n' +
            "export async function POST() {\n" +
            "  const to = process.env.CONTACT_EMAIL_TO;\n" +
            "  return Response.json({ to });\n" +
            "}\n",
        },
        {
          path: "components/contact-form.tsx",
          content: "export function ContactForm() { return null; }\n",
        },
      ]);

      const req = new Request("http://localhost/api/v0/deployments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(createVercelDeployment).toHaveBeenCalledTimes(1);
      const json = (await res.json()) as {
        envWarnings?: Array<{ key: string; reason: string }>;
        deployReadiness?: { missingEnv: string[] };
      };
      // Still surfaced as a warning + in deployReadiness — never silently ok.
      expect(
        json.envWarnings?.some(
          (w) => w.key === "CONTACT_EMAIL_TO" && w.reason === "feature-runtime",
        ),
      ).toBe(true);
      expect(json.deployReadiness?.missingEnv).toContain("CONTACT_EMAIL_TO");
    });

    // The inclusion side of the F2 backstop (a truly-absent BUILD key still
    // 409s) cannot be reproduced through real route inputs today: design
    // suppresses the custom-env scan and every current dossier build key is
    // placeholder-covered. It is bound at the resolver level instead
    // (`project-env-resolver.test.ts` → designDeployBlockingKeys) plus the
    // readiness-route parity test (nonempty set ⇒ `missing-env` blocker).
  });

  // BB#deploy2 (granska-svärmen på #469): den initiala statusskrivningen efter
  // createVercelDeployment kan VINNA den atomiska övergången till `error` (vid
  // synkront Vercel-ERROR i create-svaret). Då måste POST-vägen äga loggen —
  // annars ser webhook/poll transitionedToError=false och build-felet loggas
  // aldrig någonstans.
  it("loggar deploy-felet (source refresh) när POST:ens initiala statusskrivning vinner error-övergången", async () => {
    const commit = vi.fn(async () => undefined);
    const refund = vi.fn(async () => undefined);
    prepareCredits.mockImplementation(async () => ({ ok: true, commit, refund }));
    createDeploymentRecord.mockResolvedValue("dep_err");
    createVercelDeployment.mockResolvedValue({
      vercelDeploymentId: "dpl_err",
      vercelProjectId: "vp_1",
      url: "https://example.vercel.app",
      inspectorUrl: "https://vercel.com/i/dpl_err",
      readyState: "ERROR",
    });
    const vercelDeployMocks = await import("@/lib/vercel/vercel-deploy");
    vi.mocked(vercelDeployMocks.mapVercelReadyStateToStatus).mockReturnValueOnce({
      status: "error",
    } as ReturnType<typeof vercelDeployMocks.mapVercelReadyStateToStatus>);
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: true });

    const req = new Request("http://localhost/api/v0/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatId: "chat_1", versionId: "ver_1" }),
    });

    await POST(req);

    expect(logDeployError).toHaveBeenCalledTimes(1);
    expect(logDeployError).toHaveBeenCalledWith(
      expect.objectContaining({
        deploymentId: "dep_err",
        vercelDeploymentId: "dpl_err",
        source: "refresh",
      }),
    );
  });
});
