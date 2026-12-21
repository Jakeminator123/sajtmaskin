import { beforeEach, describe, expect, it, vi } from "vitest";

// F-06: GitHub-token ska inte ligga i klartext i users-tabellen.
const state = vi.hoisted(() => ({
  key: "fixture-encryption-key",
  row: {} as Record<string, unknown>,
  writes: 0,
}));

vi.mock("@/lib/config", () => ({
  SECRETS: {
    testUserEmail: "",
    superadminEmail: "",
    get envVarEncryptionKey() {
      return state.key;
    },
  },
}));

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.writes += 1;
          Object.assign(state.row, values);
        },
      }),
    }),
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ ...state.row }] }) }),
    }),
  },
}));

import { getUserByEmail, getUserById, updateUserGitHub } from "./users";

describe("GitHub token at rest", () => {
  beforeEach(() => {
    state.key = "fixture-encryption-key";
    state.row = { id: "user_1", email: "one@example.com", github_token: null, github_username: null };
    state.writes = 0;
  });

  it("stores the token encrypted and reads it back for the export", async () => {
    await updateUserGitHub("user_1", "gho_secret_value", "alice");

    expect(String(state.row.github_token)).toMatch(/^enc:/);
    expect(String(state.row.github_token)).not.toContain("gho_secret_value");
    expect((await getUserById("user_1"))?.github_token).toBe("gho_secret_value");
    expect((await getUserByEmail("one@example.com"))?.github_token).toBe("gho_secret_value");
  });

  it("refuses to store the token without an encryption key", async () => {
    state.key = "";

    await expect(updateUserGitHub("user_1", "gho_secret_value", "alice")).rejects.toThrow(
      "ENV_VAR_ENCRYPTION_KEY",
    );
    expect(state.writes).toBe(0);
  });

  it("still reads a plaintext row from before encryption", async () => {
    state.row.github_token = "gho_legacy_plaintext";
    state.row.github_username = "alice";

    expect((await getUserById("user_1"))?.github_token).toBe("gho_legacy_plaintext");
  });

  it("treats a token encrypted with another key as not connected", async () => {
    await updateUserGitHub("user_1", "gho_secret_value", "alice");
    state.key = "another-environment-key";
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const user = await getUserById("user_1");
      expect(user?.github_token).toBeNull();
      expect(JSON.stringify(errors.mock.calls)).not.toContain(String(state.row.github_token));
    } finally {
      errors.mockRestore();
    }
  });
});
