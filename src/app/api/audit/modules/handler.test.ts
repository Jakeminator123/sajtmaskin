import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const prepareCredits = vi.hoisted(() => vi.fn());
const runWebsiteAudit = vi.hoisted(() => vi.fn());
const commit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/credits/server", () => ({
  prepareCredits,
  remainingCreditsAfterCharge: ({ diamonds, cost, charged }: { diamonds: number; cost: number; charged: boolean }) =>
    charged ? Math.max(0, diamonds - cost) : diamonds,
}));
vi.mock("@/lib/db/services/pricing-settings", () => ({
  resolvePricingSettings: vi.fn(async () => ({ creditActionPrices: {} })),
}));
vi.mock("@/lib/db/services/transactions", () => {
  class InsufficientCreditsError extends Error {
    readonly required: number;
    readonly available: number;
    constructor(required: number, available: number) {
      super(`Insufficient credits: need ${required}, have ${available}`);
      this.name = "InsufficientCreditsError";
      this.required = required;
      this.available = available;
    }
  }
  return { InsufficientCreditsError };
});
vi.mock("@/lib/audit/run-website-audit", () => ({
  runWebsiteAudit,
  mapWebsiteAuditException: () => ({ error: "Analysen misslyckades", status: 500 }),
}));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: NextRequest, _bucket: string, handler: () => Promise<Response>) =>
    handler(),
}));

const { POST } = await import("./handler");
const { InsufficientCreditsError } = await import("@/lib/db/services/transactions");

function request(): NextRequest {
  return new NextRequest("http://localhost/api/audit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://example.com", auditMode: "basic" }),
  });
}

describe("H03: analysens fasta drag ger aldrig minussaldo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    prepareCredits.mockResolvedValue({
      ok: true,
      cost: 15,
      user: { id: "user_1", diamonds: 15 },
      isTest: false,
      usingFreeGeneration: false,
      usingExistingEntitlement: false,
      commit,
    });
    runWebsiteAudit.mockResolvedValue({ ok: true, result: { score: 80 }, usedFallback: false });
  });

  it("charges with the overdraft guard and returns the result", async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(commit).toHaveBeenCalledWith({ rejectIfNegative: true });
    expect(await response.json()).toMatchObject({ success: true, creditsRemaining: 0 });
  });

  it("answers 402 without the result when a raced charge would go negative", async () => {
    commit.mockRejectedValueOnce(new InsufficientCreditsError(15, 4));

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(402);
    expect(body).toMatchObject({ success: false, insufficientCredits: true, required: 15, current: 4 });
    expect(body.result).toBeUndefined();
  });
});
