import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secrets = vi.hoisted(() => ({
  testUserEmail: "",
  superadminEmail: "",
}));

vi.mock("@/lib/config", () => ({ SECRETS: secrets }));
vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: true }));

import { isAdminEmail, isTestUser, privilegedAccountEmails } from "./users";

const originalAdminEmails = process.env.ADMIN_EMAILS;

beforeEach(() => {
  delete process.env.ADMIN_EMAILS;
  secrets.testUserEmail = "";
  secrets.superadminEmail = "";
});

afterEach(() => {
  if (originalAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = originalAdminEmails;
});

describe("privileged email classification", () => {
  it("normalizes ADMIN_EMAILS entries and candidates", () => {
    process.env.ADMIN_EMAILS = " first@example.test,Second@Example.test ";

    expect(isAdminEmail(" FIRST@example.test ")).toBe(true);
    expect(isAdminEmail("second@example.test")).toBe(true);
  });

  it("normalizes configured superadmin and test-user addresses", () => {
    secrets.superadminEmail = " SuperAdmin@Example.test ";
    secrets.testUserEmail = " TestUser@Example.test ";

    expect(isAdminEmail("superadmin@example.test")).toBe(true);
    expect(isAdminEmail(" TESTUSER@example.test ")).toBe(true);
  });

  it("keeps isTestUser on the same privileged-address predicate", () => {
    process.env.ADMIN_EMAILS = "admin@example.test";

    expect(isTestUser({ email: " ADMIN@example.test " } as Parameters<typeof isTestUser>[0])).toBe(true);
    expect(isTestUser({ email: "customer@example.test" } as Parameters<typeof isTestUser>[0])).toBe(false);
  });

  it("H26: lists exactly the addresses isAdminEmail accepts, normalized and once each", () => {
    process.env.ADMIN_EMAILS = " First@example.test,second@example.test,first@example.test ";
    secrets.superadminEmail = " SuperAdmin@Example.test ";
    secrets.testUserEmail = "second@example.test";

    const listed = privilegedAccountEmails();

    expect(listed.sort()).toEqual([
      "first@example.test",
      "second@example.test",
      "superadmin@example.test",
    ]);
    for (const email of listed) expect(isAdminEmail(email)).toBe(true);
  });

  it("H26: lists nothing when no admin or test address is configured", () => {
    expect(privilegedAccountEmails()).toEqual([]);
    expect(isAdminEmail("anyone@example.test")).toBe(false);
  });
});
