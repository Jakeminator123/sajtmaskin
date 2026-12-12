import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getRedis = vi.hoisted(() => vi.fn());
const lockConfig = vi.hoisted(() => ({ REDIS_KEY_PREFIX: "test:" }));

vi.mock("@/lib/data/redis", () => ({ getRedis }));
vi.mock("@/lib/config", () => lockConfig);

import { ENGINE_ROUTE_BUDGET_SECONDS } from "@/lib/gen/defaults";

import {
  acquireChatGenerationLock,
  acquireUserGenerationLock,
  bindUserGenerationLockToResponse,
  CHAT_GENERATION_LOCK_RENEW_FOR_MS,
  CHAT_GENERATION_LOCK_RENEW_MS,
  CHAT_GENERATION_LOCK_TTL_SECONDS,
  CHAT_WRITE_LOCK_TTL_SECONDS,
  isChatGenerationLockHeld,
  USER_GENERATION_LOCK_TTL_SECONDS,
  bindChatGenerationLockToResponse,
  chatGenerationLockFailureResponse,
  releaseChatGenerationLock,
  renewChatGenerationLock,
  resetChatGenerationLocksForTests,
  withChatWriteLock,
  type AcquireChatGenerationLockResult,
  type ChatGenerationLock,
} from "./generation-lock";

function expectAcquired(result: AcquireChatGenerationLockResult): ChatGenerationLock {
  expect(result).toEqual(expect.objectContaining({ status: "acquired" }));
  if (result.status !== "acquired") {
    throw new Error(`expected acquired, got ${result.status}`);
  }
  return result.lock;
}

