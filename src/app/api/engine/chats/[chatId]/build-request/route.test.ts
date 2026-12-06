// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const currentUser = vi.hoisted(() => vi.fn());
const ownedChat = vi.hoisted(() => vi.fn());
const ownedProject = vi.hoisted(() => vi.fn());
const readState = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: currentUser }));
vi.mock("@/lib/db/chat-repository/chats", () => ({ getChatProjectId: ownedChat }));
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner: ownedProject }));
vi.mock("@/lib/db/services/build-request", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/db/services/build-request")>(), readBuildRequestOutcome: readState,
}));
import { GET } from "./route";

describe("read-only build request observation", () => {
  const key = "11111111-1111-4111-8111-111111111111";
  const request = (id = key) => new Request("https://test.local/api/engine/chats/chat/build-request", { headers: { "x-build-request-id": id } });
  const ctx = { params: Promise.resolve({ chatId: "chat" }) };
  beforeEach(() => {
    vi.clearAllMocks();
    currentUser.mockResolvedValue({ id: "signed-in-owner" });
    ownedChat.mockResolvedValue("owned-project");
    ownedProject.mockResolvedValue({ id: "owned-project" });
    readState.mockResolvedValue({ state: "pending" });
  });
  it("uses the authenticated user and verified chat/project, without generation or admission", async () => {
    const response = await GET(request(), ctx);
    expect(await response.json()).toEqual({ state: "pending" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(readState).toHaveBeenCalledWith("signed-in-owner", "owned-project", key, "chat");
    expect(ownedProject).toHaveBeenCalledWith("owned-project", { userId: "signed-in-owner" });
  });
  it("requires authentication and current chat access", async () => {
    currentUser.mockResolvedValueOnce(null);
    expect((await GET(request(), ctx)).status).toBe(401);
    ownedChat.mockResolvedValueOnce(null);
    expect((await GET(request(), ctx)).status).toBe(404);
    ownedProject.mockResolvedValueOnce(null);
    expect((await GET(request(), ctx)).status).toBe(404);
    expect(readState).not.toHaveBeenCalled();
  });
  it("returns only the outcome of the owned order, including its exact saved version", async () => {
    readState.mockResolvedValueOnce({ state: "completed", versionId: "order-version" });
    expect(await (await GET(request(), ctx)).json()).toEqual({ state: "completed", versionId: "order-version" });
  });
  it("rejects malformed keys before reading private state", async () => {
    expect((await GET(request("bad"), ctx)).status).toBe(400);
    expect(currentUser).not.toHaveBeenCalled();
    expect(readState).not.toHaveBeenCalled();
  });
});
