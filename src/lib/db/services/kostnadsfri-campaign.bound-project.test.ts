import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "./shared";

const rows = vi.hoisted(() => ({
  value: [] as Array<Record<string, unknown>>,
  /** Answers per query, in order; `value` once they run out. */
  queue: [] as Array<Array<Record<string, unknown>>>,
  where: [] as unknown[],
  selects: 0,
}));
const lock = vi.hoisted(() => ({ held: vi.fn(async () => false) }));

vi.mock("@/lib/db/client", () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (condition: unknown) => {
      rows.where.push(condition);
      return chain;
    },
    limit: async () => rows.queue.shift() ?? rows.value,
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

vi.mock("@/lib/gen/stream/generation-lock", () => ({ isChatGenerationLockHeld: lock.held }));

const {
  getKostnadsfriBoundProjectIdForOwner,
  getKostnadsfriReentryProject,
  hasKostnadsfriCampaignEntitlement,
  hasKostnadsfriQuickBuild,
} = await import("./kostnadsfri-campaign");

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

// F07 step 2 (fynd F6 on #2231, mutant K1): the Deep Brief leaves the build
// block to the build start only for this account's invitation or an unclaimed one.
describe("hasKostnadsfriCampaignEntitlement", () => {
  const params = () => new PgDialect().sqlToQuery(rows.where.at(-1) as SQL).params;

  beforeEach(() => {
    rows.value = [];
    rows.queue = [];
    rows.where = [];
  });

  it.each([
    ["an unclaimed invitation", [{ userId: null }], true],
    ["this account's invitation", [{ userId: "user_campaign" }], true],
    ["another account's invitation", [{ userId: "user_other" }], false],
    ["no invitation", [], false],
  ])("answers %s", async (_case, answer, expected) => {
    rows.value = answer;
    await expect(hasKostnadsfriCampaignEntitlement("proj_a", "user_campaign")).resolves.toBe(expected);
    expect(params()).toEqual(["proj_a"]);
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
    rows.queue = [];
    rows.where = [];
    rows.selects = 0;
    lock.held.mockReset().mockResolvedValue(false);
  });

  it("is false without a builder marker, and reads nothing", async () => {
    rows.value = [{ chatId: "chat_a", projectId: "proj_a" }];
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickStart: start({ consumedAt: 2 }) }))).resolves.toBe(false);
    expect(rows.selects).toBe(0);
  });

  it("is true while the first build runs: the build route took a turn carrying the start (sentAt)", async () => {
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start({ consumedAt: 2, sentAt: 3 }) })))
      .resolves.toBe(true);
    // The two version reads only: no turn read, no lock.
    expect(rows.selects).toBe(2);
    expect(lock.held).not.toHaveBeenCalled();
  });

  it("counts any customer turn for a start taken before 2026-12-12 (firstConsumedAt), and none for a newer one", async () => {
    // No later version; then the marker chat's turn.
    rows.queue = [[], [], [{ id: "turn-1" }]];
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start({ consumedAt: 2, firstConsumedAt: 2 }) })))
      .resolves.toBe(true);
    expect(params()).toEqual(expect.arrayContaining(["chat_a", "user"]));
    expect(lock.held).not.toHaveBeenCalled();
    // A newer start without `sentAt`: a turn in the chat (a failed build's) is not read at all.
    rows.queue = [[], [], [{ id: "turn-1" }]];
    rows.selects = 0;
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start({ consumedAt: 2 }) }))).resolves.toBe(false);
    expect(rows.selects).toBe(2);
  });

  // `busy`: the builder gets the start and waits, instead of the page claiming a build.
  it("is true while the marker chat's lock is held or cannot be read before the start's turn is in", async () => {
    lock.held.mockResolvedValue(true);
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start({ consumedAt: 2 }) }))).resolves.toBe(true);
    expect(lock.held).toHaveBeenCalledWith("chat_a");
  });

  // Fel 1: a start the builder took whose build never reached the server is no build;
  // the page offers «Fortsätt där ni slutade» and the builder gets the start again.
  it("is false for a start taken but never sent: no turn, no version, no lock", async () => {
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start({ consumedAt: 2 }) }))).resolves.toBe(false);
    expect(lock.held).toHaveBeenCalledWith("chat_a");
  });

  it("is true when the marker chat has a version after the draft, and asks only about that chat and project", async () => {
    rows.value = [{ chatId: "chat_a", projectId: "proj_a" }];
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker }))).resolves.toBe(true);
    expect(params()).toEqual(expect.arrayContaining(["chat_a", "proj_a", 1]));
  });

  it("is false while the start waits and the chat still stands on its draft", async () => {
    await expect(hasKostnadsfriQuickBuild(pageWith({ quickBuilder: marker, quickStart: start() }))).resolves.toBe(false);
    expect(params()).toEqual(expect.arrayContaining(["chat_a", "proj_a"]));
    // A waiting start (a capped day, a send handed back) is no build, whatever the chat holds.
    expect(rows.selects).toBe(1);
    expect(lock.held).not.toHaveBeenCalled();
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
