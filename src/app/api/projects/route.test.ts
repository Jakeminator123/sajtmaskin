import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const createProject = vi.hoisted(() => vi.fn());
const getAllProjectsForOwner = vi.hoisted(() => vi.fn());
const getProjectDemoUrls = vi.hoisted(() => vi.fn());
const readProjectListCache = vi.hoisted(() => vi.fn());
const writeProjectListCache = vi.hoisted(() => vi.fn());
const invalidateProjectListCache = vi.hoisted(() => vi.fn());
const canCreateProject = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/projects", () => ({
  createProject,
  getAllProjectsForOwner,
  getProjectDemoUrls,
}));
vi.mock("@/lib/projects/project-list-cache", () => ({
  invalidateProjectListCache,
  readProjectListCache,
  writeProjectListCache,
}));
vi.mock("@/lib/projects/project-cleanup", () => ({ canCreateProject }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/auth/session", () => ({
  ensureSessionIdFromRequest: () => ({ sessionId: "sess_1", setCookies: [] }),
  getSessionIdFromRequest: () => "sess_1",
}));

const { GET, POST } = await import("./route");

function request(body: string): NextRequest {
  return new NextRequest("http://localhost/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: "user_1", diamonds: 200 });
  canCreateProject.mockResolvedValue({ allowed: true, current: 0, limit: 10 });
  createProject.mockResolvedValue({ id: "project_1", name: "Example" });
  readProjectListCache.mockResolvedValue({ hit: false, stamp: "stamp-before-read" });
  getAllProjectsForOwner.mockResolvedValue([]);
  getProjectDemoUrls.mockResolvedValue(new Map());
  writeProjectListCache.mockResolvedValue(undefined);
  invalidateProjectListCache.mockResolvedValue(undefined);
});

describe("POST /api/projects", () => {
  it.each([
    ["invalid JSON", "not-json"],
    ["null", "null"],
    ["array", "[]"],
    ["object name", '{"name":{}}'],
    ["object category", '{"name":"Example","category":{}}'],
    ["object description", '{"name":"Example","description":{}}'],
  ])("rejects %s before limit checks or writes", async (_label, body) => {
    const response = await POST(request(body));

    expect(response.status).toBe(400);
    expect(canCreateProject).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  it("normalizes project text before persistence", async () => {
    const response = await POST(
      request('{"name":" Example ","category":" app ","description":" Text "}'),
    );

    expect(response.status).toBe(200);
    expect(createProject).toHaveBeenCalledWith("Example", "app", "Text", undefined, "user_1");
  });

  it("does not expose persistence errors", async () => {
    createProject.mockRejectedValue(new Error("relation app_projects does not exist"));

    const response = await POST(request('{"name":"Example"}'));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to create project" });
    expect(JSON.stringify(body)).not.toContain("relation");
  });
});

describe("GET /api/projects", () => {
  // F-15: korten läser förhandsadressen ur en enda smal fråga, inte hela
  // `project_data` per projekt.
  it("reads the preview addresses for all cards in one narrow query", async () => {
    getAllProjectsForOwner.mockResolvedValue([
      { id: "p1", name: "Ett" },
      { id: "p2", name: "Två" },
    ]);
    getProjectDemoUrls.mockResolvedValue(new Map([["p1", "https://demo.example/p1"]]));

    const response = await GET(new NextRequest("http://localhost/api/projects"));
    const body = await response.json();

    expect(getProjectDemoUrls).toHaveBeenCalledTimes(1);
    expect(getProjectDemoUrls).toHaveBeenCalledWith(["p1", "p2"]);
    expect(body.projects).toEqual([
      { id: "p1", name: "Ett", demo_url: "https://demo.example/p1" },
      { id: "p2", name: "Två", demo_url: null },
    ]);
  });

  // F-14: listan skrivs under versionen som lästes före databasen.
  it("writes a miss back under the stamp read before the database", async () => {
    getAllProjectsForOwner.mockResolvedValue([{ id: "p1", name: "Ett" }]);

    await GET(new NextRequest("http://localhost/api/projects"));

    expect(readProjectListCache).toHaveBeenCalledWith("user_1", "sess_1");
    expect(writeProjectListCache).toHaveBeenCalledWith("user_1", "sess_1", "stamp-before-read", [
      { id: "p1", name: "Ett", demo_url: null },
    ]);
  });

  it("answers a hit without reading the database", async () => {
    readProjectListCache.mockResolvedValue({ hit: true, value: [{ id: "p1" }], stamp: "s" });

    const response = await GET(new NextRequest("http://localhost/api/projects"));

    expect(await response.json()).toEqual({ success: true, projects: [{ id: "p1" }], cached: true });
    expect(getAllProjectsForOwner).not.toHaveBeenCalled();
  });

  it("does not expose read errors", async () => {
    getAllProjectsForOwner.mockRejectedValue(new Error("relation app_projects does not exist"));

    const response = await GET(new NextRequest("http://localhost/api/projects"));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to get projects" });
    expect(JSON.stringify(body)).not.toContain("relation");
  });
});
