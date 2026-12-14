import { beforeEach, describe, expect, it, vi } from "vitest";

const bumpCacheVersions = vi.hoisted(() => vi.fn(async (_keys: string[]): Promise<void> => undefined));
const readVersionedCache = vi.hoisted(() => vi.fn());
const writeVersionedCache = vi.hoisted(() => vi.fn());
vi.mock("@/lib/data/redis", () => ({ bumpCacheVersions, readVersionedCache, writeVersionedCache }));

const {
  invalidateProjectListCache,
  projectListCacheKey,
  readProjectListCache,
  writeProjectListCache,
} = await import("./project-list-cache");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("projektlistans cache (SM-133, F-14)", () => {
  it("läser per ägare: inloggad med gästcookie, inloggad, gäst", () => {
    expect(projectListCacheKey("user_1", "sess_1")).toBe("projects:list:user:user_1:session:sess_1");
    expect(projectListCacheKey("user_1", null)).toBe("projects:list:user:user_1");
    expect(projectListCacheKey(null, "sess_1")).toBe("projects:list:session:sess_1");
  });

  it("knyter listan till versionerna för både användaren och sessionen", async () => {
    readVersionedCache.mockResolvedValue({ hit: false, stamp: "stamp" });

    await readProjectListCache("user_1", "sess_1");
    await writeProjectListCache("user_1", "sess_1", "stamp", []);

    expect(readVersionedCache).toHaveBeenCalledWith("projects:list:user:user_1:session:sess_1", [
      "projects:user:user_1",
      "projects:session:sess_1",
    ]);
    expect(writeVersionedCache).toHaveBeenCalledWith(
      "projects:list:user:user_1:session:sess_1",
      "stamp",
      [],
      120,
    );
  });

  // Skrivaren vet ägaren men inte läsarens gästcookie: att byta ägarens
  // versioner gör varje lista inaktuell, också `user:U:session:<annan>`.
  it("nollar genom att byta ägarens versioner, inte genom att radera nycklar", async () => {
    await invalidateProjectListCache("user_1", "sess_1");

    expect(bumpCacheVersions).toHaveBeenCalledWith(["projects:user:user_1", "projects:session:sess_1"]);
  });

  it("rör aldrig en annan ägares version", async () => {
    await invalidateProjectListCache("user_1", null);

    expect(bumpCacheVersions).toHaveBeenCalledWith(["projects:user:user_1"]);
  });
});
