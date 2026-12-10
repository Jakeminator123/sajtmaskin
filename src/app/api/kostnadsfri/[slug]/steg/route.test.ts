// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { newQuickDemo, quickInviteUrl, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickMailTokens } from "@/lib/kostnadsfri/quick-mail-link";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { POST } from "./route";

const api = vi.hoisted(() => ({ get: vi.fn(), record: vi.fn(), bucket: "" }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: unknown, bucket: string, fn: () => unknown) => {
    api.bucket = bucket;
    return fn();
  },
}));
vi.mock("@/lib/db/services/kostnadsfri", () => ({ getKostnadsfriPageBySlug: api.get }));
vi.mock("@/lib/db/services/kostnadsfri-funnel-events", () => ({ recordKostnadsfriFunnelEvents: api.record }));

const host = "https://demo.example";
const slug = "fika-ab";
const MAIL_ID = "0123456789abcdef0123456789abcdef";
const VISIT = "fedcba9876543210fedcba9876543210";
let row: KostnadsfriPage;
let draft: QuickDemo;
let mailToken: string;

function send(body: unknown, options: { key?: string; origin?: string; raw?: string } = {}) {
  const request = new NextRequest(`${host}/api/kostnadsfri/${slug}/steg`, {
    method: "POST",
    headers: { origin: options.origin ?? host, "x-quick-view": options.key ?? mailToken, "Content-Type": "application/json" },
    body: options.raw ?? JSON.stringify(body),
  });
  return POST(request, { params: Promise.resolve({ slug }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "local-test-seed");
  draft = newQuickDemo(prepareQuickSite({ companyName: "Fika AB", industry: "Restaurang/Café", businessDescription: "Kafé." })!);
  row = { slug, id: 5, company_name: "Fika AB", status: "active", expires_at: null, extra_data: { quickDemo: draft } } as unknown as KostnadsfriPage;
  const tokens = prepareQuickMailTokens(row, draft, { mailId: MAIL_ID, variant: "rent" });
  draft = tokens.next!;
  row = { ...row, extra_data: { quickDemo: draft } } as unknown as KostnadsfriPage;
  mailToken = tokens.view;
  api.get.mockResolvedValue(row);
  api.record.mockResolvedValue(1);
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/kostnadsfri/<slug>/steg", () => {
  it("stores the batch with the mail id taken from the mail's own token", async () => {
    const response = await send({
      visitId: VISIT,
      events: [{ event: "sidvisning" }, { event: "fraga1-svar", value: 4200 }],
    });
    expect(response.status).toBe(204);
    expect(api.bucket).toBe("kostnadsfri:steg");
    expect(api.record).toHaveBeenCalledWith([
      { slug, messageId: MAIL_ID, visitId: VISIT, event: "sidvisning", value: undefined },
      { slug, messageId: MAIL_ID, visitId: VISIT, event: "fraga1-svar", value: 4200 },
    ]);
  });

  it("refuses the classic path's long key, a wrong token and another origin without writing", async () => {
    const longKey = new URL(quickInviteUrl(row, draft)).searchParams.get("visa")!;
    const body = { visitId: VISIT, events: [{ event: "sidvisning" }] };
    expect((await send(body, { key: longKey })).status).toBe(403);
    expect((await send(body, { key: "A".repeat(27) })).status).toBe(403);
    expect((await send(body, { origin: "https://evil.example" })).status).toBe(403);
    api.get.mockResolvedValue(null);
    expect((await send(body)).status).toBe(403);
    expect(api.record).not.toHaveBeenCalled();
  });

  it("rejects builder-only and server-only events, bad ids and oversized batches", async () => {
    const bad = [
      { visitId: VISIT, events: [{ event: "klick" }] },
      { visitId: VISIT, events: [{ event: "byggare-visad" }] },
      { visitId: "not-hex", events: [{ event: "sidvisning" }] },
      { visitId: VISIT, events: [] },
      { visitId: VISIT, events: Array.from({ length: 21 }, () => ({ event: "sidtid", value: 1 })) },
      { visitId: VISIT, events: [{ event: "sidtid", value: -5 }] },
    ];
    for (const body of bad) expect((await send(body)).status).toBe(400);
    expect((await send(null, { raw: "{" })).status).toBe(400);
    expect((await send(null, { raw: "x".repeat(5_000) })).status).toBe(413);
    expect(api.record).not.toHaveBeenCalled();
  });

  it("answers 503 when the log cannot be written and is closed when the quick flow is off", async () => {
    api.record.mockRejectedValue(new Error("relation does not exist"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await send({ visitId: VISIT, events: [{ event: "sidvisning" }] })).status).toBe(503);
    error.mockRestore();
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect((await send({ visitId: VISIT, events: [{ event: "sidvisning" }] })).status).toBe(403);
  });

  // Kontraktet: «Ett DB-fel ger 503». Ett fel när inbjudan läses är inte ett nekat bevis.
  it("answers 503, not 403, when the invitation cannot be read", async () => {
    api.get.mockRejectedValue(new Error("connection terminated"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await send({ visitId: VISIT, events: [{ event: "sidvisning" }] })).status).toBe(503);
    error.mockRestore();
    expect(api.record).not.toHaveBeenCalled();
  });
});