describe("chat generation lock", () => {
  beforeEach(() => {
    getRedis.mockReturnValue(null);
    resetChatGenerationLocksForTests();
  });

  afterEach(() => {
    resetChatGenerationLocksForTests();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("låter bara en lock-hållare per chat i samma process", async () => {
    const first = expectAcquired(await acquireChatGenerationLock("chat-a"));
    expect(await acquireChatGenerationLock("chat-a")).toEqual({ status: "held" });
    await releaseChatGenerationLock(first);
    expectAcquired(await acquireChatGenerationLock("chat-a"));
  });

  it("isolerar olika chattar", async () => {
    expectAcquired(await acquireChatGenerationLock("chat-a"));
    expectAcquired(await acquireChatGenerationLock("chat-b"));
  });

  it("rapporterar unavailable när Redis är konfigurerad men SET kastar", async () => {
    getRedis.mockReturnValue({
      set: vi.fn().mockRejectedValue(new Error("redis down")),
    });
    expect(await acquireChatGenerationLock("chat-redis-down")).toEqual({
      status: "unavailable",
    });
  });

  it("en skrivare som inte är ett bygge skriver aldrig medan bygget håller chattlåset", async () => {
    const build = expectAcquired(await acquireChatGenerationLock("chat-write"));
    const write = vi.fn(async () => "saved");
    expect(await withChatWriteLock("chat-write", write)).toEqual({ status: "held" });
    expect(write).not.toHaveBeenCalled();
    // Refusing must not take or drop the build's lock.
    expect(await acquireChatGenerationLock("chat-write")).toEqual({ status: "held" });
    await releaseChatGenerationLock(build);
    expect(await withChatWriteLock("chat-write", write)).toEqual({ status: "written", value: "saved" });
    expectAcquired(await acquireChatGenerationLock("chat-write"));
  });

  it("stänger luckan: ett bygge som startar medan skrivaren sparar får 409, och låset släpps när sparningen är klar", async () => {
    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => { finishSave = resolve; });
    const write = withChatWriteLock("chat-gap", async () => {
      await saving;
      return "v2";
    });
    // The build arrives between the writer's check and its save.
    await Promise.resolve();
    expect(await acquireChatGenerationLock("chat-gap")).toEqual({ status: "held" });
    finishSave();
    expect(await write).toEqual({ status: "written", value: "v2" });
    expectAcquired(await acquireChatGenerationLock("chat-gap"));
  });

  it("två samtidiga skrivare i samma chatt: exakt en sparar", async () => {
    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => { finishSave = resolve; });
    const saves: string[] = [];
    const writer = (name: string) => withChatWriteLock("chat-race", async () => {
      await saving;
      saves.push(name);
      return name;
    });
    const both = Promise.all([writer("restore"), writer("files")]);
    finishSave();
    const results = await both;
    expect(results.filter((result) => result.status === "written")).toHaveLength(1);
    expect(results.filter((result) => result.status === "held")).toHaveLength(1);
    expect(saves).toHaveLength(1);
  });

  it("en andra skrivare som kommer medan den första sparar får held och skriver inget, och låset är fritt efteråt", async () => {
    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => { finishSave = resolve; });
    let entered!: () => void;
    const firstIsSaving = new Promise<void>((resolve) => { entered = resolve; });
    const first = withChatWriteLock("chat-overlap", async () => {
      entered();
      await saving;
      return "restore";
    });
    await firstIsSaving;
    const secondWrite = vi.fn(async () => "files");
    expect(await withChatWriteLock("chat-overlap", secondWrite)).toEqual({ status: "held" });
    expect(secondWrite).not.toHaveBeenCalled();
    finishSave();
    expect(await first).toEqual({ status: "written", value: "restore" });
    expect(await withChatWriteLock("chat-overlap", secondWrite)).toEqual({ status: "written", value: "files" });
  });

  it("släpper låset när sparningen kastar, och felet når anroparen", async () => {
    await expect(withChatWriteLock("chat-throw", async () => {
      throw new Error("db down");
    })).rejects.toThrow("db down");
    expectAcquired(await acquireChatGenerationLock("chat-throw"));
  });

  it("en skrivare som dör mitt i sparningen spärrar bara byggen i skrivarens korta TTL", async () => {
    vi.useFakeTimers();
    void withChatWriteLock("chat-crash", () => new Promise<never>(() => {}));
    await Promise.resolve();
    expect(await acquireChatGenerationLock("chat-crash")).toEqual({ status: "held" });
    vi.advanceTimersByTime(CHAT_WRITE_LOCK_TTL_SECONDS * 1000 + 1);
    expect(CHAT_WRITE_LOCK_TTL_SECONDS).toBeLessThan(CHAT_GENERATION_LOCK_TTL_SECONDS);
    expectAcquired(await acquireChatGenerationLock("chat-crash"));
  });

  it("i Redis: samma chattnyckel med SET NX och kort TTL, kontrollerad release, och ett bygge och en skrivare samtidigt ger exakt en vinnare", async () => {
    const values = new Map<string, string>();
    const set = vi.fn(async (key: string, token: string) => {
      if (values.has(key)) return null;
      values.set(key, token);
      return "OK";
    });
    const evaluate = vi.fn(async (_script: string, _count: number, key: string, token: string) => {
      if (values.get(key) !== token) return 0;
      values.delete(key);
      return 1;
    });
    getRedis.mockReturnValue({ set, eval: evaluate });

    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => { finishSave = resolve; });
    const write = vi.fn(async () => { await saving; return "v2"; });
    const [written, build] = await Promise.all([
      withChatWriteLock("chat-redis", write),
      (async () => {
        await Promise.resolve();
        const result = await acquireChatGenerationLock("chat-redis");
        finishSave();
        return result;
      })(),
    ]);
    expect(written).toEqual({ status: "written", value: "v2" });
    expect(build).toEqual({ status: "held" });
    expect(set).toHaveBeenCalledWith(
      "test:generation-lock:chat-redis", expect.any(String), "EX", CHAT_WRITE_LOCK_TTL_SECONDS, "NX",
    );
    expect(values.has("test:generation-lock:chat-redis")).toBe(false);

    const holder = expectAcquired(await acquireChatGenerationLock("chat-redis"));
    expect(await withChatWriteLock("chat-redis", write)).toEqual({ status: "held" });
    expect(write).toHaveBeenCalledOnce();
    expect(values.get("test:generation-lock:chat-redis")).toBe(holder.token);
  });

  it("i Redis: ett Redis-fel skriver utan lås, som den läsande kontrollen gjorde förut", async () => {
    getRedis.mockReturnValue({ set: vi.fn().mockRejectedValue(new Error("redis down")), eval: vi.fn() });
    expect(await withChatWriteLock("chat-redis-down", async () => "saved")).toEqual({
      status: "written", value: "saved",
    });
  });

  it("läser om chattens lås hålls utan att ta det; ett Redis-fel läses som hållet", async () => {
    expect(await isChatGenerationLockHeld("chat-read")).toBe(false);
    const holder = expectAcquired(await acquireChatGenerationLock("chat-read"));
    expect(await isChatGenerationLockHeld("chat-read")).toBe(true);
    expect(await isChatGenerationLockHeld("chat-other")).toBe(false);
    await releaseChatGenerationLock(holder);
    expect(await isChatGenerationLockHeld("chat-read")).toBe(false);

    const exists = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockRejectedValueOnce(new Error("redis down"));
    getRedis.mockReturnValue({ exists });
    expect(await isChatGenerationLockHeld("chat-redis")).toBe(true);
    expect(await isChatGenerationLockHeld("chat-redis")).toBe(false);
    expect(await isChatGenerationLockHeld("chat-redis")).toBe(true);
    expect(exists).toHaveBeenCalledWith("test:generation-lock:chat-redis");
  });

  it("mappar held till 409 och unavailable till 503", async () => {
    const held = chatGenerationLockFailureResponse("held");
    expect(held.status).toBe(409);
    expect(await held.json()).toMatchObject({ reason: "generation_in_progress" });
    const unavailable = chatGenerationLockFailureResponse("unavailable");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ reason: "generation_lock_unavailable" });
    const withChat = chatGenerationLockFailureResponse("unavailable", { chatId: "chat-created" });
    expect(await withChat.json()).toMatchObject({ chatId: "chat-created" });
  });

  it("släpper JSON-svar omedelbart så nästa generation kan starta", async () => {
    const lock = expectAcquired(await acquireChatGenerationLock("chat-json"));
    const response = bindChatGenerationLockToResponse(
      new Response(JSON.stringify({ error: "nope" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
      lock,
    );
    expect(response.status).toBe(409);
    await Promise.resolve();
    expectAcquired(await acquireChatGenerationLock("chat-json"));
  });

  it("håller locken tills SSE-bodyn stängs", async () => {
    const lock = expectAcquired(await acquireChatGenerationLock("chat-sse"));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: delta\ndata: x\n\n"));
        controller.close();
      },
    });
    const response = bindChatGenerationLockToResponse(
      new Response(stream, { headers: { "content-type": "text/event-stream" } }),
      lock,
    );
    expect(await acquireChatGenerationLock("chat-sse")).toEqual({ status: "held" });
    await response.text();
    await vi.waitFor(async () => {
      expectAcquired(await acquireChatGenerationLock("chat-sse"));
    });
  });

  it("resetChatGenerationLocksForTests släpper olästa SSE-lås", async () => {
    const lock = expectAcquired(await acquireChatGenerationLock("chat-unread"));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: delta\ndata: x\n\n"));
        controller.close();
      },
    });
    bindChatGenerationLockToResponse(
      new Response(stream, { headers: { "content-type": "text/event-stream" } }),
      lock,
    );
    expect(await acquireChatGenerationLock("chat-unread")).toEqual({ status: "held" });
    resetChatGenerationLocksForTests();
    expectAcquired(await acquireChatGenerationLock("chat-unread"));
  });
});


