// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// `/api/auth/me` answers on every page load. Reading the account must not
// load the database client or the billing service: the count of free versions
// (H25) is the only part that needs them, and only while the account still
// has free versions to count. The real route and the real billing module are
// used here; only the database client is replaced, by one that records that
// it was loaded. VersionHistory.github.test.tsx runs the same real route with
// no database configured at all.
const loaded = vi.hoisted(() => ({ dbClient: 0 }));
const getCurrentUser = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/db/client", () => {
  loaded.dbClient += 1;
  return { dbConfigured: false, db: {} };
});

const { GET } = await import("./route");

function dbUser(freeGenerationAvailable: boolean) {
  return {
    id: "user_1",
    email: "anna@example.test",
    name: "Anna",
    image: null,
    diamonds: 12,
    free_generation_available: freeGenerationAvailable,
    provider: "email",
    email_verified: true,
    github_token: null,
    github_username: null,
  };
}

async function me() {
  const response = await GET(new NextRequest("https://example.test/api/auth/me"));
  return { status: response.status, body: await response.json() };
}

describe("GET /api/auth/me without the database", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not load the database client when the route module is imported", () => {
    expect(loaded.dbClient).toBe(0);
  });

  it("answers a logged-out visitor without loading the database client", async () => {
    getCurrentUser.mockResolvedValue(null);

    expect(await me()).toMatchObject({ status: 200, body: { authenticated: false } });
    expect(loaded.dbClient).toBe(0);
  });

  it("answers an account with no free versions left with zero, without loading the database client", async () => {
    getCurrentUser.mockResolvedValue(dbUser(false));

    const { status, body } = await me();

    expect(status).toBe(200);
    expect(body.user).toMatchObject({ freeGenerationAvailable: false, freeGenerationsRemaining: 0 });
    expect(loaded.dbClient).toBe(0);
  });

  // Last in the file: this is the one case that loads the billing service.
  // Reading that whole module in for the first time is slow on a loaded
  // machine, so this case gets a longer limit than the default.
  it("loads the billing service only to count an account's open free versions, and still answers when it cannot", { timeout: 60_000 }, async () => {
    getCurrentUser.mockResolvedValue(dbUser(true));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const { status, body } = await me();

    expect(status).toBe(200);
    expect(loaded.dbClient).toBe(1);
    // No database is configured here, so the count fails and the number is left out.
    expect(body.user.freeGenerationAvailable).toBe(true);
    expect(body.user).not.toHaveProperty("freeGenerationsRemaining");
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
