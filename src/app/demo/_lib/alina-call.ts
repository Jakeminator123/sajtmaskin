import {
  isActionableSiteProposal,
  isFirstBuildReference,
  isImplicitProposalAcceptance,
  isPoliteSiteChange,
  isReadOnlyComposerRequest,
} from "@/lib/builder/composer-route";
import { SECTION_LABELS, SITE_THEMES, visibleSections } from "./mock-data";
import type { Studio, StudioState } from "./use-studio";

export type DemoProposal = { instruction: string; versionId: string | null; pendingSince: number | null };

export function currentDemoProposal(state: StudioState) {
  const last = state.messages.at(-1);
  const proposal = last?.role === "assistant" ? last.demoProposal : undefined;
  return proposal && proposal.versionId === state.activeVersionId &&
    proposal.pendingSince === (state.pending?.startedAt ?? null) ? proposal : undefined;
}

export function describeDemo(studio: Studio) {
  const { state, activeVersion } = studio;
  return {
    project: state.projectName.slice(0, 240),
    version: activeVersion?.number ?? null,
    heading: activeVersion?.content.hero.title.slice(0, 500) ?? "",
    theme: activeVersion ? SITE_THEMES[activeVersion.theme].label : "",
    sections: activeVersion ? visibleSections(activeVersion.content).map((id) => SECTION_LABELS[id]) : [],
    step: state.pending?.steps[state.pending.stepIndex]?.label ?? null,
    queued: state.queue.length,
  };
}

const namedProposal = /^(?:(?:ja|okej|ok|snälla|please)[\s,]+)*(?:bygg|genomför|implementera|build|implement)\s+(?:(?:ditt|det|the|your)\s+)?(?:förslag(?:et)?|proposal)(?:\s+(?:nu|tack|now|please))?[\s.!]*$/iu;
const deferredOrder = /(?:^|[\s,])(?:(?:när|om|innan|förrän|when|if|once|until|before)\s+(?:jag|vi|du|ni|i|we|you)\b|(?:vänta|avvakta|senare|kanske|later|maybe)\b|(?:eller|or)\s+(?:ska(?:ll)?|borde|bör|skulle|should|could)\b)/iu;

export function demoCallOrder(state: StudioState, text: string) {
  const polite = isPoliteSiteChange(text);
  if (state.composerMode === "ask" || isReadOnlyComposerRequest(text) || deferredOrder.test(text) ||
      (/[?？]/u.test(text) && !polite)) return null;
  if (isFirstBuildReference(text) || isImplicitProposalAcceptance(text) || namedProposal.test(text)) {
    const proposal = currentDemoProposal(state);
    if (!proposal) return { clarify: true } as const;
    return { instruction: proposal.instruction + "\n" + text } as const;
  }
  if (isActionableSiteProposal(text) || polite) return { instruction: text } as const;
  return null;
}