describe("durable account lease ownership", () => {
  beforeEach(() => { getRedis.mockReturnValue(null); resetChatGenerationLocksForTests(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); resetChatGenerationLocksForTests(); });

  it("an expired holder cannot release a replacement lease", async () => {
    vi.useFakeTimers();
    const stale = expectAcquired(await acquireUserGenerationLock("user-a"));
    vi.advanceTimersByTime(USER_GENERATION_LOCK_TTL_SECONDS * 1000 + 1);
    const current = expectAcquired(await acquireUserGenerationLock("user-a"));
    await releaseChatGenerationLock(stale);
    expect(await acquireUserGenerationLock("user-a")).toEqual({ status: "held" });
    await releaseChatGenerationLock(current);
    expectAcquired(await acquireUserGenerationLock("user-a"));
  });

  it("uses a distinct Redis account key and atomic compare-and-delete on release", async () => {
    const values = new Map<string, string>();
    const set = vi.fn(async (key: string, token: string) => {
      if (values.has(key)) return null;
      values.set(key, token);
      return "OK";
    });
    const evaluate = vi.fn(async (_script: string, _count: number, key: string, token: string) => {
      if (values.get(key) !== token) return 0;
      values.delete(key);
      return 1;
    });
    getRedis.mockReturnValue({ set, eval: evaluate });
    const first = expectAcquired(await acquireUserGenerationLock("account/a"));
    expect(set).toHaveBeenCalledWith(
      "sajtmaskin:shared-entitlement:user-generation-lock:account%2Fa", first.token, "EX", USER_GENERATION_LOCK_TTL_SECONDS, "NX",
    );
    expectAcquired(await acquireChatGenerationLock("account/a"));
    values.set("sajtmaskin:shared-entitlement:user-generation-lock:account%2Fa", "new-owner");
    await releaseChatGenerationLock(first);
    expect(evaluate).toHaveBeenCalledWith(
      'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
      1, "sajtmaskin:shared-entitlement:user-generation-lock:account%2Fa", first.token,
    );
    expect(await acquireUserGenerationLock("account/a")).toEqual({ status: "held" });
  });

  it("shares account admission across preview/prod module instances while preserving chat namespaces", async () => {
    // Two module instances model separate workers with different runtime
    // prefixes. Only their durable Redis store is shared, as deployments must be.
    const values = new Map<string, string>();
    const set = vi.fn(async (key: string, token: string) => {
      if (values.has(key)) return null;
      values.set(key, token);
      return "OK";
    });
    const evaluate = vi.fn(async (_script: string, _count: number, key: string, token: string) => {
      if (values.get(key) !== token) return 0;
      values.delete(key);
      return 1;
    });
    getRedis.mockReturnValue({ set, eval: evaluate });
    try {
      lockConfig.REDIS_KEY_PREFIX = "preview:";
      vi.stubEnv("VERCEL_ENV", "preview");
      vi.resetModules();
      const preview = await import("./generation-lock");
      lockConfig.REDIS_KEY_PREFIX = "prod:";
      vi.stubEnv("VERCEL_ENV", "production");
      vi.resetModules();
      const production = await import("./generation-lock");

      const previewHolder = expectAcquired(await preview.acquireUserGenerationLock("shared-user"));
      expect(await production.acquireUserGenerationLock("shared-user")).toEqual({ status: "held" });
      expectAcquired(await preview.acquireChatGenerationLock("same-chat"));
      expectAcquired(await production.acquireChatGenerationLock("same-chat"));
      expect(values.has("preview:generation-lock:same-chat")).toBe(true);
      expect(values.has("prod:generation-lock:same-chat")).toBe(true);

      // Expiry/reacquisition in the other deployment must also be ownership-safe.
      const accountKey = "sajtmaskin:shared-entitlement:user-generation-lock:shared-user";
      values.delete(accountKey);
      const productionHolder = expectAcquired(await production.acquireUserGenerationLock("shared-user"));
      await preview.releaseChatGenerationLock(previewHolder);
      expect(values.get(accountKey)).toBe(productionHolder.token);
      expect(await preview.acquireUserGenerationLock("shared-user")).toEqual({ status: "held" });
      await production.releaseChatGenerationLock(productionHolder);
      expectAcquired(await preview.acquireUserGenerationLock("shared-user"));
    } finally {
      lockConfig.REDIS_KEY_PREFIX = "test:";
      vi.resetModules();
    }
  });

  it("retains an untracked canceled stream until expiry rather than reopening admission", async () => {
    const lock = expectAcquired(await acquireUserGenerationLock("user-cancel"));
    const response = bindUserGenerationLockToResponse(
      new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } }), lock,
    );
    await response.body!.cancel();
    expect(await acquireUserGenerationLock("user-cancel")).toEqual({ status: "held" });
  });

  it("releases normal account stream completion", async () => {
    const lock = expectAcquired(await acquireUserGenerationLock("user-done"));
    const response = bindUserGenerationLockToResponse(
      new Response("data: done\n\n", { headers: { "content-type": "text/event-stream" } }), lock,
    );
    await response.text();
    expectAcquired(await acquireUserGenerationLock("user-done"));
  });
});

