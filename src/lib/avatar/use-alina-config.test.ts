import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useAuthStore, type AuthUser } from "@/lib/auth/auth-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetAlinaAvatarConfig,
  readAlinaAvatarEnabled,
  resetAlinaAvatarConfigForTests,
  useAlinaAvatarEnabled,
} from "./use-alina-config";

const respond = (status: number, body: unknown = {}) =>
  vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }));

const signedIn: AuthUser = {
  id: "studio-user", name: null, email: null, image: null, diamonds: 0,
  provider: "email", github_username: null, github_connected: false, isAdmin: true,
};

beforeEach(() => {
  resetAlinaAvatarConfigForTests();
  useAuthStore.setState({ user: null, isInitialized: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null, isInitialized: false });
});

describe("readAlinaAvatarEnabled — /api/alina/config is the only switch", () => {
  it("is on only when the talserver answers enabled", async () => {
    vi.stubGlobal("fetch", respond(200, { enabled: true }));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledWith("/api/alina/config", { cache: "no-store" });
  });

  it.each([
    ["no talserver configured", 404, {}],
    ["not allowed for this account", 403, {}],
    ["talserver switched the chat off", 200, { enabled: false }],
    ["a body without the flag", 200, { debugEnabled: false }],
    ["the account reached its daily cap (H30)", 200, { enabled: false, reason: "user_cap" }],
    ["the visitor is outside ALINA_AVATAR_AUDIENCE (H30)", 200, { enabled: false, reason: "audience" }],
  ])("is off when %s", async (_case, status, body) => {
    vi.stubGlobal("fetch", respond(status, body));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(false);
  });

  it("asks once per page load and retries after a network error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(false);
    vi.stubGlobal("fetch", respond(200, { enabled: true }));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(true);
    await expect(readAlinaAvatarEnabled()).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("asks again on the next mount after a talserver or counter outage, but keeps a refusal (H30)", async () => {
    vi.stubGlobal("fetch", respond(200, { enabled: false, reason: "unavailable" }));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(false);
    vi.stubGlobal("fetch", respond(200, { enabled: false, reason: "audience" }));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(false);
    await expect(readAlinaAvatarEnabled()).resolves.toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("asks again after the scene went back to text (H30)", async () => {
    vi.stubGlobal("fetch", respond(200, { enabled: true }));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(true);
    forgetAlinaAvatarConfig();
    vi.stubGlobal("fetch", respond(200, { enabled: false, reason: "user_cap" }));
    await expect(readAlinaAvatarEnabled()).resolves.toBe(false);
  });

  it("rechecks a mounted studio after sign-in and clears the old result on sign-out", async () => {
    const fetchConfig = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ enabled: true }))
      .mockResolvedValueOnce(Response.json({}, { status: 401 }));
    vi.stubGlobal("fetch", fetchConfig);
    const { result } = renderHook(useAlinaAvatarEnabled);
    await act(async () => { await readAlinaAvatarEnabled(); });
    expect(result.current).toBe(false);
    act(() => useAuthStore.getState().setUser(signedIn));
    await waitFor(() => expect(result.current).toBe(true));
    act(() => useAuthStore.getState().setUser(null));
    expect(result.current).toBe(false);
    await act(async () => { await readAlinaAvatarEnabled(); });
    expect(fetchConfig).toHaveBeenCalledTimes(3);
  });

  it("keeps the active visitor's response when an earlier request fails late", async () => {
    let finishPrevious!: (response: Response) => void;
    const previousResponse = new Promise<Response>((resolve) => { finishPrevious = resolve; });
    const fetchConfig = vi.fn()
      .mockReturnValueOnce(previousResponse)
      .mockResolvedValueOnce(Response.json({ enabled: true }));
    vi.stubGlobal("fetch", fetchConfig);
    const previous = readAlinaAvatarEnabled();
    useAuthStore.getState().setUser(signedIn);
    await expect(readAlinaAvatarEnabled()).resolves.toBe(true);
    finishPrevious(Response.json({}, { status: 403 }));
    await expect(previous).resolves.toBe(false);
    await expect(readAlinaAvatarEnabled()).resolves.toBe(true);
    expect(fetchConfig).toHaveBeenCalledTimes(2);
  });
});
