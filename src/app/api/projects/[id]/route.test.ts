import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const deleteProject = vi.hoisted(() => vi.fn());
const getProjectByIdForOwner = vi.hoisted(() => vi.fn());
const getProjectData = vi.hoisted(() => vi.fn());
const updateProject = vi.hoisted(() => vi.fn());
const renameProjectIfNameIs = vi.hoisted(() => vi.fn());
const readProjectDataCache = vi.hoisted(() => vi.fn());
const writeProjectDataCache = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/projects", () => ({
  deleteProject,
  getProjectByIdForOwner,
  getProjectData,
  renameProjectIfNameIs,
  updateProject,
}));
vi.mock("@/lib/projects/project-cache", () => ({ readProjectDataCache, writeProjectDataCache }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/auth/session", () => ({ getSessionIdFromRequest: () => "session_1" }));

const { DELETE, GET, PUT } = await import("./route");
const context = { params: Promise.resolve({ id: "project_1" }) };

function request(method: string, body?: string): NextRequest {
  return new NextRequest("http://localhost/api/projects/project_1", {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: "user_1" });
  readProjectDataCache.mockResolvedValue({ hit: false, stamp: "stamp-before-read" });
  getProjectByIdForOwner.mockResolvedValue({ id: "project_1", name: "Example" });
  getProjectData.mockResolvedValue(null);
  updateProject.mockResolvedValue({ id: "project_1", name: "Updated" });
  deleteProject.mockResolvedValue(true);
  writeProjectDataCache.mockResolvedValue(undefined);
});

// F-14: datan cachas per projekt, men ägaren prövas mot databasen vid varje
// anrop, och en miss skrivs under versionen som lästes före databasen.
describe("GET /api/projects/[id] cache", () => {
  it("checks ownership on a cache hit and serves nothing to a caller who no longer owns it", async () => {
    readProjectDataCache.mockResolvedValue({ hit: true, value: { current_code: "x" }, stamp: "s" });
    getProjectByIdForOwner.mockResolvedValue(null);

    const response = await GET(request("GET"), context);

    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain("current_code");
    expect(getProjectByIdForOwner).toHaveBeenCalledWith("project_1", {
      userId: "user_1",
      sessionId: "session_1",
    });
  });

  it("answers a hit with the fresh project row and the cached data, without reading the data", async () => {
    readProjectDataCache.mockResolvedValue({ hit: true, value: { current_code: "x" }, stamp: "s" });
    getProjectByIdForOwner.mockResolvedValue({ id: "project_1", name: "Fresh name" });

    const response = await GET(request("GET"), context);

    expect(await response.json()).toEqual({
      success: true,
      project: { id: "project_1", name: "Fresh name" },
      data: { current_code: "x" },
      cached: true,
    });
    expect(getProjectData).not.toHaveBeenCalled();
    expect(writeProjectDataCache).not.toHaveBeenCalled();
  });

  it("writes a miss back under the stamp read before the database", async () => {
    getProjectData.mockResolvedValue({ project_id: "project_1", current_code: "y" });

    const response = await GET(request("GET"), context);

    expect((await response.json()).cached).toBe(false);
    expect(writeProjectDataCache).toHaveBeenCalledWith("project_1", "stamp-before-read", {
      project_id: "project_1",
      current_code: "y",
    });
  });
});

describe("PUT /api/projects/[id]", () => {
  it("preserves custom thumbnail replacement for an owned project", async () => {
    const thumbnail = "https://images.example/custom-image.jpg";

    const response = await PUT(request("PUT", JSON.stringify({ thumbnail_path: thumbnail })), context);

    expect(response.status).toBe(200);
    expect(updateProject).toHaveBeenCalledWith("project_1", { thumbnail_path: thumbnail }, {
      userId: "user_1", sessionId: "session_1",
    });
  });

  it.each(["not-json", "null", "[]", '{"name":{}}', '{"description":12}'])(
    "rejects malformed project data before reads or writes: %s",
    async (body) => {
      const response = await PUT(request("PUT", body), context);

      expect(response.status).toBe(400);
      expect(getProjectByIdForOwner).not.toHaveBeenCalled();
      expect(updateProject).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["name", "x".repeat(201)],
    ["category", "x".repeat(101)],
    ["description", "x".repeat(5_001)],
    ["thumbnail_path", "x".repeat(4_097)],
  ])("rejects an oversized %s before reads or writes", async (field, value) => {
    const response = await PUT(request("PUT", JSON.stringify({ [field]: value })), context);

    expect(response.status).toBe(400);
    expect(getProjectByIdForOwner).not.toHaveBeenCalled();
    expect(updateProject).not.toHaveBeenCalled();
  });

  it("does not expose update errors", async () => {
    updateProject.mockRejectedValue(new Error("relation app_projects does not exist"));

    const response = await PUT(request("PUT", '{"name":"Updated"}'), context);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to update project" });
  });
});

describe("project read and delete failures", () => {
  it.each([
    ["GET", GET],
    ["PUT", PUT],
    ["DELETE", DELETE],
  ])("rejects an oversized project id before %s work", async (method, handler) => {
    const response = await handler(request(method, method === "PUT" ? "{}" : undefined), {
      params: Promise.resolve({ id: "x".repeat(201) }),
    });

    expect(response.status).toBe(400);
    expect(getCurrentUser).not.toHaveBeenCalled();
    expect(getProjectByIdForOwner).not.toHaveBeenCalled();
  });

  it("does not expose read errors", async () => {
    getProjectByIdForOwner.mockRejectedValue(new Error("database host secret"));

    const response = await GET(request("GET"), context);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: "Failed to get project",
    });
  });

  it("does not expose delete errors", async () => {
    deleteProject.mockRejectedValue(new Error("database host secret"));

    const response = await DELETE(request("DELETE"), context);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: "Failed to delete project",
    });
  });
});

