import { describe, expect, it, vi, beforeEach } from "vitest";
import { projectCodeFacts, readAlinaProject } from "./alina-project-context";

const db = vi.hoisted(() => ({ project: vi.fn(), version: vi.fn(), latest: vi.fn() }));
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner: db.project }));
vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest: db.version,
  getLatestEngineVersionForChatForRequest: db.latest,
}));

const request = new Request("https://preview.example/api/demo/alina/chat");
const target = { projectId: "one", chatId: "chat", versionId: "v1" };
const row = {
  chat: { id: "chat", project_id: "one" },
  version: {
    id: "v1",
    chat_id: "chat",
    version_number: 1,
    lifecycle_stage: "design",
    verification_state: "passed",
    files_revision: "first",
    files_json: JSON.stringify([
      { path: "app/page.tsx", content: "export default () => <video />" },
    ]),
  },
};
beforeEach(() => {
  vi.resetAllMocks();
  db.project.mockResolvedValue({ id: "one", user_id: "me", name: "Keramik" });
  db.version.mockResolvedValue(row);
});

describe("verified project facts for Alina", () => {
  it("binds generated files, version state and memory to the authenticated project, chat and revision", async () => {
    const resolved = await readAlinaProject(request, "me", target);
    expect(resolved?.facts.version).toMatchObject({
      id: "v1",
      number: 1,
      verification: "passed",
      code: { pagePaths: ["/"], inspectedFiles: [{ path: "app/page.tsx", jsxTags: ["video"] }] },
    });
    expect(db.project).toHaveBeenCalledWith("one", { userId: "me" });
    expect(db.version).toHaveBeenCalledWith(request, "chat", "v1");
    db.version.mockResolvedValueOnce({
      ...row,
      version: { ...row.version, files_revision: "second" },
    });
    expect((await readAlinaProject(request, "me", target))?.conversation).not.toBe(
      resolved?.conversation,
    );
    expect(db.latest).not.toHaveBeenCalled();
  });
  it("denies foreign project and inconsistent bindings before using a version", async () => {
    db.project.mockResolvedValueOnce(null);
    expect(await readAlinaProject(request, "me", target)).toBeNull();
    expect(db.version).not.toHaveBeenCalled();
    db.version.mockResolvedValueOnce({
      ...row,
      chat: { id: "chat", project_id: "other-owned-project" },
    });
    expect(await readAlinaProject(request, "me", target)).toBeNull();
    db.version.mockResolvedValueOnce(null);
    expect(await readAlinaProject(request, "me", target)).toBeNull();
    expect(db.latest).not.toHaveBeenCalled();
  });
  it("projects actual JSX and Drizzle declarations without code literals, credentials or rows", () => {
    const facts = projectCodeFacts([
      {
        path: "src/app/om/page.tsx",
        content: 'export default () => <main><Hero/><img src="hidden-url"/></main>',
      },
      {
        path: "src/lib/db/schema.ts",
        content:
          'import {pgTable as table,text} from "drizzle-orm/pg-core"; export const jobs=table("jobs",{title:text("title").default("private-value")})',
      },
      { path: ".env.local", content: "secret-value" },
      { path: "src/lib/db/seed.ts", content: 'const rows = [{title:"sensitive-row"}]' },
    ]);
    expect(facts.pagePaths).toEqual(["/om"]);
    expect(facts.inspectedFiles.find((f) => f.path.includes("schema"))?.declaredPgTables).toEqual([
      { name: "jobs", modelFields: ["title"] },
    ]);
    expect(facts.inspectedFiles.find((f) => f.path.endsWith("/page.tsx"))?.jsxTags).toEqual([
      "main",
      "Hero",
      "img",
    ]);
    expect(JSON.stringify(facts)).not.toMatch(
      /private-value|hidden-url|secret-value|sensitive-row|\.env/,
    );
  });
});
