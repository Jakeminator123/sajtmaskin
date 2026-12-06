// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "../../src/lib/db/schema";
import { checkDbEnvTarget, loadDbTargets } from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

const state = vi.hoisted(() => ({ db: null as unknown, pipeline: null as ReadableStream<Uint8Array> | null, starts: 0 }));
vi.mock("@/lib/db/client", () => ({ get db() { return state.db; }, dbConfigured: true }));
// Only planner/provider and prompt preparation are synthetic. Persistence,
// receipt state, owner guards and both authenticated GET routes remain real.
vi.mock("@/lib/own-engine/session/own-engine-plan-mode", () => ({
  createPlanModePipelineStream: () => { state.starts++; return state.pipeline; },
  computePlanModePlannerPrompts: () => ({ planPreamble: "Local fixture", planSystemPrompt: "Local fixture" }),
  dumpPlanModePlannerPrompts: vi.fn(), logPlanModeGenerationStart: vi.fn(),
  resolvePlanModePlannerSettings: () => ({ modelId: "gpt-5.4", thinking: false, showReasoningSummary: false }),
}));
vi.mock("@/lib/gen/orchestrate", () => ({ prepareGenerationContext: async () => ({
  buildSpec: { stage: "design" }, resolvedScaffold: null, variantTemplateReferenceAttachments: [],
}) }));
vi.mock("@/lib/api/engine/chats/follow-up-orchestration-input", () => ({ buildFollowUpOrchestrationInput: () => ({}) }));
vi.mock("@/lib/projects/business-facts-loader", () => ({ loadBusinessFactsForProject: async () => null }));
vi.mock("@/lib/db/services/prompt-logs", () => ({ createPromptLog: vi.fn() }));
vi.mock("@/lib/observability/prompt-to-done-stream", () => ({ withPromptToDoneMetricResponse: (response: Response) => response }));

const url = process.env.POSTGRES_URL;
const verdict = url ? checkDbEnvTarget({ expect: "dev", urlValue: url, targets: loadDbTargets() }) : null;
if ((!url || !verdict?.ok) && process.env.REQUIRE_POSTGRES_TESTS === "1") throw new Error("An explicit dev PostgreSQL target is required");

