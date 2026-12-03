import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hosted: { origin: "https://alina.example", token: "x".repeat(32) } as object | null,
  rosaText: true,
  admin: true,
}));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: () => mocks.hosted }));
vi.mock("@/lib/openclaw/alina-rosa-availability", () => ({ isRosaAlinaTextAvailable: () => mocks.rosaText }));
vi.mock("@/lib/auth/admin", () => ({ getAdminUserForPage: async () => ({ ok: mocks.admin }) }));

import { demoAlinaAccess } from "./live-alina";

beforeEach(() => {
  mocks.hosted = { origin: "https://alina.example", token: "x".repeat(32) };
  mocks.rosaText = true;
  mocks.admin = true;
});
afterEach(() => vi.unstubAllEnvs());

describe("demoAlinaAccess — Alina hör till buildern, inte till demon i produktion", () => {
  it("visar aldrig Alina i produktionsdemon, även med talserver och admin", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    await expect(demoAlinaAccess()).resolves.toEqual({ voice: false, text: false });
  });

  it("lämnar demon simulerad för den som inte är admin", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    mocks.admin = false;
    await expect(demoAlinaAccess()).resolves.toEqual({ voice: false, text: false });
  });

  it("behåller adminlabbet i preview som i dag", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(demoAlinaAccess()).resolves.toEqual({ voice: true, text: true });
  });
});