/** Redis double that honours `EX` and the owner-checked renew/release scripts. */
function expiringRedis() {
  const values = new Map<string, { token: string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = values.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      values.delete(key);
      return undefined;
    }
    return entry;
  };
  const set = vi.fn(async (key: string, token: string, _ex: string, ttl: number) => {
    if (live(key)) return null;
    values.set(key, { token, expiresAt: Date.now() + ttl * 1000 });
    return "OK";
  });
  const evaluate = vi.fn(async (script: string, _count: number, key: string, token: string, ttl?: string) => {
    const entry = live(key);
    if (!entry || entry.token !== token) return 0;
    if (script.includes('"expire"')) {
      entry.expiresAt = Date.now() + Number(ttl) * 1000;
      return 1;
    }
    values.delete(key);
    return 1;
  });
  const renewCallsFor = (token: string) =>
    evaluate.mock.calls.filter(([script, , , callToken]) => script.includes('"expire"') && callToken === token);
  return { client: { set, eval: evaluate }, values, live, renewCallsFor };
}

const BUILD_KEY = (chatId: string) => `test:generation-lock:${chatId}`;

/**
 * A process that dies runs no more timers. `vi.clearAllTimers()` would also
 * move the fake clock back, so stop exactly the renewal timers started from now on.
 */
