import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getCurrentUser = vi.hoisted(() => vi.fn());
const isTestUser = vi.hoisted(() => vi.fn(() => false));
const resolvePricingSettings = vi.hoisted(() =>
  vi.fn(async () => ({ creditActionPrices: {} as Record<string, unknown> })),
);
const createTransaction = vi.hoisted(() => vi.fn());
const getTransactionByIdempotency = vi.hoisted(() => vi.fn(async () => null));
const getKostnadsfriCampaignPolicy = vi.hoisted(() => vi.fn(async () => null));

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/db/services/users", () => ({ isTestUser }));
vi.mock("@/lib/db/services/pricing-settings", () => ({ resolvePricingSettings }));
vi.mock("@/lib/db/services/transactions", () => ({
  createTransaction,
  getTransactionByIdempotency,
}));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({ getKostnadsfriCampaignPolicy }));

import { prepareCredits } from "@/lib/credits/server";
import { GET } from "./route";

function request(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/credits/check?${query}`);
}

describe("H03: /api/credits/check svarar som grinden", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isTestUser.mockReturnValue(false);
    resolvePricingSettings.mockResolvedValue({ creditActionPrices: {} });
  });

  // Granskarens tre fall: gratisgenerering på Extra hög, saldo under
  // startkravet på Låg och negativt saldo. Routen och grinden ska ge samma
  // besked med samma text, eftersom båda läser evaluateCredits.
  it.each([
    {
      label: "0 credits with the free generation left, on Extra hög",
      account: { diamonds: 0, free_generation_available: true },
      modelId: "ultra",
      required: 75,
    },
    {
      label: "8 credits on Låg, below the start requirement 10",
      account: { diamonds: 8, free_generation_available: false },
      modelId: "pro",
      required: 10,
    },
    {
      label: "a negative balance after an overdrawn build",
      account: { diamonds: -4, free_generation_available: true },
      modelId: "pro",
      required: 10,
    },
  ])("denies $label exactly like the gate", async ({ account, modelId, required }) => {
    getCurrentUser.mockResolvedValue({ id: "user-1", email: "user@example.com", ...account });

    const response = await GET(
      request(`action=generate&modelId=${modelId}&executionMode=codegen`),
    );
    const body = await response.json();
    const gate = await prepareCredits(
      new Request("http://localhost/api/engine/chats"),
      "prompt.create",
      { modelId },
      { allowFreeGeneration: true },
    );

    expect(gate.ok).toBe(false);
    if (gate.ok) return;
    const gateBody = await gate.response.json();
    expect(gate.response.status).toBe(402);
    expect(body).toMatchObject({
      canProceed: false,
      reason: gateBody.error,
      balance: account.diamonds,
      required,
      usingFreeGeneration: false,
    });
    expect(gateBody).toMatchObject({ current: account.diamonds, required });
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("does not advertise the free generation on Extra hög", async () => {
    getCurrentUser.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      diamonds: 0,
      free_generation_available: true,
    });
    const body = await (
      await GET(request("action=generate&modelId=ultra&executionMode=codegen"))
    ).json();
    expect(body).toMatchObject({
      freeGenerationEligible: false,
      freeGenerationAvailable: false,
      accountFreeGenerationAvailable: true,
    });
  });

  // H19: förvalet Hög får den kostnadsfria första genereringen, precis som grinden.
  it("advertises the free generation on Hög exactly like the gate", async () => {
    getCurrentUser.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      diamonds: 0,
      free_generation_available: true,
    });
    const body = await (
      await GET(request("action=generate&modelId=premium&executionMode=codegen"))
    ).json();
    const gate = await prepareCredits(
      new Request("http://localhost/api/engine/chats"),
      "prompt.create",
      { modelId: "premium" },
      { allowFreeGeneration: true },
    );
    expect(gate).toMatchObject({ ok: true, usingFreeGeneration: true });
    expect(body).toMatchObject({
      canProceed: true,
      freeGenerationEligible: true,
      freeGenerationAvailable: true,
      accountFreeGenerationAvailable: true,
    });
  });

  it("lets the build through once the balance meets the start requirement", async () => {
    getCurrentUser.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      diamonds: 10,
      free_generation_available: false,
    });
    const body = await (await GET(request("action=generate&modelId=pro&executionMode=codegen"))).json();
    const gate = await prepareCredits(
      new Request("http://localhost/api/engine/chats"),
      "prompt.create",
      { modelId: "pro" },
      { allowFreeGeneration: true },
    );
    expect(gate.ok).toBe(true);
    expect(body).toMatchObject({ canProceed: true, reason: null, required: 10 });
  });
});

describe("GET /api/credits/check execution mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      diamonds: 0,
      free_generation_available: true,
    });
    isTestUser.mockReturnValue(false);
    resolvePricingSettings.mockResolvedValue({ creditActionPrices: {} });
  });

  it("reports the operator-set price instead of the constant", async () => {
    resolvePricingSettings.mockResolvedValue({ creditActionPrices: { promptCreate: { pro: 4 } } });

    const response = await GET(request("action=generate&modelId=pro&executionMode=repair"));

    expect(await response.json()).toMatchObject({ cost: 4 });
  });

  it("uses the account entitlement for normal own-engine code generation", async () => {
    const response = await GET(request("action=generate&modelId=pro&executionMode=codegen"));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      canProceed: true,
      executionMode: "codegen",
      freeGenerationEligible: true,
      freeGenerationAvailable: true,
      accountFreeGenerationAvailable: true,
      usingFreeGeneration: true,
    });
  });

  it.each(["plan", "repair"])(
    "does not advertise or use the entitlement for %s execution",
    async (executionMode) => {
      const response = await GET(
        request(`action=refine&modelId=pro&executionMode=${executionMode}`),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        canProceed: false,
        executionMode,
        freeGenerationEligible: false,
        freeGenerationAvailable: false,
        accountFreeGenerationAvailable: true,
        usingFreeGeneration: false,
      });
    },
  );

  it("fails closed when execution mode is missing or unknown", async () => {
    const missingResponse = await GET(request("action=refine&modelId=pro"));
    expect(await missingResponse.json()).toMatchObject({
      canProceed: false,
      executionMode: "other",
      freeGenerationEligible: false,
      usingFreeGeneration: false,
    });

    const unknownResponse = await GET(
      request("action=generate&modelId=pro&executionMode=unexpected"),
    );
    expect(await unknownResponse.json()).toMatchObject({
      canProceed: false,
      executionMode: "other",
      freeGenerationEligible: false,
      usingFreeGeneration: false,
    });
  });

  it("does not advertise the free generation to a signed-out repair request", async () => {
    getCurrentUser.mockResolvedValue(null);

    const response = await GET(request("action=refine&executionMode=repair"));
    const body = await response.json();

    expect(body).toMatchObject({
      canProceed: false,
      authenticated: false,
      executionMode: "repair",
      freeGenerationEligible: false,
      requiresAuth: true,
    });
    expect(body.reason).not.toContain("kostnadsfri");
  });
});
