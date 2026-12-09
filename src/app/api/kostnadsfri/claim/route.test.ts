import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getCurrentUser = vi.hoisted(() => vi.fn());
const transferKostnadsfriCampaignAccount = vi.hoisted(() => vi.fn());
const findKostnadsfriCampaignUserClaimedBy = vi.hoisted(() => vi.fn());
const trackCampaignRegister = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/db/services/kostnadsfri-account", () => ({
  findKostnadsfriCampaignUserClaimedBy,
  transferKostnadsfriCampaignAccount,
}));
vi.mock("@/lib/data/redis", () => ({ getRedis: () => null }));
vi.mock("@/lib/analytics/track-campaign-register", () => ({ trackCampaignRegister }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: unknown, _key: string, handler: () => Promise<Response>) => handler(),
}));

import {
  acquireUserGenerationLock,
  releaseChatGenerationLock,
  resetChatGenerationLocksForTests,
} from "@/lib/gen/stream/generation-lock";
import { CAMPAIGN_CLAIM_MARKER_COOKIE } from "@/lib/kostnadsfri/campaign-account";
import {
  CAMPAIGN_CLAIM_COOKIE_HOST,
  createCampaignClaimTicket,
  kostnadsfriCampaignEmail,
} from "@/lib/kostnadsfri/campaign-account-ticket";
import {
  KOSTNADSFRI_CAMPAIGN_COOKIE,
  createKostnadsfriCampaignReceipt,
} from "@/lib/kostnadsfri/campaign-receipt";
import { POST } from "./route";

const SLUG = "inbjudan-a";

