import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "./shared";

const rows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>>, where: [] as unknown[], selects: 0 }));

vi.mock("@/lib/db/client", () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (condition: unknown) => {
      rows.where.push(condition);
      return chain;
    },
    limit: async () => rows.value,
  };
  return {
    db: {
      select: () => {
        rows.selects += 1;
        return chain;
      },
    },
    dbConfigured: true,
  };
});

const { getKostnadsfriBoundProjectIdForOwner, getKostnadsfriReentryProject, hasKostnadsfriQuickBuild } = await import(
  "./kostnadsfri-campaign"
);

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

// Återbesök (ägarbeslut 2026-12-10): link → build is read from the invitation's own row only.
describe("hasKostnadsfriQuickBuild", () => {
  const marker = {
    version: 1, projectId: "proj_a", chatId: "chat_a", initialVersionId: "v1_a", priorTextEdits: 0, expiresAt: Date.now() + 60_000,
  };
  const start = (over: Record<string, unknown> = {}) => ({
    version: 1, id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", projectId: "proj_a", chatId: "chat_a", initialVersionId: "v1_a",
    answers: [], createdAt: 1, consumedAt: null, ...over,
  });
  const pageWith = (extra: Record<string, unknown>) =>
    ({ id: 7, slug: "zax-2-0-ab", extra_data: { quickDemo: {}, ...extra } }) as unknown as KostnadsfriPage;
  const params = () => new PgDialect().sqlToQuery(rows.where.at(-1) as SQL).params;

  beforeEach(() => {
    rows.value = [];
    rows.where = [];
    rows.selects = 0;
  });

  it("is false without a builder marker, and reads nothing", async () => {
    rows.value = [{ chatId: "chat_a", projectId: "proj_a" }];
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickStart: start({ consumedAt: 2 }) }))).resolves.toBe(false);
    expect(rows.selects).toBe(0);
  });

  it("is true while the first build runs: the builder has taken the marker chat's start", async () => {
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start({ consumedAt: 2 }) }))).resolves.toBe(true);
    expect(rows.selects).toBe(0);
  });

  it("is true when the marker chat has a version after the draft, and asks only about that chat and project", async () => {
    rows.value = [{ chatId: "chat_a", projectId: "proj_a" }];
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker }))).resolves.toBe(true);
    expect(params()).toEqual(expect.arrayContaining(["chat_a", "proj_a", 1]));
  });

  it("is false while the start waits and the chat still stands on its draft", async () => {
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start() }))).resolves.toBe(false);
    expect(params()).toEqual(expect.arrayContaining(["chat_a", "proj_a"]));
  });

  // Two links: link A's row can never count link B's start or version as its own.
  it("never counts link B's build for link A", async () => {
    const linkB = { projectId: "proj_b", chatId: "chat_b" };
    const page = pageWith({ quickBuilder: marker, quickStart: start({ ...linkB, consumedAt: 2 }) });
    rows.value = [linkB];
    await expect(hasKostnadsfriQuickBuild(page)).resolves.toBe(false);
    expect(params()).toEqual(expect.arrayContaining(["chat_a", "proj_a"]));
    expect(params()).not.toEqual(expect.arrayContaining(["chat_b"]));
    // A taken start counts only when both its chat and its project are the marker's.
    rows.value = [];
    for (const other of [{ chatId: "chat_b" }, { projectId: "proj_b" }]) {
      await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start({ ...other, consumedAt: 2 }) })))
        .resolves.toBe(false);
    }
    // A version row from another chat or project never counts, whatever the query returned.
    for (const row of [{ chatId: "chat_b", projectId: "proj_a" }, { chatId: "chat_a", projectId: "proj_b" }]) {
      rows.value = [row];
      await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker }))).resolves.toBe(false);
    }
  });
});
