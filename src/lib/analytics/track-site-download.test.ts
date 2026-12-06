import { beforeEach, describe, expect, it, vi } from "vitest";

const after = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn());
const getSessionIdFromRequest = vi.hoisted(() => vi.fn());
const recordPageView = vi.hoisted(() => vi.fn());

vi.mock("next/server", () => ({ after }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/auth/session", () => ({ getSessionIdFromRequest }));
vi.mock("@/lib/db/services/analytics", () => ({ recordPageView }));

const { trackSiteDownload } = await import("./track-site-download");

const request = () => new Request("http://localhost/api/download");

describe("H17: trackSiteDownload", () => {
  let scheduled: Array<() => Promise<void>>;

  beforeEach(() => {
    vi.clearAllMocks();
    scheduled = [];
    after.mockImplementation((task: () => Promise<void>) => {
      scheduled.push(task);
    });
    getSessionIdFromRequest.mockReturnValue("sess_1");
    recordPageView.mockResolvedValue(undefined);
  });

  it("writes nothing before the response; afterwards only path, session and account", async () => {
    trackSiteDownload(request(), "github", "user_1");

    expect(recordPageView).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    await scheduled[0]();
    expect(recordPageView).toHaveBeenCalledWith("/nedladdning/github", "sess_1", "user_1");
    expect(getCurrentUser).not.toHaveBeenCalled();
  });

  it("looks the account up after the response when the route does not know it", async () => {
    getCurrentUser.mockResolvedValue({ id: "user_2" });
    const req = request();
    trackSiteDownload(req, "zip");
    await scheduled[0]();

    expect(getCurrentUser).toHaveBeenCalledWith(req);
    expect(recordPageView).toHaveBeenCalledWith("/nedladdning/zip", "sess_1", "user_2");
  });

  it("counts a guest download without an account", async () => {
    getCurrentUser.mockResolvedValue(null);
    getSessionIdFromRequest.mockReturnValue(null);
    trackSiteDownload(request(), "zip");
    await scheduled[0]();

    expect(recordPageView).toHaveBeenCalledWith("/nedladdning/zip", undefined, undefined);
  });

  it("swallows a failed write and a missing request scope", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      recordPageView.mockRejectedValueOnce(new Error("relation does not exist"));
      trackSiteDownload(request(), "zip", "user_1");
      await expect(scheduled[0]()).resolves.toBeUndefined();

      after.mockImplementationOnce(() => {
        throw new Error("`after` was called outside a request scope.");
      });
      expect(() => trackSiteDownload(request(), "zip", "user_1")).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});
