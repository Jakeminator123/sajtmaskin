export const QUICK_BUILDER_CAMPAIGN_PHASES = [
  "quick_followup_1",
  "quick_followup_2",
  "quick_followup_3",
] as const;

export type QuickBuilderCampaignPhase = (typeof QUICK_BUILDER_CAMPAIGN_PHASES)[number];
export type KostnadsfriCampaignPhase = "initial" | "followup" | QuickBuilderCampaignPhase;

export type QuickBuilderCampaignMarker = {
  version: 1;
  projectId: string;
  chatId: string;
  initialVersionId: string;
  /** The first activation's server-validated short link. It is not an SMTP receipt. */
  activationMailId?: string;
  priorTextEdits: number;
  expiresAt: number;
};

export function isQuickBuilderCampaignPhase(phase: unknown): phase is QuickBuilderCampaignPhase {
  return QUICK_BUILDER_CAMPAIGN_PHASES.some((slot) => slot === phase);
}

export function hasQuickBuilderCampaignMarker(extra: unknown): boolean {
  return Boolean(extra && typeof extra === "object" && Object.hasOwn(extra, "quickBuilder"));
}

export function readQuickBuilderCampaignMarker(extra: unknown): QuickBuilderCampaignMarker | null {
  if (!hasQuickBuilderCampaignMarker(extra)) return null;
  const marker = (extra as { quickBuilder?: Partial<QuickBuilderCampaignMarker> }).quickBuilder;
  if (!marker || marker.version !== 1 || typeof marker.projectId !== "string" || !marker.projectId ||
      typeof marker.chatId !== "string" || !marker.chatId ||
      typeof marker.initialVersionId !== "string" || !marker.initialVersionId ||
      typeof marker.priorTextEdits !== "number" || !Number.isSafeInteger(marker.priorTextEdits) ||
      marker.priorTextEdits < 0 || marker.priorTextEdits > QUICK_BUILDER_CAMPAIGN_PHASES.length ||
      typeof marker.expiresAt !== "number" || !Number.isSafeInteger(marker.expiresAt)) return null;
  const activationMailId = marker.activationMailId;
  if (activationMailId !== undefined && (typeof activationMailId !== "string" || !/^[a-f0-9]{32}$/.test(activationMailId))) {
    // Attribution is optional; an invalid id must not invalidate the existing project's allowance.
    const clean = { ...marker };
    delete clean.activationMailId;
    return clean as QuickBuilderCampaignMarker;
  }
  return marker as QuickBuilderCampaignMarker;
}

export function quickBuilderCampaignSlots(marker: QuickBuilderCampaignMarker, usedLegacyFollowup: boolean) {
  const slotCount = Math.max(0, QUICK_BUILDER_CAMPAIGN_PHASES.length - marker.priorTextEdits - Number(usedLegacyFollowup));
  return QUICK_BUILDER_CAMPAIGN_PHASES.slice(0, slotCount);
}
