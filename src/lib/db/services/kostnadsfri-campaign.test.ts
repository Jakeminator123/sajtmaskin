import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: false }));

const {
  activeQuickBuilderCampaignMarker,
  decideKostnadsfriCampaignBenefit,
  getQuickBuilderAvailableSlots,
  resolveKostnadsfriCampaignPhase,
} = await import("./kostnadsfri-campaign");

describe("resolveKostnadsfriCampaignPhase", () => {
  it("reuses the initial slot for a versionless retry on the bound chat", () => {
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
      }),
    ).toBe("initial");
  });

  it("moves the same chat to follow-up after the initial version was claimed", () => {
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: "version_1",
      }),
    ).toBe("followup");
  });

  it("does not move an unused or claimed invitation to another chat", () => {
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_2",
        initialChatId: "chat_1",
        initialVersionId: null,
      }),
    ).toBeNull();
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_2",
        initialChatId: "chat_1",
        initialVersionId: "version_1",
      }),
    ).toBeNull();
  });
});

describe("decideKostnadsfriCampaignBenefit", () => {
  const reservedInit = {
    phase: "initial" as const,
    versionId: "version_1",
    chatId: "chat_1",
  };

  it("grants follow-up when init completed via marker but entitlement version is still null", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        followupVersionId: null,
        reservedSlots: [reservedInit],
      }),
    ).toMatchObject({
      needsRestore: true,
      restored: {
        initialChatId: "chat_1",
        initialVersionId: "version_1",
        followupVersionId: null,
      },
      phase: "followup",
      benefit: { entitlementId: "campaign_1", phase: "followup" },
    });
  });

  it("still blocks a second init when the completion marker already reserved that slot", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "initial",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        followupVersionId: null,
        reservedSlots: [reservedInit],
      }),
    ).toMatchObject({
      needsRestore: true,
      restored: { initialVersionId: "version_1" },
      phase: null,
      benefit: null,
    });
  });

  it("keeps a versionless retry on the bound chat as init when no marker exists", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        followupVersionId: null,
        reservedSlots: [],
      }),
    ).toMatchObject({
      needsRestore: false,
      phase: "initial",
      benefit: { entitlementId: "campaign_1", phase: "initial" },
    });
  });

  it("does not grant a second follow-up after that slot is reserved", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: "version_1",
        followupVersionId: null,
        reservedSlots: [
          reservedInit,
          { phase: "followup", versionId: "version_2", chatId: "chat_1" },
        ],
      }),
    ).toMatchObject({
      phase: "followup",
      benefit: null,
    });
  });
});

describe("quick builder campaign", () => {
  const marker = { version: 1 as const, projectId: "project", chatId: "chat", initialVersionId: "seed", priorTextEdits: 0,
    expiresAt: Date.now() + 60_000 };
  const realPage = { id: 7, slug: "example-ab", status: "active", extra_data: { quickBuilder: marker } } as Parameters<typeof activeQuickBuilderCampaignMarker>[0];
  const entitlement = { kostnadsfri_page_id: 7, invitation_slug: realPage.slug, project_id: "project",
    initial_chat_id: "chat", initial_version_id: "seed" } as Parameters<typeof activeQuickBuilderCampaignMarker>[1];

  it("validates the live invitation and all stored bindings before offering credits", () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      expect(activeQuickBuilderCampaignMarker(realPage, entitlement)).toEqual(marker);
      for (const invalid of [
        { ...realPage, status: "expired" },
        { ...realPage, expires_at: new Date(0) },
        { ...realPage, extra_data: { quickBuilder: marker, unsubscribedAt: new Date().toISOString() } },
        { ...realPage, extra_data: { quickBuilder: { ...marker, expiresAt: 0 } } },
        { ...realPage, extra_data: { quickBuilder: { ...marker, priorTextEdits: -1 } } },
      ]) expect(activeQuickBuilderCampaignMarker(invalid, entitlement)).toBeNull();
      expect(activeQuickBuilderCampaignMarker(realPage, { ...entitlement, initial_chat_id: "other" })).toBeNull();
      expect(activeQuickBuilderCampaignMarker(realPage, { ...entitlement, initial_version_id: "other" })).toBeNull();
      expect(activeQuickBuilderCampaignMarker(realPage, { ...entitlement, project_id: "other" })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("offers one slot per completed full version in the seeded chat, including pending settlement", () => {
    const input = { marker, requestedPhase: "continuation" as const, chatId: marker.chatId, reservedSlots: [] };
    expect(getQuickBuilderAvailableSlots(input)).toEqual(["quick_followup_1", "quick_followup_2", "quick_followup_3"]);
    expect(getQuickBuilderAvailableSlots({ ...input, chatId: "another-chat" })).toEqual([]);
    expect(getQuickBuilderAvailableSlots({ ...input, requestedPhase: "initial" })).toEqual([]);

    const completed = getQuickBuilderAvailableSlots(input).map((phase, index) => ({
      phase, chatId: marker.chatId, versionId: `completed-${index + 1}`,
    }));
    expect(getQuickBuilderAvailableSlots({ ...input, reservedSlots: completed.slice(0, 1) })).toEqual(["quick_followup_2", "quick_followup_3"]);
    expect(getQuickBuilderAvailableSlots({ ...input, reservedSlots: completed })).toEqual([]);
  });

  it("subtracts previously consumed text and legacy follow-up from the same invitation allowance", () => {
    const input = { marker: { ...marker, priorTextEdits: 1 }, requestedPhase: "continuation" as const, chatId: marker.chatId, reservedSlots: [] };
    expect(getQuickBuilderAvailableSlots(input)).toEqual(["quick_followup_1", "quick_followup_2"]);
    expect(getQuickBuilderAvailableSlots({ ...input, followupVersionId: "legacy" })).toEqual(["quick_followup_1"]);
    expect(getQuickBuilderAvailableSlots({ ...input, reservedSlots: [{ phase: "followup", versionId: "legacy", chatId: marker.chatId }] }))
      .toEqual(["quick_followup_1"]);
    expect(getQuickBuilderAvailableSlots({ ...input, marker: { ...marker, priorTextEdits: 3 } })).toEqual([]);
  });
});