// R-1744: builderns namnbyte från första bygget får aldrig skriva över ett
// namn som satts sedan fliken laddade platshållaren.
describe("PUT /api/projects/[id] with ifNameIs (compare-and-set rename)", () => {
  const owner = { userId: "user_1", sessionId: "session_1" };

  it("renames only through the conditional update (which clears the caches)", async () => {
    renameProjectIfNameIs.mockResolvedValue({ id: "project_1", name: "Café Lindgren" });

    const response = await PUT(
      request("PUT", JSON.stringify({ name: "Café Lindgren", ifNameIs: "Namnlöst projekt" })),
      context,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, renamed: true, project: { name: "Café Lindgren" } });
    expect(renameProjectIfNameIs).toHaveBeenCalledWith(
      "project_1",
      "Namnlöst projekt",
      "Café Lindgren",
      owner,
    );
    expect(updateProject).not.toHaveBeenCalled();
  });

  it("writes nothing when the stored name is no longer the placeholder", async () => {
    getProjectByIdForOwner.mockResolvedValue({ id: "project_1", name: "Café Lindgren" });
    renameProjectIfNameIs.mockResolvedValue(null);

    const response = await PUT(
      request("PUT", JSON.stringify({ name: "Frisör Klipp", ifNameIs: "Namnlöst projekt" })),
      context,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, renamed: false, project: { name: "Café Lindgren" } });
    expect(updateProject).not.toHaveBeenCalled();
  });

  it("answers 404 for a project the caller does not own, before any write", async () => {
    getProjectByIdForOwner.mockResolvedValue(null);

    const response = await PUT(
      request("PUT", JSON.stringify({ name: "Café Lindgren", ifNameIs: "Namnlöst projekt" })),
      context,
    );

    expect(response.status).toBe(404);
    expect(renameProjectIfNameIs).not.toHaveBeenCalled();
    expect(updateProject).not.toHaveBeenCalled();
  });

  it.each([
    ['{"name":"Café","ifNameIs":12}'],
    ['{"ifNameIs":"Namnlöst projekt"}'],
    ['{"name":"   ","ifNameIs":"Namnlöst projekt"}'],
    [JSON.stringify({ name: "Café", ifNameIs: "x".repeat(201) })],
  ])("rejects a malformed conditional rename before reads or writes: %s", async (body) => {
    const response = await PUT(request("PUT", body), context);

    expect(response.status).toBe(400);
    expect(getProjectByIdForOwner).not.toHaveBeenCalled();
    expect(renameProjectIfNameIs).not.toHaveBeenCalled();
  });
});
