import { beforeEach, describe, expect, it, vi } from "vitest";

const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getRequestUserId = vi.hoisted(() => vi.fn());
const runDeployBuildRepair = vi.hoisted(() => vi.fn());
/** SM-199: the repair route's billing preflight, shared (its own tests cover its rules). */
const prepareRepairBilling = vi.hoisted(() => vi.fn());
const releaseRepairBooking = vi.hoisted(() => vi.fn());
const deploymentRows = vi.hoisted<{ rows: Array<Record<string, unknown>> }>(() => ({ rows: [] }));

vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => deploymentRows.rows,
        }),
      }),
    }),
  },
  dbConfigured: true,
}));

vi.mock("@/lib/db/schema", () => ({
  deployments: { id: "id", chatId: "chat_id", versionId: "version_id" },
}));

vi.mock("drizzle-orm", () => ({
  eq: (_col: unknown, value: unknown) => value,
  sql: (strings: TemplateStringsArray) => ({
    op: "sql",
    text: strings?.join?.("") ?? "",
  }),
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

vi.mock("@/lib/bot-protection", () => ({
  requireNotBot: () => null,
}));

vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest,
  getRequestUserId,
}));

vi.mock("@/lib/deploy/deploy-repair", () => ({
  runDeployBuildRepair,
}));

vi.mock("@/lib/api/engine/chats/repair-billing-preflight", () => ({
  prepareRepairBilling,
  releaseRepairBooking,
}));

const { POST } = await import("./route");
const { getLlmUsageContext } = await import("@/lib/observability/llm-usage");
const {
  DEPLOY_REPAIR_ORIGIN,
  encodeRepairedFilesEnvelope,
} = await import("@/lib/db/repair-files-payload");

const REPAIR_BASE = '[{"path":"app/page.tsx","content":"A"}]';
const REPAIR_FILES = '[{"path":"app/page.tsx","content":"A-fixed"}]';

function stampedDeployRepair(deploymentId: string): string {
  return encodeRepairedFilesEnvelope({
    repairedFilesJson: REPAIR_FILES,
    baseFilesJson: REPAIR_BASE,
    provenance: { origin: DEPLOY_REPAIR_ORIGIN, deploymentId },
  });
}

function previewOnlyRepair(): string {
  return encodeRepairedFilesEnvelope({
    repairedFilesJson: REPAIR_FILES,
    baseFilesJson: REPAIR_BASE,
  });
}

function repairRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/v0/deployments/repair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v0/deployments/repair", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: caller owns the version, which is NOT already repaired.
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: { id: "ver_1", chat_id: "chat_1", verification_state: "passed" },
    });
    // Default: a failed deployment belonging to this chat + version.
    deploymentRows.rows = [
      {
        id: "dep_1",
        chatId: "chat_1",
        versionId: "ver_1",
        status: "error",
        vercelDeploymentId: "dpl_1",
        inspectorUrl: null,
      },
    ];
    runDeployBuildRepair.mockResolvedValue({
      status: "repair_available",
      summary: "Server repair passed quality gate.",
      repairAvailableAt: "2026-07-08T00:00:00.000Z",
    });
    getRequestUserId.mockResolvedValue("user_1");
    // Default: an ordinary repair the credit gate let in as paid.
    prepareRepairBilling.mockImplementation(async (_req: Request, input: { claimKey: string }) => ({
      ok: true,
      booking: null,
      notice: null,
      paidClaimKey: input.claimKey,
    }));
    releaseRepairBooking.mockResolvedValue(undefined);
  });

  it("does not expose unexpected internal errors", async () => {
    runDeployBuildRepair.mockRejectedValue(
      new Error("postgres://user:secret@private-db/internal"),
    );

    const res = await POST(
      repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }),
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Deploy repair failed" });
  });

  it("runs the repair and returns repair_available (no redeploy, no promote)", async () => {
    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status?: string; summary?: string };
    expect(json.status).toBe("repair_available");

    // The repair path was taken exactly once, against the failed version's
    // files with the deployment's Vercel id for build-log context.
    expect(runDeployBuildRepair).toHaveBeenCalledTimes(1);
    expect(runDeployBuildRepair).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat_1",
        versionId: "ver_1",
        deploymentId: "dep_1",
        vercelDeploymentId: "dpl_1",
      }),
    );
    // The route never deploys/promotes — it only produces a repair_available
    // version (delegated to runDeployBuildRepair, which never redeploys).
  });

  it("repairs the DEPLOYMENT's version even when the client's active version drifted", async () => {
    // Efter en follow-up (eller reload-hydrering) kan klientens aktiva version
    // vara nyare än den som failade på Vercel. Repairen ska rikta versionen
    // från deployment-raden — ett klient-`versionId` ignoreras/strippas.
    const res = await POST(
      repairRequest({ chatId: "chat_1", versionId: "ver_NEWER", deploymentId: "dep_1" }),
    );
    expect(res.status).toBe(200);
    expect(getEngineVersionForChatByIdForRequest).toHaveBeenCalledWith(
      expect.anything(),
      "chat_1",
      "ver_1",
    );
    expect(runDeployBuildRepair).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: "ver_1" }),
    );
  });

  it("is idempotent only when the pending repair is stamped for this deployment", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: {
        id: "ver_1",
        chat_id: "chat_1",
        verification_state: "repair_available",
        verification_summary: "Server repair passed quality gate.",
        repaired_files_json: stampedDeployRepair("dep_1"),
      },
    });

    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status?: string; alreadyAvailable?: boolean };
    expect(json.status).toBe("repair_available");
    expect(json.alreadyAvailable).toBe(true);
    expect(runDeployBuildRepair).not.toHaveBeenCalled();
  });

  it("does not treat version-global repair_available as proof for this deployment", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: {
        id: "ver_1",
        chat_id: "chat_1",
        verification_state: "repair_available",
        verification_summary: "Preview repair awaiting acceptance.",
        repaired_files_json: previewOnlyRepair(),
      },
    });

    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }));
    expect(res.status).toBe(200);
    expect(runDeployBuildRepair).toHaveBeenCalledTimes(1);
    expect(runDeployBuildRepair).toHaveBeenCalledWith(
      expect.objectContaining({ deploymentId: "dep_1", versionId: "ver_1" }),
    );
    const json = (await res.json()) as { alreadyAvailable?: boolean };
    expect(json.alreadyAvailable).toBeUndefined();
  });

  it("reruns repair when an existing stamp belongs to a different failed deployment", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1", project_id: "proj_1" },
      version: {
        id: "ver_1",
        chat_id: "chat_1",
        verification_state: "repair_available",
        repaired_files_json: stampedDeployRepair("dep_OTHER"),
      },
    });

    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }));
    expect(res.status).toBe(200);
    expect(runDeployBuildRepair).toHaveBeenCalledTimes(1);
  });

  it("returns 404 for a version/chat not owned by the requester (tenant guard)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);

    const res = await POST(
      repairRequest({ chatId: "foreign_chat", versionId: "foreign_ver", deploymentId: "dep_1" }),
    );
    expect(res.status).toBe(404);
    expect(runDeployBuildRepair).not.toHaveBeenCalled();
  });

  it("returns 404 when the deployment belongs to a different chat", async () => {
    deploymentRows.rows = [
      { id: "dep_1", chatId: "other_chat", versionId: "ver_1", status: "error" },
    ];

    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }));
    expect(res.status).toBe(404);
    expect(runDeployBuildRepair).not.toHaveBeenCalled();
  });

  it("returns 404 when the deployment id does not exist", async () => {
    deploymentRows.rows = [];

    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "missing" }));
    expect(res.status).toBe(404);
    expect(runDeployBuildRepair).not.toHaveBeenCalled();
  });

  it("returns 409 DEPLOY_NOT_FAILED when the deployment has not failed", async () => {
    deploymentRows.rows = [
      { id: "dep_1", chatId: "chat_1", versionId: "ver_1", status: "ready" },
    ];

    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }));
    expect(res.status).toBe(409);
    const json = (await res.json()) as { code?: string };
    expect(json.code).toBe("DEPLOY_NOT_FAILED");
    expect(runDeployBuildRepair).not.toHaveBeenCalled();
  });

  it("maps a busy repair (concurrent run) to 409 REPAIR_IN_PROGRESS", async () => {
    runDeployBuildRepair.mockResolvedValue({ status: "repairing", skippedReason: "lease_busy" });

    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1" }));
    expect(res.status).toBe(409);
    const json = (await res.json()) as { code?: string; status?: string };
    expect(json.code).toBe("REPAIR_IN_PROGRESS");
  });

  it("returns 400 on a missing deploymentId", async () => {
    const res = await POST(repairRequest({ chatId: "chat_1", versionId: "ver_1" }));
    expect(res.status).toBe(400);
    expect(runDeployBuildRepair).not.toHaveBeenCalled();
  });

  it.each([
    { chatId: "x".repeat(129), deploymentId: "dep_1" },
    { chatId: "chat_1", deploymentId: "x".repeat(129) },
  ])("returns 400 on oversized repair identifiers", async (body) => {
    const res = await POST(repairRequest(body));
    expect(res.status).toBe(400);
    expect(runDeployBuildRepair).not.toHaveBeenCalled();
  });

  // SM-199: the fixer's model calls go through the repair route's cost check.
  describe("SM-199: samma kostnadskontroll som reparationsrutten", () => {
    const body = { chatId: "chat_1", deploymentId: "dep_1" };

    it.each([null, "guest:session_1"])("svarar 401 för %s innan någon kostnadskontroll eller modellkörning", async (userId) => {
      getRequestUserId.mockResolvedValue(userId);
      const res = await POST(repairRequest(body));
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ requiresAuth: true });
      expect(prepareRepairBilling).not.toHaveBeenCalled();
      expect(runDeployBuildRepair).not.toHaveBeenCalled();
    });

    it("kör kontrollen för deploymentens version, utan versionslägets 409, med kundens ja och begärans nyckel", async () => {
      await POST(repairRequest({ ...body, acceptPaidRepair: true }));
      expect(prepareRepairBilling).toHaveBeenCalledTimes(1);
      const [, input] = prepareRepairBilling.mock.calls[0]!;
      expect(input).toEqual({
        chatId: "chat_1",
        versionId: "ver_1",
        chat: { id: "chat_1", project_id: "proj_1" },
        claimKey: expect.any(String),
        acceptPaidRepair: true,
      });
      expect(prepareRepairBilling.mock.invocationCallOrder[0]).toBeLessThan(
        runDeployBuildRepair.mock.invocationCallOrder[0]!,
      );
    });

    it("startar ingen reparation när kontrollen nekar (saldo, spärr, tak), och svarar med kontrollens svar", async () => {
      for (const [status, code] of [[402, "insufficient_credits"], [403, "quality_gate_build_block"], [409, "repair_cap_reached"]] as const) {
        prepareRepairBilling.mockResolvedValueOnce({ ok: false, response: Response.json({ error: "nej", code }, { status }) });
        const res = await POST(repairRequest(body));
        expect(res.status).toBe(status);
        expect(await res.json()).toMatchObject({ code });
      }
      expect(runDeployBuildRepair).not.toHaveBeenCalled();
    });

    it("namnger en betald begäran för loopen och låter usage stå på versionen under begärans nyckel", async () => {
      let usageContext: Record<string, unknown> = {};
      runDeployBuildRepair.mockImplementationOnce(async () => {
        usageContext = { ...getLlmUsageContext() };
        return { status: "failed" };
      });
      await POST(repairRequest(body));
      const claimKey = prepareRepairBilling.mock.calls[0]![1].claimKey;
      expect(usageContext).toMatchObject({ chatId: "chat_1", versionId: "ver_1", userId: "user_1", claimKey });
      expect(runDeployBuildRepair).toHaveBeenCalledWith(
        expect.objectContaining({ repairRequest: { claimKey, ordinaryPaid: true } }),
      );
    });

    it("namnger en gratis begäran utan ordinaryPaid, så ett utslag på den stoppar ingenting", async () => {
      prepareRepairBilling.mockImplementationOnce(async (_req: Request, input: { claimKey: string }) => ({
        ok: true, booking: { claimKey: input.claimKey, paid: false }, notice: null, paidClaimKey: null,
      }));
      await POST(repairRequest(body));
      const claimKey = prepareRepairBilling.mock.calls[0]![1].claimKey;
      expect(runDeployBuildRepair).toHaveBeenCalledWith(expect.objectContaining({ repairRequest: { claimKey } }));
    });

    it.each([
      [{ status: "repairing", skippedReason: "lease_busy" }, true, false],
      [{ status: "superseded" }, true, false],
      [{ status: "unavailable", skippedReason: "time_budget_exceeded", ourFault: true }, true, true],
      [{ status: "failed", ourFault: true }, true, true],
      [{ status: "failed" }, false, false],
      [{ status: "repair_available", summary: null }, false, false],
      // Samordnarens beslut 2026-12-14: at our cost the booking goes back, also a paid one.
      [{ status: "repair_available", summary: null, ourFault: true }, true, true],
      [{ status: "repair_available", summary: null, ourFault: true, notCodeError: true }, true, true],
    ])("lämnar tillbaka bokningen när reparationen inte levererade något: %o → %s (även betald: %s)",
      async (result, released, includePaid) => {
        const booking = { claimKey: "k", paid: false };
        prepareRepairBilling.mockResolvedValueOnce({ ok: true, booking, notice: null, paidClaimKey: null });
        runDeployBuildRepair.mockResolvedValueOnce(result);
        await POST(repairRequest(body));
        if (released) expect(releaseRepairBooking).toHaveBeenCalledWith("ver_1", booking, { includePaid });
        else expect(releaseRepairBooking).not.toHaveBeenCalled();
      });

    it("lämnar tillbaka bokningen när reparationen kraschar", async () => {
      const booking = { claimKey: "k", paid: false };
      prepareRepairBilling.mockResolvedValueOnce({ ok: true, booking, notice: null, paidClaimKey: null });
      runDeployBuildRepair.mockRejectedValueOnce(new Error("boom"));
      const res = await POST(repairRequest(body));
      expect(res.status).toBe(500);
      expect(releaseRepairBooking).toHaveBeenCalledWith("ver_1", booking, {});
    });

    it("säger att felet inte finns i sajtens kod när vår byggkontroll klarade versionen som den var", async () => {
      runDeployBuildRepair.mockResolvedValueOnce({ status: "repair_available", summary: null,
        repairAvailableAt: "2026-12-14T00:00:00.000Z", ourFault: true, notCodeError: true });
      const res = await POST(repairRequest(body));
      expect(res.status).toBe(200);
      const json = (await res.json()) as { status?: string; notCodeError?: boolean; message?: string };
      expect(json).toMatchObject({ status: "repair_available", notCodeError: true });
      expect(json.message).toMatch(/inte i sajtens kod/);
      expect(json.message).toMatch(/kostade ingenting/);

      runDeployBuildRepair.mockResolvedValueOnce({ status: "repair_available", summary: "fixed", ourFault: true });
      const ordinary = (await (await POST(repairRequest(body))).json()) as { notCodeError?: boolean; message?: string };
      expect(ordinary.notCodeError).toBeUndefined();
      expect(ordinary.message).toMatch(/En fix är klar/);
    });

    // PR E (`SM-223`): the guard on our cost refused the fixer. Its own code
    // and text, the booking back (also a paid one), nothing charged.
    it("svarar med skyddets egen kod och text och lämnar tillbaka också en betald bokning", async () => {
      const booking = { claimKey: "k", paid: true };
      prepareRepairBilling.mockResolvedValueOnce({ ok: true, booking, notice: null, paidClaimKey: "k" });
      runDeployBuildRepair.mockResolvedValueOnce({ status: "our_cost_guard", ourFault: true,
        ourCostGuard: { scope: "version", runs: 3, reopensAt: new Date("2026-12-15T09:30:00.000Z") } });
      const res = await POST(repairRequest(body));
      expect(res.status).toBe(409);
      const json = (await res.json()) as Record<string, unknown>;
      expect(json).toMatchObject({ status: "our_cost_guard", code: "our_cost_retry_limit", retryable: false,
        reopensAt: "2026-12-15T09:30:00.000Z" });
      expect(json.message).toMatch(/^Felet ligger hos oss och inget har debiterats\./);
      expect(json.message).toMatch(/2026-12-15 10:30/);
      expect(releaseRepairBooking).toHaveBeenCalledWith("ver_1", booking, { includePaid: true });
    });

    it("bär kontrollens besked om en betald reparation i svaret", async () => {
      prepareRepairBilling.mockResolvedValueOnce({
        ok: true, booking: { claimKey: "k", paid: true }, notice: "kostar credits", paidClaimKey: "k",
      });
      const res = await POST(repairRequest(body));
      expect(await res.json()).toMatchObject({ status: "repair_available", notice: "kostar credits" });
    });
  });
});
