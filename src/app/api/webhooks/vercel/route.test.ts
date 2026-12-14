import crypto from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const updateDeploymentStatus = vi.hoisted(() => vi.fn());
const resolveDeploymentLiveUrlForChat = vi.hoisted(() =>
  vi.fn(async ({ providerUrl, fallbackUrl }: { providerUrl?: string | null; fallbackUrl?: string | null }) =>
    fallbackUrl ?? (providerUrl ? `https://${providerUrl}` : null),
  ),
);
const dbSelectResult = vi.hoisted<{ rows: Array<Record<string, unknown>> }>(() => ({ rows: [] }));
const createRedisPublisher = vi.hoisted(() => vi.fn());
const logDeployError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => dbSelectResult.rows,
        }),
      }),
    }),
  },
}));

vi.mock("@/lib/db/schema", () => ({
  deployments: { id: "id", vercelDeploymentId: "vercelDeploymentId" },
}));

vi.mock("drizzle-orm", () => ({
  eq: (_col: unknown, value: unknown) => value,
  sql: (strings: TemplateStringsArray) => ({
    op: "sql",
    text: strings?.join?.("") ?? "",
  }),
}));

vi.mock("@/lib/deployment", () => ({
  resolveDeploymentLiveUrlForChat,
  updateDeploymentStatus,
}));

vi.mock("@/lib/deploy/deploy-error-log", () => ({
  logDeployError,
}));

vi.mock("@/lib/redis-pubsub", () => ({
  createRedisPublisher,
  deployStatusChannel: (id: string) => `deploy:status:${id}`,
}));

const { POST } = await import("./route");

const SECRET = "test-webhook-secret";

function signedRequest(body: unknown): Request {
  const raw = JSON.stringify(body);
  const signature = crypto.createHmac("sha1", SECRET).update(raw, "utf8").digest("hex");
  return new Request("http://localhost/api/webhooks/vercel", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-vercel-signature": signature,
    },
    body: raw,
  });
}

