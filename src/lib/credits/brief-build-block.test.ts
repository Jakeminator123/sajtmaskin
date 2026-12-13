import { beforeEach, describe, expect, it, vi } from "vitest";

const getQualityGateBuildBlock = vi.hoisted(() => vi.fn());
const hasKostnadsfriCampaignEntitlement = vi.hoisted(() => vi.fn());
const isTestUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {} }));
vi.mock("@/lib/db/services/generation-billing", () => ({
  getQualityGateBuildBlock,
  QUALITY_GATE_BUILD_BLOCK_CODE: "quality_gate_build_block",
  qualityGateBuildBlockMessage: () => "spärrad",
}));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({ hasKostnadsfriCampaignEntitlement }));
vi.mock("@/lib/db/services/users", () => ({ isTestUser }));

import { readBriefQualityGateBuildBlock } from "./brief-build-block";

const USER = { id: "user-1", email: "kund@example.se" } as never;
const BLOCK = { blocked: true, rejections: 3, reopensAt: new Date("2026-12-13T09:30:00.000Z") };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  isTestUser.mockReturnValue(false);
  hasKostnadsfriCampaignEntitlement.mockResolvedValue(false);
  getQualityGateBuildBlock.mockResolvedValue(BLOCK);
});

// F07 step 2 (D04, point B): the Deep Brief's block, with the build start's exceptions.
describe("readBriefQualityGateBuildBlock", () => {
  it("answers the account's block for a new project and for the caller's own ordinary project", async () => {
    expect(await readBriefQualityGateBuildBlock({ user: USER, projectId: null })).toEqual(BLOCK);
    expect(hasKostnadsfriCampaignEntitlement).not.toHaveBeenCalled();
    expect(await readBriefQualityGateBuildBlock({ user: USER, projectId: "proj-1" })).toEqual(BLOCK);
    expect(hasKostnadsfriCampaignEntitlement).toHaveBeenCalledWith("proj-1", "user-1");
    expect(getQualityGateBuildBlock).toHaveBeenCalledWith("user-1");
  });

  it("answers null when the block does not hold", async () => {
    getQualityGateBuildBlock.mockResolvedValue({ blocked: false });
    expect(await readBriefQualityGateBuildBlock({ user: USER, projectId: null })).toBeNull();
  });

  it("never blocks a test account, nor a project with a free-build invitation (the build start decides)", async () => {
    isTestUser.mockReturnValueOnce(true);
    expect(await readBriefQualityGateBuildBlock({ user: USER, projectId: null })).toBeNull();
    hasKostnadsfriCampaignEntitlement.mockResolvedValueOnce(true);
    expect(await readBriefQualityGateBuildBlock({ user: USER, projectId: "proj-campaign" })).toBeNull();
    expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
  });

  it("fails open: an unreadable invitation or block lets the brief run", async () => {
    hasKostnadsfriCampaignEntitlement.mockRejectedValueOnce(new Error("db blink"));
    expect(await readBriefQualityGateBuildBlock({ user: USER, projectId: "proj-1" })).toBeNull();
    expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
    getQualityGateBuildBlock.mockRejectedValueOnce(new Error("db blink"));
    expect(await readBriefQualityGateBuildBlock({ user: USER, projectId: null })).toBeNull();
  });
});
