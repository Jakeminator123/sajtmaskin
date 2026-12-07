// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "../../src/lib/db/schema";
import { F3_CONTINUATION_DESIGN_ROUND_NOTICE } from "../../src/lib/gen/stream/f3-continuation";
import { checkDbEnvTarget, loadDbTargets } from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({ get db() { return state.db; }, dbConfigured: true }));
const url = process.env.POSTGRES_URL;
const verdict = url ? checkDbEnvTarget({ expect: "dev", urlValue: url, targets: loadDbTargets() }) : null;
if ((!url || !verdict?.ok) && process.env.REQUIRE_POSTGRES_TESTS === "1") throw new Error("An explicit dev PostgreSQL target is required");

describe.skipIf(!url || !verdict?.ok)("durable full-build orders on PostgreSQL", () => {
  const projectId = `receipt_${randomUUID()}`;
  const otherProjectId = `receipt_${randomUUID()}`;
  const userId = `receipt_user_${randomUUID()}`;
  const chatId = randomUUID();
  const keys: string[] = [];
  let pool: Pool;
  let service: typeof import("../../src/lib/db/services/build-request");
  let generation: typeof import("../../src/lib/providers/own-engine/generation-stream");
  function order(key = randomUUID(), path = "/api/engine/chats/stream", body: unknown = { message: "Bygg samma sajt" }, owner = userId, project = projectId) {
    const result = service.identifyBuildRequest(new Request(`https://test.local${path}`, { headers: { "x-build-request-id": key } }), owner, project, body)!;
    keys.push(result.id);
    return result;
  }
  beforeAll(async () => {
    pool = new Pool({ connectionString: url, ssl: resolveSslConfig(url!), max: 4 });
    state.db = drizzle(pool, { schema });
    service = await import("../../src/lib/db/services/build-request");
    await pool.query("insert into app_projects (id, user_id, name) values ($1, $2, 'receipt test'), ($3, $2, 'other')", [projectId, userId, otherProjectId]);
    await pool.query("insert into engine_chats (id, project_id) values ($1, $2)", [chatId, projectId]);
    await pool.query("insert into engine_versions (id, chat_id, version_number, files_json) values ($1, $2, 1, '[]')", [randomUUID(), chatId]);
    // Load the engine during setup so a cold transform does not consume the stream assertions' deadline.
    generation = await import("../../src/lib/providers/own-engine/generation-stream");
  }, 60_000);
  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from prompt_handoffs where id = any($1::text[])", [keys]);
    await pool.query("delete from app_projects where id = any($1::text[])", [[projectId, otherProjectId]]);
    await pool.end();
  });
  it("admits exactly one simultaneous initial full order and durably reopens its chat", async () => {
    const request = order();
    const results = await Promise.all(Array.from({ length: 4 }, () => service.acceptBuildRequest(request)));
    expect(results.filter(result => result === null)).toHaveLength(1);
    expect(results.filter(result => result?.status === 409)).toHaveLength(3);
    await service.bindBuildRequestChat(request, chatId);
    expect(await (await service.replayBuildRequest(request))!.json()).toEqual({ id: chatId, reusedBuildRequest: true });
    expect((await service.acceptBuildRequest(request))?.status).toBe(200);
    const rows = await pool.query("select count(*)::int as n from prompt_handoffs where id = $1", [request.id]);
    expect(rows.rows[0].n).toBe(1);
  });
  it("covers full follow-up orders, changed payloads and different chat targets", async () => {
    const key = randomUUID();
    const path = `/api/engine/chats/${chatId}/stream`;
    const request = order(key, path);
    expect(await service.acceptBuildRequest(request, chatId)).toBeNull();
    expect((await service.acceptBuildRequest(request, chatId))?.status).toBe(200);
    expect((await service.replayBuildRequest(order(key, path, { message: "Bygg samma sajt", attachments: [{ url: "https://example.test/a" }] })))?.status).toBe(409);
    expect((await service.replayBuildRequest(order(key, "/api/engine/chats/another/stream")))?.status).toBe(409);
  });
  it("allows intentionally new orders with identical text and isolates other authenticated users/projects", async () => {
    const key = randomUUID();
    expect(await service.acceptBuildRequest(order(key), chatId)).toBeNull();
    expect(await service.acceptBuildRequest(order(), chatId)).toBeNull();
    expect(await service.replayBuildRequest(order(key, undefined, undefined, "another-user"))).toBeNull();
    expect(await service.replayBuildRequest(order(key, undefined, undefined, userId, otherProjectId))).toBeNull();
  });
  it("does not reveal a chat moved outside the receipt's owned project", async () => {
    const request = order();
    await service.acceptBuildRequest(request, chatId);
    await pool.query("update engine_chats set project_id = $1 where id = $2", [otherProjectId, chatId]);
    try { expect((await service.replayBuildRequest(request))?.status).toBe(409); }
    finally { await pool.query("update engine_chats set project_id = $1 where id = $2", [projectId, chatId]); }
  });
  it("records terminal failure before a chat exists without leaving an eternal pending response", async () => {
    const request = order();
    await service.acceptBuildRequest(request);
    await service.failBuildRequest(request);
    const replay = await service.replayBuildRequest(request);
    expect(replay?.status).toBe(409);
    expect(await replay!.json()).toMatchObject({ reason: "build_request_failed" });
    expect(await service.acceptBuildRequest(order())).toBeNull();
  });
  it.each(["initial", "follow-up"])("keeps a confirmed failed %s order failed even when it is bound to an existing chat", async (kind) => {
    const request = order(randomUUID(), kind === "initial" ? "/api/engine/chats/stream" : `/api/engine/chats/${chatId}/stream`);
    await service.acceptBuildRequest(request, kind === "follow-up" ? chatId : undefined);
    if (kind === "initial") await service.bindBuildRequestChat(request, chatId);
    await service.failBuildRequest(request);
    expect(await (await service.replayBuildRequest(request))!.json()).toMatchObject({ reason: "build_request_failed" });
    expect((await service.acceptBuildRequest(request, chatId))?.status).toBe(409);
    // The failed order must not reuse an old version or erase that version.
    expect((await pool.query("select count(*)::int as n from engine_versions where chat_id = $1", [chatId])).rows[0].n).toBe(1);
    expect(await service.acceptBuildRequest(order(randomUUID(), `/api/engine/chats/${chatId}/stream`), chatId)).toBeNull();
  });
  it("persists the engine's no-artifact failure when the client never reads its error→done frames", async () => {
    const { runWithGenerationWork } = await import("../../src/lib/gen/stream/generation-work");
    const { formatSSEEvent } = await import("../../src/lib/streaming");
    const request = order(randomUUID(), `/api/engine/chats/${chatId}/stream`);
    await service.acceptBuildRequest(request, chatId);
    await runWithGenerationWork(async completion => {
      const stream = generation.createOwnEngineGenerationStream({
        requestDeadlineEpochMs: Date.now() + 60_000, chatId,
        pipelineStream: new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode(formatSSEEvent("error", { message: "Local provider refusal", code: "invalid_api_key", providerFault: true })));
          controller.close();
        } }),
        meta: { modelId: "gpt-5.4", modelTier: "max", buildProfileId: "default", buildProfileLabel: "Default", enginePath: "own-engine", thinking: false },
        engineModel: "gpt-5.4", optimizedMessage: "Local fixture", engineIntent: "website",
        buildSpec: { stage: "design" } as never, routePlan: null, resolvedScaffold: null, urlMap: {}, commitCredits: vi.fn(async () => {}),
        onConfirmedNoArtifact: () => service.failBuildRequest(request),
      });
      await completion();
      await stream.cancel(); // No reader ever consumed `done`.
    });
    const replay = await service.replayBuildRequest(request);
    expect(replay?.status).toBe(409);
    expect(await replay!.json()).toMatchObject({ reason: "build_request_failed" });
  }, 30_000);
  describe("a receipt that outlived any build", () => {
    // Its own chat: the version rows these cases add must not meet the other tests' receipts.
    const deadChat = randomUUID();
    const path = `/api/engine/chats/${deadChat}/stream`;
    const ceiling = () => service.BUILD_REQUEST_DEAD_AFTER_SECONDS + 1;
    beforeAll(async () => {
      await pool.query("insert into engine_chats (id, project_id) values ($1, $2)", [deadChat, projectId]);
      // The previous turn's version, saved long before any order below.
      await pool.query("insert into engine_versions (id, chat_id, version_number, files_json, created_at) values ($1, $2, 1, '[]', now() - interval '2 hours')", [randomUUID(), deadChat]);
    });
    afterAll(async () => {
      await pool?.query("delete from generation_billings where chat_id = $1", [deadChat]);
    });

    it("reads as failed only when its chat got nothing since, and rebuilds the same order id exactly once", async () => {
      const key = randomUUID();
      const request = order(key, path);
      expect(await service.acceptBuildRequest(request, deadChat)).toBeNull();
      expect((await service.replayBuildRequest(request))?.status).toBe(200);
      expect(await service.readBuildRequestState(userId, projectId, key, deadChat)).toBe("pending");
      await pool.query("update prompt_handoffs set created_at = now() - $2::int * interval '1 second' where id = $1", [request.id, ceiling()]);
      expect(await service.readBuildRequestState(userId, projectId, key, deadChat)).toBe("failed");
      expect(await service.replayBuildRequest(request)).toBeNull();
      const retries = await Promise.all([service.acceptBuildRequest(request, deadChat), service.acceptBuildRequest(request, deadChat)]);
      expect(retries.filter((result) => result === null)).toHaveLength(1);
      expect(retries.filter((result) => result?.status === 200)).toHaveLength(1);
      expect(await service.readBuildRequestState(userId, projectId, key, deadChat)).toBe("pending");

      // A receipt whose execution ended keeps its existing meaning, however old.
      const settledKey = randomUUID();
      const settled = order(settledKey, path);
      await service.acceptBuildRequest(settled, deadChat);
      await service.settleBuildRequest(settled);
      await pool.query("update prompt_handoffs set created_at = now() - $2::int * interval '1 second' where id = $1", [settled.id, ceiling()]);
      expect(await service.readBuildRequestState(userId, projectId, settledKey, deadChat)).toBe("unknown");
      expect((await service.acceptBuildRequest(settled, deadChat))?.status).toBe(200);
    });

    it("is never read as failed or rebuilt when its build saved and charged a version before it died (F2)", async () => {
      const key = randomUUID();
      const request = order(key, path);
      expect(await service.acceptBuildRequest(request, deadChat)).toBeNull();
      // The invocation saves its version, writes the billing marker, and dies
      // before completeBuildRequest marks the receipt.
      const versionId = randomUUID();
      await pool.query("insert into engine_versions (id, chat_id, version_number, files_json) values ($1, $2, (select coalesce(max(version_number), 0) + 1 from engine_versions where chat_id = $2), '[]')", [versionId, deadChat]);
      await pool.query(`insert into generation_billings (id, version_id, chat_id, user_id, status, credits_charged, markup_basis_points, usd_to_sek_ore, sek_per_credit_ore, pricing_version)
        values ($1, $2, $3, $4, 'charged', 7, 30000, 1050, 75, 'test')`, [randomUUID(), versionId, deadChat, userId]);
      // Then the route ceiling passes: the whole timeline moves back together.
      await pool.query("update prompt_handoffs set created_at = created_at - $2::int * interval '1 second' where id = $1", [request.id, ceiling()]);
      await pool.query("update engine_versions set created_at = created_at - $2::int * interval '1 second' where id = $1", [versionId, ceiling()]);
      await pool.query("update generation_billings set created_at = created_at - $2::int * interval '1 second' where version_id = $1", [versionId, ceiling()]);
      const before = (await pool.query("select payload, created_at from prompt_handoffs where id = $1", [request.id])).rows[0];

      expect(await service.readBuildRequestState(userId, projectId, key, deadChat)).toBe("unknown");
      expect(await (await service.replayBuildRequest(request))!.json()).toEqual({ id: deadChat, reusedBuildRequest: true });
      const retries = await Promise.all([service.acceptBuildRequest(request, deadChat), service.acceptBuildRequest(request, deadChat)]);
      expect(retries.map((result) => result?.status)).toEqual([200, 200]);
      // Not re-armed: the receipt is exactly as the dead invocation left it.
      expect((await pool.query("select payload, created_at from prompt_handoffs where id = $1", [request.id])).rows[0]).toEqual(before);

      // The charge alone is enough: without the version row it still never reads as failed.
      await pool.query("delete from engine_versions where id = $1", [versionId]);
      expect(await service.readBuildRequestState(userId, projectId, key, deadChat)).toBe("unknown");
      expect((await service.acceptBuildRequest(request, deadChat))?.status).toBe(200);
    });

    describe("when its order ends without a version (a plan, an answer, a question)", () => {
      // Its own chat: what these orders save is told from the receipt by time.
      const planChat = randomUUID();
      const planPath = `/api/engine/chats/${planChat}/stream`;
      const message = (id: string, role: string, content: string) =>
        pool.query("insert into engine_messages (id, chat_id, role, content) values ($1, $2, $3, $4)", [id, planChat, role, content]);
      /** The fixed price as credits/server.ts writes it: the order's receipt id is the idempotency key. */
      const fixedCharge = (id: string, orderId: string) =>
        pool.query("insert into transactions (id, user_id, type, amount, balance_after, description, idempotency_key) values ($1, $2, 'prompt_refine', -5, 0, 'Plan', $3)", [id, userId, orderId]);
      /** The route ceiling passes: a row moves back in time by the same amount as its receipt. */
      const age = (table: "prompt_handoffs" | "engine_messages", id: string) =>
        pool.query(`update ${table} set created_at = created_at - $2::int * interval '1 second' where id = $1`, [id, ceiling()]);
      beforeAll(async () => {
        await pool.query("insert into engine_chats (id, project_id) values ($1, $2)", [planChat, projectId]);
        await pool.query("insert into users (id, email, name, provider, email_verified) values ($1, $2, 'Kvittotest', 'email', true)", [userId, `${userId}@receipt.test`]);
      });
      afterAll(async () => {
        await pool?.query("delete from users where id = $1", [userId]); // its transactions go with it
      });

      it("is never read as failed or rebuilt when the plan was saved and charged before the invocation died", async () => {
        const key = randomUUID();
        const request = order(key, planPath);
        expect(await service.acceptBuildRequest(request, planChat)).toBeNull();
        // The invocation saves the plan as an assistant message, charges the
        // fixed price, and dies before completeBuildRequest marks the receipt.
        const [questionId, planId, chargeId] = [randomUUID(), randomUUID(), randomUUID()];
        await message(questionId, "user", "Planera en bokningssida");
        await message(planId, "assistant", "Plan: tre steg");
        await fixedCharge(chargeId, request.id);
        for (const id of [questionId, planId]) await age("engine_messages", id);
        await age("prompt_handoffs", request.id);
        const before = (await pool.query("select payload, created_at from prompt_handoffs where id = $1", [request.id])).rows[0];

        expect(await service.readBuildRequestState(userId, projectId, key, planChat)).toBe("unknown");
        expect(await (await service.replayBuildRequest(request))!.json()).toEqual({ id: planChat, reusedBuildRequest: true });
        const retries = await Promise.all([service.acceptBuildRequest(request, planChat), service.acceptBuildRequest(request, planChat)]);
        expect(retries.map((result) => result?.status)).toEqual([200, 200]);
        expect((await pool.query("select payload, created_at from prompt_handoffs where id = $1", [request.id])).rows[0]).toEqual(before);

        // The saved plan alone is enough: a free plan, or a death between the save and the charge, leaves no charge.
        await pool.query("delete from transactions where id = $1", [chargeId]);
        expect(await service.readBuildRequestState(userId, projectId, key, planChat)).toBe("unknown");
        expect((await service.acceptBuildRequest(request, planChat))?.status).toBe(200);
        // The charge alone is enough too: the message write can fail and the charge still be made.
        await pool.query("delete from engine_messages where id = $1", [planId]);
        await fixedCharge(randomUUID(), request.id);
        expect(await service.readBuildRequestState(userId, projectId, key, planChat)).toBe("unknown");
        expect((await service.acceptBuildRequest(request, planChat))?.status).toBe(200);
        expect((await pool.query("select payload, created_at from prompt_handoffs where id = $1", [request.id])).rows[0]).toEqual(before);
      });

      it("reads as failed and is rebuilt once when no plan was saved and the order was never charged", async () => {
        const key = randomUUID();
        const request = order(key, planPath);
        expect(await service.acceptBuildRequest(request, planChat)).toBeNull();
        // What the dead invocation did leave is no result: the customer's own
        // message, the notice written before a build starts, and a fixed
        // charge that belongs to another order of the same customer.
        const [questionId, noticeId] = [randomUUID(), randomUUID()];
        await message(questionId, "user", "Planera en bokningssida");
        await message(noticeId, "assistant", F3_CONTINUATION_DESIGN_ROUND_NOTICE);
        await fixedCharge(randomUUID(), order(randomUUID(), planPath).id);
        for (const id of [questionId, noticeId]) await age("engine_messages", id);
        await age("prompt_handoffs", request.id);

        expect(await service.readBuildRequestState(userId, projectId, key, planChat)).toBe("failed");
        expect(await service.replayBuildRequest(request)).toBeNull();
        const retries = await Promise.all([service.acceptBuildRequest(request, planChat), service.acceptBuildRequest(request, planChat)]);
        expect(retries.filter((result) => result === null)).toHaveLength(1);
        expect(retries.filter((result) => result?.status === 200)).toHaveLength(1);
        expect(await service.readBuildRequestState(userId, projectId, key, planChat)).toBe("pending");
      });
    });
  });
  it("observes only the matching owner/project/chat, preserving legacy and uncertain outcomes", async () => {
    const key = randomUUID();
    const request = order(key);
    await service.acceptBuildRequest(request, chatId);
    expect(await service.readBuildRequestState(userId, projectId, key, chatId)).toBe("pending");
    expect(await service.readBuildRequestState("other-user", projectId, key, chatId)).toBe("unknown");
    expect(await service.readBuildRequestState(userId, otherProjectId, key, chatId)).toBe("unknown");
    expect(await service.readBuildRequestState(userId, projectId, key, "other-chat")).toBe("unknown");
    await service.settleBuildRequest(request);
    expect(await service.readBuildRequestState(userId, projectId, key, chatId)).toBe("unknown");
    await service.completeBuildRequest(request);
    expect(await service.readBuildRequestState(userId, projectId, key, chatId)).toBe("completed");
    await service.failBuildRequest(request);
    expect(await service.readBuildRequestState(userId, projectId, key, chatId)).toBe("failed");
    await pool.query("update prompt_handoffs set payload = payload - 'pending' - 'settled' - 'failed' where id = $1", [request.id]);
    // The old chat already has a version; that cannot prove this receipt ended.
    expect(await service.readBuildRequestState(userId, projectId, key, chatId)).toBe("unknown");
    expect((await service.replayBuildRequest(request))?.status).toBe(200);
  });

  it("follows a running full order to a persisted F3 question without reading SSE or starting a second generator", async () => {
    const { runWithGenerationWork } = await import("../../src/lib/gen/stream/generation-work");
    const { formatSSEEvent } = await import("../../src/lib/streaming");
    const { followReplayedBuildRequest } = await import("../../src/lib/hooks/chat/build-request");
    const key = randomUUID();
    const request = order(key, `/api/engine/chats/${chatId}/stream`);
    expect(await service.acceptBuildRequest(request, chatId)).toBeNull();
    let generatorStarts = 0;
    let finishOriginal!: () => void;
    let work!: Promise<void>;
    let stream!: ReadableStream<Uint8Array>;
    await runWithGenerationWork(async completion => {
      generatorStarts++;
      stream = generation.createOwnEngineGenerationStream({
        requestDeadlineEpochMs: Date.now() + 60_000, chatId,
        pipelineStream: new ReadableStream({ start(controller) {
          finishOriginal = () => {
            controller.enqueue(new TextEncoder().encode(formatSSEEvent("done", {})));
            controller.close();
          };
        } }),
        meta: { modelId: "gpt-5.4", modelTier: "max", buildProfileId: "default", buildProfileLabel: "Default", enginePath: "own-engine", thinking: false },
        engineModel: "gpt-5.4", optimizedMessage: "Local fixture", engineIntent: "website",
        buildSpec: { stage: "integrations" } as never, routePlan: null, resolvedScaffold: null, urlMap: {}, commitCredits: vi.fn(async () => {}),
        onConfirmedNoArtifact: () => service.failBuildRequest(request),
        onCompleted: () => service.completeBuildRequest(request),
      });
      work = completion()!;
    });
    const auth = await import("../../src/lib/auth/auth");
    const signedIn = vi.spyOn(auth, "getCurrentUser").mockResolvedValue({ id: userId } as never);
    const statusRoute = await import("../../src/app/api/engine/chats/[chatId]/build-request/route");
    const chatRoute = await import("../../src/app/api/engine/chats/[chatId]/route");
    const oldFetch = globalThis.fetch;
    const reads: string[] = [];
    const displayed: Array<{ content: string; uiParts?: unknown[] }> = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      expect(init?.method).not.toBe("POST");
      const path = String(input); reads.push(path);
      if (path.endsWith("/build-request")) {
        return statusRoute.GET(new Request(`http://fixture.local${path}`, { headers: { "x-build-request-id": key } }), { params: Promise.resolve({ chatId }) });
      }
      return chatRoute.GET(new Request(`http://fixture.local${path}`), { params: Promise.resolve({ chatId }) });
    });
    const controller = new AbortController();
    let following: ReturnType<typeof followReplayedBuildRequest> | undefined;
    try {
      expect((await service.acceptBuildRequest(request, chatId))?.status).toBe(200);
      let observedPending!: () => void;
      const pendingObserved = new Promise<void>(resolve => { observedPending = resolve; });
      following = followReplayedBuildRequest(chatId, key, controller.signal,
        messages => { displayed.splice(0, displayed.length, ...messages); }, observedPending);
      await pendingObserved;
      expect(reads).toEqual([`/api/engine/chats/${chatId}/build-request`]);
      expect(displayed).toEqual([]);
      finishOriginal();
      finishOriginal = () => {};
      await work;
      expect(await service.readBuildRequestState(userId, projectId, key, chatId)).toBe("completed");
      await following;
      expect(displayed.some(message => message.uiParts?.some(part => (part as { type?: string }).type === "tool:awaiting-input"))).toBe(true);
      expect(displayed.map(message => message.content).join(" ")).toContain("Godkänn förslag");
      expect(generatorStarts).toBe(1);
      expect((await pool.query("select count(*)::int as n from prompt_handoffs where id = $1", [request.id])).rows[0].n).toBe(1);
    } finally {
      finishOriginal();
      await work;
      await stream.cancel(); // The browser never read the original SSE.
      controller.abort();
      await following?.catch(() => {});
      globalThis.fetch = oldFetch;
      signedIn.mockRestore();
    }
  }, 30_000);

  it("binds concurrent init and follow-up receipts to their saved versions, never a later chat version", async () => {
    const initKey = randomUUID(), followKey = randomUUID(), legacyKey = randomUUID();
    const init = order(initKey);
    const follow = order(followKey, `/api/engine/chats/${chatId}/stream`);
    const legacy = order(legacyKey);
    const initVersion = randomUUID(), followVersion = randomUUID(), otherRunVersion = randomUUID();
    await service.acceptBuildRequest(init);
    await service.bindBuildRequestChat(init, chatId);
    await service.acceptBuildRequest(follow, chatId);
    await service.acceptBuildRequest(legacy, chatId);
    await pool.query("insert into engine_versions (id, chat_id, version_number, files_json) values ($1,$4,2,'[]'),($2,$4,3,'[]'),($3,$4,4,'[]')",
      [initVersion, followVersion, otherRunVersion, chatId]);
    await Promise.all([service.completeBuildRequest(init, initVersion), service.completeBuildRequest(follow, followVersion), service.completeBuildRequest(legacy)]);
    expect(await service.readBuildRequestOutcome(userId, projectId, initKey, chatId)).toEqual({ state: "completed", versionId: initVersion });
    expect(await service.readBuildRequestOutcome(userId, projectId, followKey, chatId)).toEqual({ state: "completed", versionId: followVersion });
    expect(await service.readBuildRequestOutcome(userId, projectId, legacyKey, chatId)).toEqual({ state: "completed" });
    expect(await service.readBuildRequestOutcome("other-user", projectId, initKey, chatId)).toEqual({ state: "unknown" });
    expect(await service.readBuildRequestOutcome(userId, otherProjectId, initKey, chatId)).toEqual({ state: "unknown" });
    expect(await service.readBuildRequestOutcome(userId, projectId, initKey, "other-chat")).toEqual({ state: "unknown" });
  });

  it("replays a persisted F3 approval close-out with no integrations or original SSE reader", async () => {
    const { prepareF3ApprovalBuildRound } = await import("../../src/lib/api/engine/chats/chat-message-stream/f3-continuation-phase");
    const { F3_APPROVAL_NOTHING_TO_BUILD_MESSAGE } = await import("../../src/lib/gen/stream/f3-continuation");
    const key = randomUUID(), request = order(key, `/api/engine/chats/${chatId}/stream`);
    await service.acceptBuildRequest(request, chatId);
    const before = (await pool.query("select count(*)::int as n from engine_versions where chat_id = $1", [chatId])).rows[0].n;
    const onCompleted = vi.fn(() => service.completeBuildRequest(request));
    const response = await prepareF3ApprovalBuildRound({
      f3ApprovalBuildRound: true,
      f3ContinuationDecision: { replyIntent: "approve", markerMessageId: "fixture-empty-marker", markerParentVersionId: null,
        markerSuggestedProviders: [], markerRequestedEnvKeys: [], markerToolOnlyRounds: 1 },
      engineChat: { id: chatId, project_id: projectId, orchestration_snapshot: null, messages: [] } as never,
      chatId, previousFiles: [], optimizedMessage: "Godkänn förslag", promptStartedAt: Date.now(),
      req: new Request("https://fixture.local/stream"), attachSessionCookie: response => response, onCompleted,
    });
    expect(response).toBeInstanceOf(Response);
    await (response as Response).body?.cancel();
    await service.settleBuildRequest(request);
    const saved = await pool.query("select id from engine_messages where chat_id = $1 and role = 'assistant' and content = $2", [chatId, F3_APPROVAL_NOTHING_TO_BUILD_MESSAGE]);
    expect(saved.rows).toHaveLength(1);
    expect(await service.readBuildRequestOutcome(userId, projectId, key, chatId)).toEqual({ state: "completed" });
    expect(onCompleted).toHaveBeenCalledOnce();
    expect((await pool.query("select count(*)::int as n from engine_versions where chat_id = $1", [chatId])).rows[0].n).toBe(before);
  });

  describe("H24: Avbryt and a customer who comes back", () => {
    // Its own chat: the newest-order read must not meet the other tests' receipts.
    const stopChat = randomUUID();
    const stopPath = `/api/engine/chats/${stopChat}/stream`;
    const userLock = { chatId: userId, token: "user-lock-token", scope: "user" as const };
    const chatLock = { chatId: stopChat, token: "chat-lock-token" };
    beforeAll(async () => {
      await pool.query("insert into engine_chats (id, project_id) values ($1, $2)", [stopChat, projectId]);
    });

    it("stores what Avbryt and a return need at admission, and binds a new site's chat lock later", async () => {
      const key = randomUUID();
      const request = order(key);
      expect(await service.acceptBuildRequest(request, undefined, { userLock, message: "Bygg ett kafé", newSite: true })).toBeNull();
      await service.bindBuildRequestChat(request, stopChat, chatLock);
      const row = (await pool.query("select prompt, payload from prompt_handoffs where id = $1", [request.id])).rows[0];
      expect(row.prompt).toBe("Bygg ett kafé");
      expect(row.payload).toMatchObject({ pending: true, requestKey: key, newSite: true, chatId: stopChat, userLock, chatLock });
      expect(await service.readLatestBuildRequest(userId, projectId, stopChat)).toEqual({
        state: "pending", buildRequestId: key, newSite: true, message: "Bygg ett kafé",
      });
      expect(await service.readLatestBuildRequest("other-user", projectId, stopChat)).toEqual({ state: "none" });
      await service.completeBuildRequest(request, undefined);
    });

    it("flags a running order for every instance, hands back its locks, and is harmless when repeated", async () => {
      const key = randomUUID();
      const request = order(key, stopPath);
      await service.acceptBuildRequest(request, stopChat, { userLock, chatLock, message: "Ändra rubriken" });
      expect(await service.readBuildStopRequested(request)).toBe(false);
      // Another user with the same order id reaches nothing (their stop is a tombstone under their own id).
      const foreign = order(key, stopPath, undefined, "other-user");
      expect(await service.stopBuildRequest("other-user", projectId, key, stopChat)).toEqual({ id: foreign.id, stopped: true, locks: [] });
      expect(await service.readBuildStopRequested(request)).toBe(false);

      const first = await service.stopBuildRequest(userId, projectId, key, stopChat);
      expect(first).toEqual({ id: request.id, stopped: true, locks: [chatLock, userLock] });
      expect(await service.readBuildStopRequested(request)).toBe(true);
      expect(await service.stopBuildRequest(userId, projectId, key, stopChat)).toEqual(first);
      expect(await service.readLatestBuildRequest(userId, projectId, stopChat)).toMatchObject({ state: "pending", stopped: true });

      // The stopped build ends the way it always did.
      await service.failBuildRequest(request);
      await service.settleBuildRequest(request);
      expect(await service.readLatestBuildRequest(userId, projectId, stopChat)).toMatchObject({ state: "failed", stopped: true });
    });

    it("after the build is done, answers with its outcome and hands back no locks", async () => {
      const key = randomUUID();
      const request = order(key, stopPath);
      await service.acceptBuildRequest(request, stopChat, { userLock, chatLock });
      const versionId = randomUUID();
      await service.completeBuildRequest(request, versionId);
      expect(await service.stopBuildRequest(userId, projectId, key, stopChat)).toEqual({
        id: request.id, stopped: false, locks: [], outcome: { state: "completed", versionId },
      });
      expect(await service.readBuildStopRequested(request)).toBe(false);
    });

    it("leaves a tombstone for an order the server has not admitted, so the late request builds nothing", async () => {
      const key = randomUUID();
      const request = order(key);
      expect(await service.stopBuildRequest(userId, projectId, key, null)).toEqual({ id: request.id, stopped: true, locks: [] });
      expect((await service.acceptBuildRequest(request, undefined, { userLock }))?.status).toBe(409);
      expect((await service.replayBuildRequest(request))?.status).toBe(409);
      expect((await pool.query("select count(*)::int as n from prompt_handoffs where id = $1", [request.id])).rows[0].n).toBe(1);
    });
  });
});
