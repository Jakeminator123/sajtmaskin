import { beforeEach, describe, expect, it, vi } from "vitest";

// F-24 och F-14: `saveProjectData` skriver datan och fillistan i en
// transaktion och nollar projektets cache först efter commit.

const calls = vi.hoisted(() => [] as string[]);
const control = vi.hoisted(() => ({ failFilesInsert: false }));
const invalidateProjectCaches = vi.hoisted(() =>
  vi.fn(async (_projectId: string, _owner: unknown) => {
    calls.push("invalidate");
  }),
);

vi.mock("@/lib/projects/project-cache", () => ({ invalidateProjectCaches }));
vi.mock("@/lib/projects/project-list-cache", () => ({ invalidateProjectListCache: vi.fn() }));
vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));

vi.mock("@/lib/db/schema", () => ({
  appProjects: { __table: "app_projects", id: "app_projects.id", user_id: "u", session_id: "s" },
  companyProfiles: { __table: "company_profiles", project_id: "company_profiles.project_id" },
  projectData: { __table: "project_data", project_id: "project_data.project_id" },
  projectFiles: { __table: "project_files", project_id: "project_files.project_id" },
  promptHandoffs: { __table: "prompt_handoffs", id: "prompt_handoffs.id" },
}));

vi.mock("@/lib/db/client", () => {
  type Table = { __table: string };
  function writer(tag: string) {
    return {
      insert: (table: Table) => ({
        values: () => {
          calls.push(`${tag}:insert:${table.__table}`);
          const failed = table.__table === "project_files" && control.failFilesInsert;
          const result = failed ? Promise.reject(new Error("insert failed")) : Promise.resolve();
          result.catch(() => undefined);
          return Object.assign(result, { onConflictDoUpdate: () => result });
        },
      }),
      delete: (table: Table) => ({
        where: () => {
          calls.push(`${tag}:delete:${table.__table}`);
          return Promise.resolve();
        },
      }),
      select: () => ({
        from: (table: Table) => ({
          where: () => ({
            limit: () => {
              calls.push(`${tag}:select:${table.__table}`);
              return Promise.resolve([{ user_id: "user_1", session_id: "sess_1" }]);
            },
          }),
        }),
      }),
    };
  }
  const tx = writer("tx");
  const db = {
    ...writer("db"),
    transaction: async (callback: (t: typeof tx) => Promise<unknown>) => {
      calls.push("begin");
      try {
        const result = await callback(tx);
        calls.push("commit");
        return result;
      } catch (error) {
        calls.push("rollback");
        throw error;
      }
    },
  };
  return { db, dbConfigured: true };
});

const { saveProjectData } = await import("./projects");

beforeEach(() => {
  calls.length = 0;
  control.failFilesInsert = false;
  invalidateProjectCaches.mockClear();
});

describe("saveProjectData (F-24, F-14)", () => {
  it("writes the data and the file list in one transaction and invalidates after commit", async () => {
    await saveProjectData({
      project_id: "proj_1",
      files: [{ name: "app/page.tsx", content: "export default 1" }],
    });

    expect(calls).toEqual([
      "begin",
      "tx:insert:project_data",
      "tx:delete:project_files",
      "tx:insert:project_files",
      "tx:select:app_projects",
      "commit",
      "invalidate",
    ]);
    expect(invalidateProjectCaches).toHaveBeenCalledWith("proj_1", {
      userId: "user_1",
      sessionId: "sess_1",
    });
  });

  it("rolls back and invalidates nothing when the file insert fails", async () => {
    control.failFilesInsert = true;

    await expect(
      saveProjectData({ project_id: "proj_1", files: [{ name: "a.tsx", content: "x" }] }),
    ).rejects.toThrow("insert failed");

    expect(calls).toContain("rollback");
    expect(calls).not.toContain("commit");
    expect(invalidateProjectCaches).not.toHaveBeenCalled();
  });

  it("leaves the file list alone when the save carries no files", async () => {
    await saveProjectData({ project_id: "proj_1", chat_id: "chat_1" });

    expect(calls).toEqual([
      "begin",
      "tx:insert:project_data",
      "tx:select:app_projects",
      "commit",
      "invalidate",
    ]);
  });
});
