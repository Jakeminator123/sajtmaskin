import { beforeEach, describe, expect, it, vi } from "vitest";

// F-14: den versionerade cachen. En läsning som hämtade databasen före en
// skrivning får inte lägga tillbaka sin gamla kopia efter skrivarens nollning.

const store = vi.hoisted(() => new Map<string, string>());
const control = vi.hoisted(() => ({ failReads: false, hangBumps: false }));

vi.mock("@/lib/config", () => ({
  FEATURES: { useRedisCache: true },
  REDIS_CONFIG: { url: "redis://test", host: "test", port: 6379, username: "", password: "" },
  REDIS_KEY_PREFIX: "test:",
}));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn() }));
vi.mock("ioredis", () => {
  class FakeRedis {
    on() {
      return this;
    }
    async mget(...keys: string[]) {
      if (control.failReads) throw new Error("redis down");
      return keys.map((key) => store.get(key) ?? null);
    }
    async setex(key: string, _ttl: number, value: string) {
      store.set(key, value);
      return "OK";
    }
    pipeline() {
      const ops: Array<[string, string]> = [];
      const pipeline = {
        set(key: string, value: string) {
          ops.push([key, value]);
          return pipeline;
        },
        async exec() {
          if (control.hangBumps) return new Promise<never>(() => undefined);
          for (const [key, value] of ops) store.set(key, value);
          return ops.map(() => [null, "OK"] as [null, string]);
        },
      };
      return pipeline;
    }
  }
  return { default: FakeRedis };
});

const {
  bumpCacheVersions,
  cacheUserAuditList,
  getCachedUserAuditList,
  invalidateUserAuditCache,
  readVersionedCache,
  writeVersionedCache,
} = await import("./redis");

beforeEach(() => {
  store.clear();
  control.failReads = false;
  control.hangBumps = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("versioned cache", () => {
  it("serves an entry written under the current versions", async () => {
    const first = await readVersionedCache("list:u1", ["owner:u1"]);
    expect(first.hit).toBe(false);

    await writeVersionedCache("list:u1", first.stamp, ["a"], 120);

    await expect(readVersionedCache("list:u1", ["owner:u1"])).resolves.toMatchObject({
      hit: true,
      value: ["a"],
    });
  });

  // Racet F-14 gällde: läsaren tar sin version, skrivaren committar och
  // nollar, läsaren skriver sedan tillbaka det den läste före skrivningen.
  it("never serves a write-back from a read that started before the bump", async () => {
    const before = await readVersionedCache("list:u1", ["owner:u1"]);
    await bumpCacheVersions(["owner:u1"]);
    await writeVersionedCache("list:u1", before.stamp, ["stale"], 120);

    const after = await readVersionedCache("list:u1", ["owner:u1"]);
    expect(after.hit).toBe(false);
  });

  it("kills every entry that depends on a bumped version, whatever its key", async () => {
    const withGuestCookie = await readVersionedCache("list:u1:s9", ["owner:u1", "session:s9"]);
    await writeVersionedCache("list:u1:s9", withGuestCookie.stamp, ["x"], 120);

    await bumpCacheVersions(["owner:u1"]);

    await expect(readVersionedCache("list:u1:s9", ["owner:u1", "session:s9"])).resolves.toMatchObject({
      hit: false,
    });
  });

  it("writes nothing back when Redis could not be read", async () => {
    control.failReads = true;
    const read = await readVersionedCache("list:u1", ["owner:u1"]);
    expect(read).toEqual({ hit: false, stamp: null });

    await writeVersionedCache("list:u1", read.stamp, ["x"], 120);
    expect(store.size).toBe(0);
  });

  // Skrivaren väntar på höjningen: ett Redis som inte svarar får inte hålla
  // kvar sparningen längre än gränsen.
  it("stops waiting for a bump that Redis never answers", async () => {
    vi.useFakeTimers();
    try {
      control.hangBumps = true;
      let settled = false;
      const bump = bumpCacheVersions(["owner:u1"]).then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(1999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await bump;

      expect(settled).toBe(true);
      expect(store.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("audit list cache", () => {
  it("drops a list read before a new audit was cached", async () => {
    const before = await getCachedUserAuditList("user_1");
    await invalidateUserAuditCache("user_1");
    await cacheUserAuditList("user_1", before.stamp, []);

    await expect(getCachedUserAuditList("user_1")).resolves.toMatchObject({ hit: false });
  });

  it("serves a list written under the current version", async () => {
    const item = { id: 1, domain: "a.se", company_name: null, score_overall: 80, created_at: "x" };
    const before = await getCachedUserAuditList("user_1");
    await cacheUserAuditList("user_1", before.stamp, [item]);

    await expect(getCachedUserAuditList("user_1")).resolves.toMatchObject({
      hit: true,
      value: [item],
    });
  });
});
