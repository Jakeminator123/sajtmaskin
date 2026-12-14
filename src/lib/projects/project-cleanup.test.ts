import { beforeEach, describe, expect, it, vi } from "vitest";

// F-16: städningen av gästprojekt raderar company_profiles i samma
// transaktion som projektet, som deleteProject(). Tabellen saknar främmande
// nyckel, så ingen CASCADE tar den.

const calls = vi.hoisted(() => [] as string[]);

vi.mock("@/lib/db/billing-retention-guard", () => ({
  projectIdsWithBillingRows: vi.fn(async () => new Set<string>()),
}));
vi.mock("@/lib/db/services/live-review-runs", () => ({
  purgeLiveReviewBlobsForProject: vi.fn(async () => undefined),
}));
vi.mock("@/lib/db/services/project-started", () => ({
  builtProjectCondition: vi.fn(),
  startedProjectCondition: vi.fn(),
}));
vi.mock("@/lib/db/schema", () => {
  const table = (name: string, columns: string[]) =>
    Object.fromEntries([["__table", name], ...columns.map((column) => [column, `${name}.${column}`])]);
  return {
    appProjects: table("app_projects", ["id", "user_id", "session_id", "updated_at", "created_at"]),
    companyProfiles: table("company_profiles", ["project_id"]),
    images: table("images", ["id", "project_id"]),
    projectData: table("project_data", ["project_id", "chat_id", "demo_url"]),
    projectFiles: table("project_files", ["id", "project_id"]),
    templateCache: table("template_cache", ["id", "user_id", "expires_at"]),
    users: table("users", ["id"]),
  };
});
vi.mock("@/lib/db/client", () => {
  type Table = { __table: string };
  const deleter = (tag: string) => (table: Table) => ({
    where: () => {
      calls.push(`${tag}:delete:${table.__table}`);
      return Object.assign(Promise.resolve([]), { returning: () => Promise.resolve([]) });
    },
  });
  const db = {
    select: () => ({
      from: (table: Table) => ({
        // Ett gammalt gästprojekt; inga osparade utkast.
        where: () => Promise.resolve(table.__table === "app_projects" ? [{ id: "guest_1" }] : []),
        leftJoin: () => ({ where: () => Promise.resolve([]) }),
      }),
    }),
    delete: deleter("db"),
    transaction: async (callback: (tx: { delete: ReturnType<typeof deleter> }) => Promise<void>) => {
      calls.push("begin");
      await callback({ delete: deleter("tx") });
      calls.push("commit");
    },
  };
  return { db, dbConfigured: true };
});

const { runCleanup } = await import("./project-cleanup");

beforeEach(() => {
  calls.length = 0;
});

describe("runCleanup (F-16)", () => {
  it("deletes the company profile together with the guest project", async () => {
    const result = await runCleanup();

    expect(result.deletedAnonymousProjects).toBe(1);
    expect(calls.slice(0, 4)).toEqual([
      "begin",
      "tx:delete:company_profiles",
      "tx:delete:app_projects",
      "commit",
    ]);
    expect(calls).not.toContain("db:delete:app_projects");
  });
});