function receiptCookie(slug: string): string {
  const receipt = createKostnadsfriCampaignReceipt({
    slug,
    sessionId: "sess_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  });
  return `${KOSTNADSFRI_CAMPAIGN_COOKIE}=${receipt}`;
}

function claimCookies(slug: string, ticket: string): string {
  return `${receiptCookie(slug)}; ${CAMPAIGN_CLAIM_COOKIE_HOST}=${ticket}`;
}

function claimRequest(body: unknown, cookie?: string): NextRequest {
  return new NextRequest("https://sajtmaskin.se/api/kostnadsfri/claim", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

const campaignUser = {
  id: "user_campaign",
  provider: "kostnadsfri",
  email: kostnadsfriCampaignEmail(SLUG),
};
const ownUser = { id: "user_own", provider: "email" };

beforeEach(() => {
  vi.clearAllMocks();
  resetChatGenerationLocksForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetChatGenerationLocksForTests();
});

describe("POST /api/kostnadsfri/claim", () => {
  it("starts only from an unsaved campaign account and sets a host-only ticket", async () => {
    getCurrentUser.mockResolvedValue(campaignUser);
    const response = await POST(claimRequest({ action: "start" }, receiptCookie(SLUG)));
    expect(response.status).toBe(200);
    const setCookies = response.headers.getSetCookie();
    const ticket = setCookies.find((cookie) => cookie.startsWith(`${CAMPAIGN_CLAIM_COOKIE_HOST}=`));
    const marker = setCookies.find((cookie) => cookie.startsWith(`${CAMPAIGN_CLAIM_MARKER_COOKIE}=`));
    expect(ticket?.toLowerCase()).toContain("httponly");
    expect(ticket?.toLowerCase()).toContain("secure");
    expect(marker?.startsWith(`${CAMPAIGN_CLAIM_MARKER_COOKIE}=1`)).toBe(true);
    expect(marker?.toLowerCase()).not.toContain("httponly");

    getCurrentUser.mockResolvedValue(ownUser);
    expect((await POST(claimRequest({ action: "start" }))).status).toBe(409);
  });

  it("requires a signed-in caller", async () => {
    getCurrentUser.mockResolvedValue(null);
    expect((await POST(claimRequest({ action: "complete" }))).status).toBe(401);
    expect(transferKostnadsfriCampaignAccount).not.toHaveBeenCalled();
  });

  it("does not complete while still signed in as a campaign account", async () => {
    getCurrentUser.mockResolvedValue(campaignUser);
    const ticket = createCampaignClaimTicket("user_campaign", SLUG);
    const response = await POST(
      claimRequest({ action: "complete" }, claimCookies(SLUG, ticket)),
    );
    expect(response.status).toBe(409);
    expect(transferKostnadsfriCampaignAccount).not.toHaveBeenCalled();
  });

  it("refuses to complete without a valid ticket", async () => {
    getCurrentUser.mockResolvedValue(ownUser);
    const response = await POST(
      claimRequest({ action: "complete" }, `${CAMPAIGN_CLAIM_COOKIE_HOST}=forged.ticket`),
    );
    expect(response.status).toBe(400);
    expect(transferKostnadsfriCampaignAccount).not.toHaveBeenCalled();
  });

  it("moves the ticket's campaign account to the caller, ignoring ids in the body", async () => {
    getCurrentUser.mockResolvedValue(ownUser);
    transferKostnadsfriCampaignAccount.mockResolvedValue({ status: "transferred", projects: 1 });
    const ticket = createCampaignClaimTicket("user_campaign", SLUG);
    const response = await POST(
      claimRequest(
        { action: "complete", campaignUserId: "victim" },
        claimCookies(SLUG, ticket),
      ),
    );

    expect(response.status).toBe(200);
    expect(transferKostnadsfriCampaignAccount).toHaveBeenCalledWith({
      campaignUserId: "user_campaign",
      targetUserId: "user_own",
    });
    expect(response.headers.get("set-cookie")).toMatch(
      new RegExp(`${CAMPAIGN_CLAIM_COOKIE_HOST}=;.*Max-Age=0`, "i"),
    );
  });

  it("väntar med sparandet tills den pågående genereringen har avräknats", async () => {
    getCurrentUser.mockResolvedValue(ownUser);
    const held = await acquireUserGenerationLock("user_campaign");
    expect(held.status).toBe("acquired");
    if (held.status !== "acquired") return;
    const ticket = createCampaignClaimTicket("user_campaign", SLUG);
    const duringGeneration = await POST(
      claimRequest({ action: "complete" }, claimCookies(SLUG, ticket)),
    );

    expect(duringGeneration.status).toBe(503);
    await expect(duringGeneration.json()).resolves.toMatchObject({
      code: "generation_in_progress",
    });
    expect(transferKostnadsfriCampaignAccount).not.toHaveBeenCalled();
    expect(duringGeneration.headers.get("set-cookie") ?? "").not.toMatch(/Max-Age=0/i);

    await releaseChatGenerationLock(held.lock);
    transferKostnadsfriCampaignAccount.mockResolvedValue({ status: "transferred", projects: 1 });
    const afterSettlement = await POST(
      claimRequest({ action: "complete" }, claimCookies(SLUG, ticket)),
    );
    expect(afterSettlement.status).toBe(200);
    expect(transferKostnadsfriCampaignAccount).toHaveBeenCalledTimes(1);
    const released = await acquireUserGenerationLock("user_campaign");
    expect(released.status).toBe("acquired");
    if (released.status === "acquired") await releaseChatGenerationLock(released.lock);
  });

  it("flyttar inte kontot när generationslåset inte kan läsas", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    getCurrentUser.mockResolvedValue(ownUser);
    const ticket = createCampaignClaimTicket("user_campaign", SLUG);
    const response = await POST(
      claimRequest({ action: "complete" }, claimCookies(SLUG, ticket)),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "generation_lock_unavailable" });
    expect(transferKostnadsfriCampaignAccount).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie") ?? "").not.toMatch(/Max-Age=0/i);
  });

  // Ägarbeslut 2026-12-08: registreringen startas av Ladda ner/Publicera och mäts.
  it("mäter att registreringsrutan visades för åtgärden kunden tryckte på", async () => {
    getCurrentUser.mockResolvedValue(campaignUser);
    const response = await POST(
      claimRequest({ action: "start", intent: "download" }, receiptCookie(SLUG)),
    );
    expect(response.status).toBe(200);
    expect(trackCampaignRegister).toHaveBeenCalledWith(
      expect.anything(),
      "visad",
      "download",
      "user_campaign",
    );
  });

  it("mäter inget utan åtgärd och nekar en okänd åtgärd", async () => {
    getCurrentUser.mockResolvedValue(campaignUser);
    expect((await POST(claimRequest({ action: "start" }, receiptCookie(SLUG)))).status).toBe(200);
    expect(trackCampaignRegister).not.toHaveBeenCalled();
    expect(
      (await POST(claimRequest({ action: "start", intent: "pay" }, receiptCookie(SLUG)))).status,
    ).toBe(400);
  });

  it("mäter en slutförd registrering bara när projekten har flyttats", async () => {
    getCurrentUser.mockResolvedValue(ownUser);
    const ticket = createCampaignClaimTicket("user_campaign", SLUG);
    transferKostnadsfriCampaignAccount.mockResolvedValueOnce({ status: "already_claimed" });
    await POST(claimRequest({ action: "complete", intent: "publish" }, claimCookies(SLUG, ticket)));
    expect(trackCampaignRegister).not.toHaveBeenCalled();

    transferKostnadsfriCampaignAccount.mockResolvedValueOnce({ status: "transferred", projects: 1 });
    const response = await POST(
      claimRequest({ action: "complete", intent: "publish" }, claimCookies(SLUG, ticket)),
    );
    expect(response.status).toBe(200);
    // Raden bär kampanjkontot (ur den signerade biljetten), så admin kan knyta den till inbjudan.
    expect(trackCampaignRegister).toHaveBeenCalledWith(
      expect.anything(),
      "klar",
      "publish",
      "user_campaign",
    );
  });

  // Trattloggen 2026-12-08: byggaren säger att den fortsatte med åtgärden.
  it("mäter en återupptagen åtgärd när inbjudans kampanjkonto är sparat till anroparen", async () => {
    getCurrentUser.mockResolvedValue(ownUser);
    findKostnadsfriCampaignUserClaimedBy.mockResolvedValue("user_campaign");
    const response = await POST(
      claimRequest({ action: "resumed", intent: "github", campaignUserId: "victim" }, receiptCookie(SLUG)),
    );

    expect(response.status).toBe(200);
    expect(findKostnadsfriCampaignUserClaimedBy).toHaveBeenCalledWith({
      email: kostnadsfriCampaignEmail(SLUG),
      slug: SLUG,
      ownerUserId: "user_own",
    });
    expect(trackCampaignRegister).toHaveBeenCalledWith(
      expect.anything(),
      "aterupptagen",
      "github",
      "user_campaign",
    );
    expect(transferKostnadsfriCampaignAccount).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("mäter ingen återupptagen åtgärd utan bevis", async () => {
    getCurrentUser.mockResolvedValue(ownUser);
    findKostnadsfriCampaignUserClaimedBy.mockResolvedValue(null);
    // Inte sparat till anroparen.
    expect((await POST(claimRequest({ action: "resumed", intent: "download" }, receiptCookie(SLUG)))).status).toBe(409);
    // Inget kampanjkvitto.
    expect((await POST(claimRequest({ action: "resumed", intent: "download" }))).status).toBe(409);
    // Ingen åtgärd.
    findKostnadsfriCampaignUserClaimedBy.mockResolvedValue("user_campaign");
    expect((await POST(claimRequest({ action: "resumed" }, receiptCookie(SLUG)))).status).toBe(409);
    // Fortfarande inloggad som kampanjkontot.
    getCurrentUser.mockResolvedValue(campaignUser);
    expect((await POST(claimRequest({ action: "resumed", intent: "download" }, receiptCookie(SLUG)))).status).toBe(409);
    expect(trackCampaignRegister).not.toHaveBeenCalled();
  });

  it("reports an invitation that someone already saved", async () => {
    getCurrentUser.mockResolvedValue(ownUser);
    transferKostnadsfriCampaignAccount.mockResolvedValue({ status: "already_claimed" });
    const ticket = createCampaignClaimTicket("user_campaign", SLUG);
    const response = await POST(
      claimRequest({ action: "complete" }, claimCookies(SLUG, ticket)),
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "already_claimed" });
  });
});