describe("POST /api/webhooks/vercel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.VERCEL_WEBHOOK_SECRET = SECRET;
    dbSelectResult.rows = [];
    createRedisPublisher.mockReturnValue(null);
    logDeployError.mockResolvedValue(undefined);
    // BB#deploy2: updateDeploymentStatus now returns whether THIS call flipped
    // the row to error; the webhook logs a deploy error only on that transition.
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: false, statusApplied: true });
  });

  it("rejects an oversized webhook before signature or database work", async () => {
    const response = await POST(
      new Request("http://localhost/api/webhooks/vercel", {
        method: "POST",
        body: "{}",
        headers: {
          "content-length": String(1024 * 1024 + 1),
          "x-vercel-signature": "invalid",
        },
      }),
    );

    expect(response.status).toBe(413);
    expect(updateDeploymentStatus).not.toHaveBeenCalled();
  });

  it("ignores oversized provider identifiers before database work", async () => {
    const response = await POST(
      signedRequest({
        type: "deployment.succeeded",
        payload: { deployment: { id: "d".repeat(201) } },
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      ignored: true,
      reason: "missing deployment id",
    });
    expect(updateDeploymentStatus).not.toHaveBeenCalled();
  });

  it("drops oversized provider metadata instead of persisting it", async () => {
    dbSelectResult.rows = [{ id: "dep_row_bounded", chatId: "chat_1", versionId: "ver_1" }];

    const response = await POST(
      signedRequest({
        type: "deployment.succeeded",
        payload: {
          deployment: { id: "dpl_bounded", url: "u".repeat(4_097) },
          project: { id: "p".repeat(201) },
          links: { deployment: "i".repeat(4_097) },
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(resolveDeploymentLiveUrlForChat).toHaveBeenCalledWith(
      expect.objectContaining({ providerUrl: null }),
    );
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_bounded",
      "ready",
      expect.not.objectContaining({
        providerUrl: expect.anything(),
        inspectorUrl: expect.anything(),
        vercelProjectId: expect.anything(),
      }),
    );
  });

  // BUG-fix (confirmed in prod): every generated site deploys to its OWN
  // per-customer Vercel project (`sajtmaskin-<chatId>`), never the shared
  // workspace `VERCEL_PROJECT_ID`. A prior version of this handler discarded
  // any webhook whose payload `projectId` did not match the configured
  // `VERCEL_PROJECT_ID`, which silently dropped EVERY webhook for a customer
  // deployment — the deployments row was left stuck at "building" forever
  // even though Vercel had already resolved the deploy. The DB lookup by
  // `vercelDeploymentId` is the real (and sufficient) scoping check.
  it("persists a status update for a deployment whose Vercel project differs from the configured VERCEL_PROJECT_ID", async () => {
    process.env.VERCEL_PROJECT_ID = "prj_workspace_own_project";
    dbSelectResult.rows = [
      { id: "dep_row_1", chatId: "chat_1", versionId: "ver_1" },
    ];
    // This webhook wins the atomic transition to error → it owns the log.
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: true, statusApplied: true });

    const res = await POST(
      signedRequest({
        type: "deployment.error",
        payload: {
          deployment: { id: "dpl_customer_site_1" },
          project: { id: "prj_customer_generated_site" },
        },
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok?: boolean; ignored?: boolean };
    expect(json.ok).toBe(true);
    expect(json.ignored).toBeFalsy();
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_1",
      "error",
      expect.objectContaining({ vercelProjectId: "prj_customer_generated_site" }),
    );

    // A3: a failed deploy is logged (DB + RAG + bus) for the version, tagged as
    // the webhook source, so the deploy path has the same traceability as the
    // preview-VM build-error path.
    expect(logDeployError).toHaveBeenCalledTimes(1);
    expect(logDeployError).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat_1",
        versionId: "ver_1",
        deploymentId: "dep_row_1",
        vercelDeploymentId: "dpl_customer_site_1",
        source: "webhook",
      }),
    );

    delete process.env.VERCEL_PROJECT_ID;
  });

  // BB#deploy2 dedup: a `deployment.error` webhook that did NOT win the atomic
  // transition (row was already `error` — e.g. the SSE-poll got there first)
  // must persist metadata but NOT log a second deploy error.
  it("does not log a deploy error when the row was already error (no transition)", async () => {
    dbSelectResult.rows = [{ id: "dep_row_dupe", chatId: "chat_1", versionId: "ver_1" }];
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: false, statusApplied: false });

    const res = await POST(
      signedRequest({
        type: "deployment.error",
        payload: {
          deployment: { id: "dpl_dupe" },
          links: { deployment: "https://vercel.com/i/dpl_dupe" },
        },
      }),
    );

    expect(res.status).toBe(200);
    // Sen metadata (inspectorUrl) måste fortfarande persistas på dubbletten —
    // dedup:en gäller bara LOGGEN, aldrig metadata-mergen.
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_dupe",
      "error",
      expect.objectContaining({ inspectorUrl: "https://vercel.com/i/dpl_dupe" }),
    );
    expect(logDeployError).not.toHaveBeenCalled();
  });

  it("ignores a webhook for a deployment id we never created (no matching row)", async () => {
    dbSelectResult.rows = [];

    const res = await POST(
      signedRequest({
        type: "deployment.succeeded",
        payload: { deployment: { id: "dpl_unknown" } },
      }),
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok?: boolean; ignored?: boolean; reason?: string };
    expect(json.ok).toBe(true);
    expect(json.ignored).toBe(true);
    expect(json.reason).toBe("no matching deployment");
    expect(updateDeploymentStatus).not.toHaveBeenCalled();
  });

  it("maps deployment.succeeded to ready and persists it", async () => {
    dbSelectResult.rows = [{ id: "dep_row_2" }];

    const res = await POST(
      signedRequest({
        type: "deployment.succeeded",
        payload: { deployment: { id: "dpl_2", url: "my-site.vercel.app" } },
      }),
    );

    expect(res.status).toBe(200);
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_2",
      "ready",
      expect.objectContaining({ providerUrl: "my-site.vercel.app" }),
    );
    // A non-error terminal status must NOT log a deploy error.
    expect(logDeployError).not.toHaveBeenCalled();
  });

  it("persists the helper live URL and keeps a stored alias as fallback", async () => {
    dbSelectResult.rows = [
      {
        id: "dep_row_alias",
        chatId: "chat_1",
        versionId: "ver_1",
        url: "https://demo.vercel.app",
      },
    ];
    resolveDeploymentLiveUrlForChat.mockResolvedValue("https://demo.vercel.app");

    const res = await POST(
      signedRequest({
        type: "deployment.succeeded",
        payload: { deployment: { id: "dpl_alias", url: "www.kund.se" } },
      }),
    );

    expect(res.status).toBe(200);
    expect(resolveDeploymentLiveUrlForChat).toHaveBeenCalledWith({
      chatId: "chat_1",
      versionId: "ver_1",
      providerUrl: "www.kund.se",
      fallbackUrl: "https://demo.vercel.app",
    });
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_alias",
      "ready",
      expect.objectContaining({ url: "https://demo.vercel.app" }),
    );
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_alias",
      "ready",
      expect.not.objectContaining({ url: "https://www.kund.se" }),
    );
  });

  it("rejects a request with an invalid signature", async () => {
    const raw = JSON.stringify({ type: "deployment.succeeded" });
    const res = await POST(
      new Request("http://localhost/api/webhooks/vercel", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-vercel-signature": "deadbeef" },
        body: raw,
      }),
    );
    expect(res.status).toBe(401);
    expect(updateDeploymentStatus).not.toHaveBeenCalled();
  });

  // F-10 (bugglistan 2026-12-14): underkända kontroller blev «building».
  it.each([
    ["deployment.created", "building"],
    ["deployment.checks.succeeded", "building"],
    ["deployment.succeeded", "ready"],
    ["deployment.promoted", "ready"],
    ["deployment.checks.failed", "error"],
    ["deployment.error", "error"],
  ])("maps %s to %s", async (type, status) => {
    dbSelectResult.rows = [{ id: "dep_row_map", chatId: "chat_1", versionId: "ver_1" }];
    await POST(signedRequest({ type, payload: { deployment: { id: "dpl_map" } } }));
    expect(updateDeploymentStatus).toHaveBeenCalledWith("dep_row_map", status, expect.any(Object));
  });

  it("logs failed checks as a refused publish, once, when it wins the error transition", async () => {
    dbSelectResult.rows = [{ id: "dep_row_checks", chatId: "chat_1", versionId: "ver_1" }];
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: true, statusApplied: true });
    const res = await POST(
      signedRequest({ type: "deployment.checks.failed", payload: { deployment: { id: "dpl_checks" } } }),
    );
    expect(res.status).toBe(200);
    expect(logDeployError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      deploymentId: "dep_row_checks",
      message: "Vercels kontroller underkände publiceringen (webhook deployment.checks.failed).",
    }));
  });

  // SM-230: a later promoted/succeeded for the same Vercel deployment may lift
  // the `error` that failed checks wrote; other events may not.
  it.each(["deployment.promoted", "deployment.succeeded"])("asks %s to lift an error of the same Vercel deployment", async (type) => {
    dbSelectResult.rows = [{ id: "dep_row_lift", chatId: "chat_1", versionId: "ver_1" }];
    await POST(signedRequest({ type, payload: { deployment: { id: "dpl_lift" } } }));
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_lift",
      "ready",
      expect.objectContaining({ liftErrorOfVercelDeployment: "dpl_lift" }),
    );
  });

  it.each(["deployment.created", "deployment.checks.succeeded", "deployment.canceled"])("never asks %s to lift an error", async (type) => {
    dbSelectResult.rows = [{ id: "dep_row_nolift", chatId: "chat_1", versionId: "ver_1" }];
    await POST(signedRequest({ type, payload: { deployment: { id: "dpl_nolift" } } }));
    expect(updateDeploymentStatus).toHaveBeenCalledWith(
      "dep_row_nolift",
      expect.any(String),
      expect.not.objectContaining({ liftErrorOfVercelDeployment: expect.anything() }),
    );
  });

  it("does not fan out an event that did not change the row (late or duplicate)", async () => {
    const publish = vi.fn(async () => 1);
    createRedisPublisher.mockReturnValue({ publish, disconnect: vi.fn() });
    dbSelectResult.rows = [{ id: "dep_row_late", chatId: "chat_1", versionId: "ver_1" }];
    updateDeploymentStatus.mockResolvedValue({ transitionedToError: false, statusApplied: false });

    const res = await POST(
      signedRequest({ type: "deployment.created", payload: { deployment: { id: "dpl_late" } } }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect(publish).not.toHaveBeenCalled();
  });

  it("fans out an event that changed the row", async () => {
    const publish = vi.fn(async () => 1);
    createRedisPublisher.mockReturnValue({ publish, disconnect: vi.fn() });
    dbSelectResult.rows = [{ id: "dep_row_live", chatId: "chat_1", versionId: "ver_1" }];

    const res = await POST(
      signedRequest({ type: "deployment.succeeded", payload: { deployment: { id: "dpl_live" } } }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      "deploy:status:dpl_live",
      expect.stringContaining('"status":"ready"'),
    );
  });
});