describe.skipIf(!url || !verdict?.ok)("reconnecting to durable plan-mode output", () => {
  const projectId = `plan_receipt_${randomUUID()}`;
  const userId = `plan_receipt_owner_${randomUUID()}`;
  const keys: string[] = [];
  let pool: Pool;
  beforeAll(async () => {
    pool = new Pool({ connectionString: url, ssl: resolveSslConfig(url!), max: 4 });
    state.db = drizzle(pool, { schema });
    await pool.query("insert into app_projects (id, user_id, name) values ($1, $2, 'Local plan receipt fixture')", [projectId, userId]);
  });
  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from prompt_handoffs where id = any($1::text[])", [keys]);
    await pool.query("delete from app_projects where id = $1", [projectId]);
    await pool.end();
  });

  it.each(["initial", "follow-up"])("reopens the %s plan through the real GET routes after an unread original stream", async kind => {
    const receipt = await import("../../src/lib/db/services/build-request");
    const auth = await import("../../src/lib/auth/auth");
    const chatRepo = await import("../../src/lib/db/chat-repository-pg");
    const { startTracedCreateChatPlanModeResponse } = await import("../../src/lib/api/engine/chats/create-chat-plan-mode-trace");
    const { runPlanModeTurn } = await import("../../src/lib/api/engine/chats/chat-message-stream/plan-mode-turn");
    const { runWithGenerationWork } = await import("../../src/lib/gen/stream/generation-work");
    const { followReplayedBuildRequest } = await import("../../src/lib/hooks/chat/build-request");
    const { formatSSEEvent } = await import("../../src/lib/streaming");
    const statusRoute = await import("../../src/app/api/engine/chats/[chatId]/build-request/route");
    const chatRoute = await import("../../src/app/api/engine/chats/[chatId]/route");
    const chatId = randomUUID();
    await pool.query("insert into engine_chats (id, project_id) values ($1, $2)", [chatId, projectId]);
    const key = randomUUID();
    const req = new Request(`http://fixture.local/api/engine/chats/${kind === "initial" ? "" : `${chatId}/`}stream`, { headers: { "x-build-request-id": key } });
    const order = receipt.identifyBuildRequest(req, userId, projectId, { message: "Planera butiken", meta: { planMode: true } })!;
    keys.push(order.id);
    expect(await receipt.acceptBuildRequest(order, kind === "initial" ? undefined : chatId)).toBeNull();
    if (kind === "initial") await receipt.bindBuildRequestChat(order, chatId);
    let finish!: () => void;
    state.starts = 0;
    state.pipeline = new ReadableStream({ start(controller) { finish = () => {
      controller.enqueue(new TextEncoder().encode(formatSSEEvent("tool-call", { toolName: "emitPlanArtifact", args: {
        goal: "Planera butiken", scope: ["hero"], pages: [{ path: "/", name: "Start", intent: "sälja" }],
      } })));
      controller.enqueue(new TextEncoder().encode(formatSSEEvent("done", {})));
      controller.close();
    }; } });
    const credit = vi.fn(async () => {});
    const onCompleted = () => receipt.completeBuildRequest(order);
    let response!: Response;
    let work!: Promise<void>;
    await runWithGenerationWork(async completion => {
      response = kind === "initial"
        ? await startTracedCreateChatPlanModeResponse({
          chatId, sessionId: "local", userId, appProjectId: projectId, modelTier: "max", buildProfileId: "max", buildProfileLabel: "Max",
          plannerSettings: { modelId: "gpt-5.4", thinking: false, showReasoningSummary: false, reasoningEffort: "medium" }, planModel: "gpt-5.4",
          message: "Planera butiken", optimizedMessage: "Planera butiken", planSystemPrompt: "Local fixture", abortSignal: new AbortController().signal,
          referenceAttachments: [], promptStrategyMeta: {}, buildSpec: { stage: "design" } as never, resolvedScaffold: null,
          scaffoldMode: "off", promptSourceKind: "user", commitCredits: credit, promptStartedAt: Date.now(), onCompleted,
        })
        : await runPlanModeTurn({
          chatId, engineChat: await chatRepo.getChat(chatId), message: "Planera butiken", optimizedMessage: "Planera butiken", followUpIntentMessage: "Planera butiken",
          metaBuildIntent: "website", metaScaffoldMode: "off", parsedMeta: { buildIntent: "website", buildMethod: "freeform", scaffoldMode: "off", appProjectId: projectId },
          resolvedImageGenerations: false, resolvedModelTier: "max", resolvedThinking: false, buildProfileId: "max", designReferences: null,
          persistedScaffoldId: null, importedRepoMode: false, previousFiles: [], hasFollowUpBase: false, ignorePersistedScaffoldForMatch: false,
          promptOrchestration: { strategyMeta: {} }, existingRoutePaths: [], existingShellRoutePaths: [], followUpCapabilityDetection: { capabilities: [], capabilityIds: [] },
          followUpIntent: "neutral", requestAttachments: [], commitCreditsOnce: credit, promptStartedAt: Date.now(), sessionId: "local", usageOwnerId: userId,
          req, attachSessionCookie: (value: Response) => value, onCompleted,
        } as unknown as Parameters<typeof runPlanModeTurn>[0]);
      work = completion()!;
    });
    const signedIn = vi.spyOn(auth, "getCurrentUser").mockResolvedValue({ id: userId } as never);
    const oldFetch = globalThis.fetch;
    const controller = new AbortController();
    let following: ReturnType<typeof followReplayedBuildRequest> | undefined;
    let displayed: Array<{ content: string; uiParts?: Record<string, unknown>[] }> = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      expect(init?.method).not.toBe("POST");
      const path = String(input);
      const request = new Request(`http://fixture.local${path}`, { headers: { "x-build-request-id": key } });
      return path.endsWith("/build-request")
        ? statusRoute.GET(request, { params: Promise.resolve({ chatId }) })
        : chatRoute.GET(request, { params: Promise.resolve({ chatId }) });
    });
    try {
      expect((await receipt.replayBuildRequest(order))?.status).toBe(200);
      let observed!: () => void;
      const pending = new Promise<void>(resolve => { observed = resolve; });
      following = followReplayedBuildRequest(chatId, key, controller.signal, messages => { displayed = messages; }, observed);
      await Promise.race([pending, following]);
      expect(displayed).toEqual([]);
      finish(); finish = () => {};
      await work;
      await receipt.settleBuildRequest(order);
      expect(await receipt.readBuildRequestState(userId, projectId, key, chatId)).toBe("completed");
      await following;
      expect(displayed.some(message => message.uiParts?.some(part => part.type === "plan"))).toBe(true);
      expect(displayed.map(message => message.content).join(" ")).toContain("Plan skapad");
      expect(state.starts).toBe(1);
      expect(credit).toHaveBeenCalledOnce();
      expect((await pool.query("select count(*)::int as n from prompt_handoffs where id = $1", [order.id])).rows[0].n).toBe(1);
    } finally {
      finish();
      await work;
      controller.abort();
      await following?.catch(() => {});
      await response.body?.cancel();
      globalThis.fetch = oldFetch;
      signedIn.mockRestore();
    }
  }, 30_000);
});
