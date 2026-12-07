import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>> }));

vi.mock("@/lib/db/client", () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: async () => rows.value,
  };
  return { db: { select: () => chain }, dbConfigured: true };
});

const { getKostnadsfriBoundProjectIdForOwner, getKostnadsfriReentryProject } = await import("./kostnadsfri-campaign");

describe("getKostnadsfriBoundProjectIdForOwner", () => {
  beforeEach(() => {
    rows.value = [];
  });

  it("returns the bound project to the user who owns it", async () => {
    rows.value = [{ projectId: "proj_original", ownerId: "user_campaign" }];
    await expect(getKostnadsfriBoundProjectIdForOwner("zax-2-0-ab", "user_campaign")).resolves.toBe(
      "proj_original",
    );
  });

  it("never reveals another owner's project", async () => {
    rows.value = [{ projectId: "proj_original", ownerId: "user_other" }];
    await expect(getKostnadsfriBoundProjectIdForOwner("zax-2-0-ab", "user_campaign")).resolves.toBeNull();
    rows.value = [{ projectId: "proj_guest", ownerId: null }];
    await expect(getKostnadsfriBoundProjectIdForOwner("zax-2-0-ab", "user_campaign")).resolves.toBeNull();
  });

  it("returns null when the invitation is not bound yet", async () => {
    await expect(getKostnadsfriBoundProjectIdForOwner("zax-2-0-ab", "user_campaign")).resolves.toBeNull();
  });
});

// Återinträde (ägarbeslut 2026-12-07): only a built project on this invitation's unsaved campaign account.
describe("getKostnadsfriReentryProject", () => {
  const built = {
    projectId: "proj_built", chatId: "chat_built", versionId: "v1", boundUserId: "user_campaign",
    ownerId: "user_campaign", chatProjectId: "proj_built",
    email: "kostnadsfri+zax-2-0-ab@kampanj.sajtmaskin.invalid", provider: "kostnadsfri",
  };

  beforeEach(() => {
    rows.value = [];
  });

  it("returns the built project of the invitation's unsaved campaign account", async () => {
    rows.value = [built];
    await expect(getKostnadsfriReentryProject("zax-2-0-ab")).resolves.toEqual({
      projectId: "proj_built", chatId: "chat_built", userId: "user_campaign",
    });
  });

  it.each([
    ["nothing is bound", null],
    ["nothing has been built", { ...built, versionId: null }],
    ["the account has been saved", { ...built, provider: "kostnadsfri_claimed" }],
    ["the owner is another invitation's account", { ...built, email: "kostnadsfri+annan-ab@kampanj.sajtmaskin.invalid" }],
    ["the owner is an ordinary account", { ...built, email: "eget@example.com", provider: "email" }],
    ["the binding names another user", { ...built, boundUserId: "user_other" }],
    ["the chat belongs to another project", { ...built, chatProjectId: "proj_other" }],
  ])("returns null when %s", async (_case, row) => {
    rows.value = row ? [row] : [];
    await expect(getKostnadsfriReentryProject("zax-2-0-ab")).resolves.toBeNull();
  });
});
