// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ user: vi.fn(), page: vi.fn(), record: vi.fn() }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: api.user }));
vi.mock("@/lib/db/services/kostnadsfri", () => ({ getKostnadsfriPageBySlug: api.page }));
vi.mock("@/lib/db/services/kostnadsfri-funnel-events", () => ({ recordKostnadsfriFunnelEvents: api.record }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: unknown, bucket: string, handler: () => Promise<Response>) => {
    if (bucket !== "kostnadsfri:steg") throw new Error("unexpected bucket");
    return handler();
  },
}));

import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { KOSTNADSFRI_CAMPAIGN_COOKIE, createKostnadsfriCampaignReceipt } from "@/lib/kostnadsfri/campaign-receipt";
import { POST } from "./route";

const SLUG = "fika-ab";
const MAIL_ID = "0123456789abcdef0123456789abcdef";
const VISIT = "fedcba9876543210fedcba9876543210";
const campaignUser = { id: "user_campaign", provider: "kostnadsfri", email: kostnadsfriCampaignEmail(SLUG) };
const marker = {
  version: 1, projectId: "p1", chatId: "c1", initialVersionId: "v1", activationMailId: MAIL_ID, origin: "mail",
  priorTextEdits: 0, expiresAt: Date.now() + 86_400_000,
};

function receipt(slug = SLUG) {
  return `${KOSTNADSFRI_CAMPAIGN_COOKIE}=${createKostnadsfriCampaignReceipt({ slug, sessionId: "sess_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" })}`;
}

function send(body: unknown, options: { cookie?: string; origin?: string } = {}) {
  return POST(new NextRequest("https://sajtmaskin.se/api/kostnadsfri/steg", {
    method: "POST",
    headers: {
      origin: options.origin ?? "https://sajtmaskin.se",
      "Content-Type": "application/json",
      ...(options.cookie === "" ? {} : { cookie: options.cookie ?? receipt() }),
    },
    body: JSON.stringify(body),
  }));
}

const batch = { visitId: VISIT, events: [{ event: "byggare-visad" }, { event: "byggare-tid", value: 90_000 }] };

beforeEach(() => {
  vi.clearAllMocks();
  api.user.mockResolvedValue(campaignUser);
  api.page.mockResolvedValue({ slug: SLUG, extra_data: { quickBuilder: marker } });
  api.record.mockResolvedValue(2);
});

describe("POST /api/kostnadsfri/steg (byggaren)", () => {
  it("stores the builder's events with the activation mail's id from the server's marker", async () => {
    const response = await send(batch);
    expect(response.status).toBe(204);
    expect(api.page).toHaveBeenCalledWith(SLUG);
    expect(api.record).toHaveBeenCalledWith([
      { slug: SLUG, messageId: MAIL_ID, visitId: VISIT, event: "byggare-visad", value: undefined },
      { slug: SLUG, messageId: MAIL_ID, visitId: VISIT, event: "byggare-tid", value: 90_000 },
    ]);
  });

  it("refuses without the campaign account, the matching receipt, or a mail-link builder", async () => {
    api.user.mockResolvedValueOnce({ id: "own", provider: "email", email: "kund@example.com" });
    expect((await send(batch)).status).toBe(403);
    api.user.mockResolvedValueOnce(null);
    expect((await send(batch)).status).toBe(403);
    expect((await send(batch, { cookie: "" })).status).toBe(403);
    expect((await send(batch, { cookie: receipt("annan-ab") })).status).toBe(403);
    // The classic path's builder carries no origin and is not tracked.
    api.page.mockResolvedValueOnce({ slug: SLUG, extra_data: { quickBuilder: { ...marker, origin: undefined } } });
    expect((await send(batch)).status).toBe(403);
    expect((await send(batch, { origin: "https://evil.example" })).status).toBe(403);
    expect(api.record).not.toHaveBeenCalled();
  });

  // Kontraktet: «Ett DB-fel ger 503». Ett fel när kontot eller inbjudan läses är inte ett nekat bevis.
  it("answers 503, not 403, when the account or the invitation cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    api.user.mockRejectedValueOnce(new Error("connection terminated"));
    expect((await send(batch)).status).toBe(503);
    api.page.mockRejectedValueOnce(new Error("connection terminated"));
    expect((await send(batch)).status).toBe(503);
    error.mockRestore();
    expect(api.record).not.toHaveBeenCalled();
  });

  it("accepts only the builder's own events", async () => {
    expect((await send({ visitId: VISIT, events: [{ event: "sidvisning" }] })).status).toBe(400);
    expect((await send({ visitId: VISIT, events: [{ event: "klick" }] })).status).toBe(400);
    expect(api.record).not.toHaveBeenCalled();
  });
});