function trackRenewalTimers() {
  const started = vi.spyOn(globalThis, "setInterval");
  return {
    die() {
      for (const result of started.mock.results) {
        if (result.type === "return") clearInterval(result.value as ReturnType<typeof setInterval>);
      }
      started.mockRestore();
    },
  };
}

describe("byggets lås gäller hela bygget", () => {
  beforeEach(() => {
    getRedis.mockReturnValue(null);
    resetChatGenerationLocksForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetChatGenerationLocksForTests();
    vi.useRealTimers();
  });

  it("ruttens maxDuration och låsets förnyelse kommer från samma värde", () => {
    // Both build routes' baked literal (written by `route-timeouts:sync`) is the
    // value the lock renews for; a change to either side alone turns this red.
    for (const route of [
      "src/app/api/engine/chats/stream/route.ts",
      "src/app/api/engine/chats/[chatId]/stream/route.ts",
    ]) {
      const source = readFileSync(resolve(route), "utf8");
      const literal = source.match(/export const maxDuration = (\d+);/);
      expect(literal, route).not.toBeNull();
      expect(Number(literal![1]), route).toBe(ENGINE_ROUTE_BUDGET_SECONDS);
    }
    expect(CHAT_GENERATION_LOCK_RENEW_FOR_MS).toBe(ENGINE_ROUTE_BUDGET_SECONDS * 1000);
    // Two renewals in a row may fail before a live build's lock lapses.
    expect(CHAT_GENERATION_LOCK_RENEW_MS * 2).toBeLessThan(CHAT_GENERATION_LOCK_TTL_SECONDS * 1000);
    // The account lock is not renewed: its fixed TTL must outlive the route.
    expect(USER_GENERATION_LOCK_TTL_SECONDS).toBeGreaterThan(ENGINE_ROUTE_BUDGET_SECONDS);
  });

  it.each(["minnet", "Redis"] as const)(
    "%s: ett bygge som pågår längre än den gamla livslängden (720 s) äger låset ruttens hela tid, och en skrivare nekas",
    async (store) => {
      const redis = expiringRedis();
      if (store === "Redis") getRedis.mockReturnValue(redis.client);
      // 945 s: the slowest first builds measured on staging (715-915 s), within the route's 950 s.
      const buildSeconds = 945;
      const build = expectAcquired(await acquireChatGenerationLock("chat-long"));
      await vi.advanceTimersByTimeAsync(buildSeconds * 1000);

      expect(await acquireChatGenerationLock("chat-long")).toEqual({ status: "held" });
      const write = vi.fn(async () => "quick-edit");
      expect(await withChatWriteLock("chat-long", write)).toEqual({ status: "held" });
      expect(write).not.toHaveBeenCalled();
      if (store === "Redis") expect(redis.live(BUILD_KEY("chat-long"))?.token).toBe(build.token);

      await releaseChatGenerationLock(build);
      expect(await withChatWriteLock("chat-long", write)).toEqual({ status: "written", value: "quick-edit" });
      expect(buildSeconds).toBeLessThan(ENGINE_ROUTE_BUDGET_SECONDS);
    },
  );

  it.each(["klart", "fel", "avbrutet"] as const)(
    "ett bygge som slutar (%s) släpper låset som förut, och förnyelsen slutar med det",
    async (ending) => {
      const redis = expiringRedis();
      getRedis.mockReturnValue(redis.client);
      const build = expectAcquired(await acquireChatGenerationLock("chat-end"));
      await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_RENEW_MS);
      expect(redis.renewCallsFor(build.token)).toHaveLength(1);

      if (ending === "klart") {
        const response = bindChatGenerationLockToResponse(
          new Response("data: done\n\n", { headers: { "content-type": "text/event-stream" } }), build,
        );
        await response.text();
      } else if (ending === "fel") {
        bindChatGenerationLockToResponse(
          new Response(new ReadableStream({ start(controller) { controller.error(new Error("boom")); } }), {
            headers: { "content-type": "text/event-stream" },
          }),
          build,
        );
      } else {
        // Avbryt (build-stop.ts) releases by the token stored on the receipt.
        await releaseChatGenerationLock({ chatId: build.chatId, token: build.token });
      }
      await vi.advanceTimersByTimeAsync(0);

      expect(redis.live(BUILD_KEY("chat-end"))).toBeUndefined();
      const next = expectAcquired(await acquireChatGenerationLock("chat-end"));
      await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_RENEW_MS * 3);
      expect(redis.renewCallsFor(build.token)).toHaveLength(1);
      expect(redis.live(BUILD_KEY("chat-end"))?.token).toBe(next.token);
    },
  );

  it.each(["minnet", "Redis"] as const)(
    "%s: en process som dör utan att släppa låser chatten högst CHAT_GENERATION_LOCK_TTL_SECONDS (180 s)",
    async (store) => {
      if (store === "Redis") getRedis.mockReturnValue(expiringRedis().client);
      expect(CHAT_GENERATION_LOCK_TTL_SECONDS).toBe(180);
      const instance = trackRenewalTimers();
      expectAcquired(await acquireChatGenerationLock("chat-crash-build"));
      await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_RENEW_MS * 2);
      // The process dies: its renewal stops, and nothing releases.
      instance.die();
      await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_TTL_SECONDS * 1000 - 1_000);
      expect(await acquireChatGenerationLock("chat-crash-build")).toEqual({ status: "held" });
      await vi.advanceTimersByTimeAsync(1_001);
      expectAcquired(await acquireChatGenerationLock("chat-crash-build"));
    },
  );

  it("en process som lever men aldrig släpper: förnyelsen slutar efter ruttens tid, låset är fritt senast en TTL senare", async () => {
    const redis = expiringRedis();
    getRedis.mockReturnValue(redis.client);
    const leaked = expectAcquired(await acquireChatGenerationLock("chat-leak"));
    await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_RENEW_FOR_MS - 1_000);
    expect(await acquireChatGenerationLock("chat-leak")).toEqual({ status: "held" });
    await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_TTL_SECONDS * 1000 + CHAT_GENERATION_LOCK_RENEW_MS);
    const renewals = redis.renewCallsFor(leaked.token).length;
    expectAcquired(await acquireChatGenerationLock("chat-leak"));
    await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_RENEW_MS * 3);
    expect(redis.renewCallsFor(leaked.token)).toHaveLength(renewals);
  });

  it("Redis: den som inte längre äger låset kan inte förnya eller släppa någon annans lås", async () => {
    const redis = expiringRedis();
    getRedis.mockReturnValue(redis.client);
    const stale = expectAcquired(await acquireChatGenerationLock("chat-owner"));
    // Avbryt on another instance releases the stale build's key; a new build takes it.
    redis.values.delete(BUILD_KEY("chat-owner"));
    const current = expectAcquired(await acquireChatGenerationLock("chat-owner"));
    const expiresAt = redis.live(BUILD_KEY("chat-owner"))!.expiresAt;

    await vi.advanceTimersByTimeAsync(1_000);
    expect(await renewChatGenerationLock(stale)).toBe(false);
    expect(redis.live(BUILD_KEY("chat-owner"))?.expiresAt).toBe(expiresAt);
    await releaseChatGenerationLock(stale);
    expect(redis.live(BUILD_KEY("chat-owner"))?.token).toBe(current.token);

    // A build whose key now belongs to someone else stops renewing after the
    // first refusal, and never touches the other holder's key.
    const replaced = expectAcquired(await acquireChatGenerationLock("chat-owner-2"));
    redis.values.set(BUILD_KEY("chat-owner-2"), { token: "other", expiresAt: Date.now() + 180_000 });
    const otherExpiresAt = redis.live(BUILD_KEY("chat-owner-2"))!.expiresAt;
    await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_RENEW_MS * 2);
    expect(redis.renewCallsFor(replaced.token)).toHaveLength(1);
    expect(redis.live(BUILD_KEY("chat-owner-2"))).toEqual({ token: "other", expiresAt: otherExpiresAt });

    // The owner renews and keeps it past the old TTL.
    expect(await renewChatGenerationLock(current)).toBe(true);
    await vi.advanceTimersByTimeAsync(800_000);
    expect(redis.live(BUILD_KEY("chat-owner"))?.token).toBe(current.token);
  });

  it("minnet: den som inte längre äger låset kan inte förnya eller släppa någon annans lås", async () => {
    const instance = trackRenewalTimers();
    const stale = expectAcquired(await acquireChatGenerationLock("chat-owner-mem"));
    instance.die();
    await vi.advanceTimersByTimeAsync(CHAT_GENERATION_LOCK_TTL_SECONDS * 1000 + 1);
    const current = expectAcquired(await acquireChatGenerationLock("chat-owner-mem"));
    expect(await renewChatGenerationLock(stale)).toBe(false);
    await releaseChatGenerationLock(stale);
    expect(await acquireChatGenerationLock("chat-owner-mem")).toEqual({ status: "held" });
    expect(await renewChatGenerationLock(current)).toBe(true);
  });
});
