// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const currentUser = vi.hoisted(() => vi.fn());
const resolveProject = vi.hoisted(() => vi.fn());
const stopOrder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: currentUser }));
vi.mock("@/lib/tenant", () => ({ resolveAppProjectIdForRequest: resolveProject }));
vi.mock("@/lib/data/redis", () => ({ getRedis: () => null }));
vi.mock("@/lib/db/services/build-request", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/db/services/build-request")>(), stopBuildRequest: stopOrder,
}));
import { acquireUserGenerationLock, resetChatGenerationLocksForTests } from "@/lib/gen/stream/generation-lock";
import { DELETE } from "./route";

/** Avbryt for a new site whose chat the client has not been told yet (H24). */
describe("project-level Avbryt", () => {
  const key = "22222222-2222-4222-8222-222222222222";
  const stop = (query = "?appProjectId=project_1", id: string | null = key) => DELETE(new Request(
    `https://test.local/api/engine/chats/build-request${query}`,
    { method: "DELETE", headers: id ? { "x-build-request-id": id } : {} },
  ));

  beforeEach(() => {
    vi.clearAllMocks();
    resetChatGenerationLocksForTests();
    currentUser.mockResolvedValue({ id: "owner" });
    resolveProject.mockResolvedValue("project_1");
  });

  it("resolves the project as the create stream does and frees the account lock now", async () => {
    const account = await acquireUserGenerationLock("owner");
    if (account.status !== "acquired") throw new Error("admission failed");
    stopOrder.mockResolvedValueOnce({ id: "build_request:new-site", stopped: true, locks: [account.lock] });
    const response = await stop("?appProjectId=project_1&projectId=legacy_1");
    expect(await response.json()).toEqual({ state: "stopped" });
    expect(resolveProject).toHaveBeenCalledWith(expect.any(Request), { appProjectId: "project_1", projectId: "legacy_1" });
    expect(stopOrder).toHaveBeenCalledWith("owner", "project_1", key, null);
    expect(await acquireUserGenerationLock("owner")).toMatchObject({ status: "acquired" });
  });

  it("answers an order the server never admitted as stopped, so a late request builds nothing", async () => {
    stopOrder.mockResolvedValueOnce({ id: "build_request:new-site", stopped: true, locks: [] });
    expect(await (await stop()).json()).toEqual({ state: "stopped" });
  });

  it("refuses a project the caller cannot reach and an anonymous caller, before anything is written", async () => {
    resolveProject.mockResolvedValueOnce(null);
    expect((await stop()).status).toBe(404);
    currentUser.mockResolvedValueOnce(null);
    expect((await stop()).status).toBe(401);
    expect((await stop("?appProjectId=project_1", "bad")).status).toBe(400);
    expect((await stop("?appProjectId=project_1", null)).status).toBe(400);
    expect(stopOrder).not.toHaveBeenCalled();
  });
});
