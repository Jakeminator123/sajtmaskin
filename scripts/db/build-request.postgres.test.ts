// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "../../src/lib/db/schema";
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
  });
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
    const { createOwnEngineGenerationStream } = await import("../../src/lib/providers/own-engine/generation-stream");
    const { formatSSEEvent } = await import("../../src/lib/streaming");
    const request = order(randomUUID(), `/api/engine/chats/${chatId}/stream`);
    await service.acceptBuildRequest(request, chatId);
    await runWithGenerationWork(async completion => {
      const stream = createOwnEngineGenerationStream({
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
});
