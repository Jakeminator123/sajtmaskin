import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const suppressKostnadsfriEmail = vi.hoisted(() => vi.fn());
const findKostnadsfriMailRecipient = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/kostnadsfri-mail-suppressions", () => ({
  suppressKostnadsfriEmail,
  findKostnadsfriMailRecipient,
}));

import { POST } from "./route";

const KEY = "test-register-key";

function post(body: unknown, key: string | null = KEY) {
  return new Request("http://localhost/api/kostnadsfri/suppressions", {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "x-api-key": key } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env.KOSTNADSFRI_API_KEY = KEY;
  suppressKostnadsfriEmail.mockImplementation(async ({ email, source }: { email: string; source: string }) => ({
    email,
    suppressedAt: "2026-12-14T08:00:00.000Z",
    source,
    created: true,
  }));
  findKostnadsfriMailRecipient.mockResolvedValue(null);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  delete process.env.KOSTNADSFRI_API_KEY;
});

describe("POST /api/kostnadsfri/suppressions", () => {
  it("requires the register key", async () => {
    expect((await POST(post({ email: "ada@acme.se" }, null))).status).toBe(401);
    expect((await POST(post({ email: "ada@acme.se" }, "wrong"))).status).toBe(401);
    delete process.env.KOSTNADSFRI_API_KEY;
    expect((await POST(post({ email: "ada@acme.se" }, ""))).status).toBe(401);
    expect(suppressKostnadsfriEmail).not.toHaveBeenCalled();
  });

  it("puts a «nej tack» address on the list without any company row", async () => {
    const res = await POST(post({
      email: "  Ada@Acme.SE ",
      source: "reply",
      suppressedAt: "2026-12-13T07:30:00+01:00",
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      created: true,
      suppression: { email: "ada@acme.se", suppressedAt: "2026-12-14T08:00:00.000Z", source: "reply" },
    });
    expect(suppressKostnadsfriEmail).toHaveBeenCalledWith({
      email: "ada@acme.se",
      source: "reply",
      at: new Date("2026-12-13T06:30:00.000Z"),
    });
  });

  it("defaults to a manual suppression and reports an address that was already listed", async () => {
    suppressKostnadsfriEmail.mockResolvedValueOnce({
      email: "ada@acme.se",
      suppressedAt: "2026-11-01T10:00:00.000Z",
      source: "one-click",
      created: false,
    });
    const res = await POST(post({ email: "ada@acme.se" }));
    expect(await res.json()).toEqual({
      success: true,
      created: false,
      suppression: { email: "ada@acme.se", suppressedAt: "2026-11-01T10:00:00.000Z", source: "one-click" },
    });
    expect(suppressKostnadsfriEmail).toHaveBeenCalledWith({ email: "ada@acme.se", source: "manual" });
  });

  it("rejects a body that is not one address with a known source", async () => {
    for (const body of [
      "not json",
      {},
      { email: "not-an-address" },
      { email: "ada@acme.se", source: "one-click" },
      { email: "ada@acme.se", suppressedAt: "2026-12-13 07:30" },
      { email: "ada@acme.se", slug: "acme-ab" },
      { email: "ada@acme.se", messageId: "inte-ett-mejl-id" },
      { email: "två@snabel@acme.se" },
      { email: 7 },
    ]) {
      expect((await POST(post(body))).status, JSON.stringify(body)).toBe(400);
    }
    expect(suppressKostnadsfriEmail).not.toHaveBeenCalled();
  });

  it("accepts every address the one-click path accepts, also outside ASCII", async () => {
    for (const email of ["info@åkeri.se", "Anna.Öberg@firma.se"]) {
      const res = await POST(post({ email, source: "reply" }));
      expect(res.status, email).toBe(200);
      expect((await res.json()).suppression.email).toBe(email.toLowerCase());
    }
  });

  it("also blocks the address the answered mail went to when the reply came from another one", async () => {
    const messageId = "a".repeat(32);
    findKostnadsfriMailRecipient.mockResolvedValueOnce(" Info@Acme.se ");
    const res = await POST(post({ email: "anna@privat.se", source: "reply", messageId, suppressedAt: "2026-12-13T06:30:00Z" }));
    expect(res.status).toBe(200);
    expect(findKostnadsfriMailRecipient).toHaveBeenCalledWith(messageId);
    const at = new Date("2026-12-13T06:30:00.000Z");
    expect(suppressKostnadsfriEmail.mock.calls.map(([input]) => input)).toEqual([
      { email: "anna@privat.se", source: "reply", at },
      { email: "info@acme.se", source: "reply", at },
    ]);
    expect((await res.json()).mailRecipient).toEqual({
      email: "info@acme.se", suppressedAt: "2026-12-14T08:00:00.000Z", source: "reply", created: true,
    });
  });

  it("writes one row when the reply came from the mailed address or the mail id is unknown", async () => {
    const messageId = "b".repeat(32);
    findKostnadsfriMailRecipient.mockResolvedValueOnce("ADA@acme.se");
    const same = await POST(post({ email: "ada@acme.se", source: "reply", messageId }));
    expect(await same.json()).not.toHaveProperty("mailRecipient");
    const unknown = await POST(post({ email: "ada@acme.se", source: "reply", messageId }));
    expect(unknown.status).toBe(200);
    expect(suppressKostnadsfriEmail).toHaveBeenCalledTimes(2);
    // Without a mail id the mail register is never read.
    await POST(post({ email: "ada@acme.se", source: "reply" }));
    expect(findKostnadsfriMailRecipient).toHaveBeenCalledTimes(2);
  });

  it("answers 503 when the answered mail cannot be looked up, so the caller tries again", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    findKostnadsfriMailRecipient.mockRejectedValueOnce(new Error("db down for ada@acme.se"));
    const res = await POST(post({ email: "ada@acme.se", source: "reply", messageId: "c".repeat(32) }));
    expect(res.status).toBe(503);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("ada@acme.se");
  });

  it("answers 503, not a final 400, when a valid address has no row after the write", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    suppressKostnadsfriEmail.mockResolvedValueOnce(null);
    const res = await POST(post({ email: "ada@acme.se", source: "reply" }));
    expect(res.status).toBe(503);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("answers 503 without the address in the log when the list cannot be written", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    suppressKostnadsfriEmail.mockRejectedValueOnce(new Error("insert failed for ada@acme.se"));
    const res = await POST(post({ email: "ada@acme.se", source: "reply" }));
    expect(res.status).toBe(503);
    expect((await res.json()).success).toBe(false);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("ada@acme.se");
  });
});
