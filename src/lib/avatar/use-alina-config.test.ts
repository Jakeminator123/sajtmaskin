import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAlinaAvatarEnabled, resetAlinaAvatarConfigForTests } from "./use-alina-config";

const respond = (status: number, body: unknown = {}) =>
  vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }));

beforeEach(() => resetAlinaAvatarConfigForTests());
afterEach(() => vi.unstubAllGlobals());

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
});
