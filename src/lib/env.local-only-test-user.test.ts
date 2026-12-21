import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// F-25: TEST_USER_EMAIL är lokal (env-policy `local_only`) och ska inte ge
// admin, gratis byggen eller env-inloggning på Vercel preview eller produktion.
vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: false }));

const TEST_USER = "testare@example.com";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("JWT_SECRET", "test-runtime-secret");
  vi.stubEnv("TEST_USER_EMAIL", TEST_USER);
  vi.stubEnv("TEST_USER_PASSWORD", "local-password");
  vi.stubEnv("ADMIN_EMAILS", "");
  vi.stubEnv("SUPERADMIN_EMAIL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function load(vercelEnv: string | undefined) {
  vi.stubEnv("VERCEL_ENV", vercelEnv);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { getServerEnv } = await import("./env");
    const { isAdminEmail } = await import("@/lib/db/services/users");
    const { isAdminEmailEdge } = await import("@/lib/auth/edge-auth");
    return { env: getServerEnv(), isAdminEmail, isAdminEmailEdge };
  } finally {
    warn.mockRestore();
  }
}

describe("local-only test user", () => {
  it.each(["preview", "production"])("is ignored on VERCEL_ENV=%s", async (vercelEnv) => {
    const { env, isAdminEmail, isAdminEmailEdge } = await load(vercelEnv);

    expect(env.TEST_USER_EMAIL).toBeUndefined();
    expect(env.TEST_USER_PASSWORD).toBeUndefined();
    expect(isAdminEmail(TEST_USER)).toBe(false);
    expect(isAdminEmailEdge(TEST_USER)).toBe(false);
  });

  it.each([undefined, "development"])("still works locally (VERCEL_ENV=%s)", async (vercelEnv) => {
    const { env, isAdminEmail, isAdminEmailEdge } = await load(vercelEnv);

    expect(env.TEST_USER_EMAIL).toBe(TEST_USER);
    expect(isAdminEmail(TEST_USER)).toBe(true);
    expect(isAdminEmailEdge(TEST_USER)).toBe(true);
  });

  it("keeps configured admins on production", async () => {
    vi.stubEnv("ADMIN_EMAILS", "admin@example.com");
    const { isAdminEmail, isAdminEmailEdge } = await load("production");

    expect(isAdminEmail("admin@example.com")).toBe(true);
    expect(isAdminEmailEdge("admin@example.com")).toBe(true);
  });
});
