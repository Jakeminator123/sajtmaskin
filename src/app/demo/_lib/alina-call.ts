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

const namedProposal = /^(?:(?:ja|okej|ok|snälla|please)[\s,]+)*(?:bygg|gör|genomför|implementera|build|do|implement)\s+(?:(?:gärna|nu|please)\s+)*(?:(?:ditt|det|the|your)\s+)?(?:förslag(?:et)?|proposal|den|det|it)(?:\s+(?:nu|tack|gärna|now|please))*[\s.!]*$/iu;
const deferredOrder = /(?:^|[\s,])(?:(?:om|innan|förrän|if|until|before)\s+(?:jag|vi|du|ni|i|we|you)\b|(?:när|when|once)\s+(?:jag|vi|du|ni|i|we|you)\s+(?:bekräftar|godkänner|säger|ger klartecken|är redo|ber om|confirm|approve|say|give|are ready)\b|(?:vänta|avvakta|senare|kanske|later|maybe)\b|(?:eller|or)\s+(?:ska(?:ll)?|borde|bör|skulle|should|could)\b)/iu;

export function demoProposalIntent(text: string) {
  // Citerad text kan vara den nya rubriken, inklusive frågetecken och ord som ”senare”.
  const instruction = text.replace(/"[^"]*"|[“”][^”]*”|[‘’][^’]*’|'[^']*'/gu, "rubrik");
  if (isReadOnlyComposerRequest(instruction) || deferredOrder.test(instruction) ||
      (/[?？]/u.test(instruction) && !isPoliteSiteChange(instruction))) {
    return "discuss";
  }
  if (isFirstBuildReference(text) || isImplicitProposalAcceptance(text) || namedProposal.test(text)) {
    return "accept";
  }
  return null;
}

export function demoCallOrder(state: StudioState, text: string, intent = demoProposalIntent(text)) {
  if (state.composerMode === "ask" || intent === "discuss") return null;
  if (intent === "accept") {
    const proposal = currentDemoProposal(state);
    if (!proposal) return { clarify: true } as const;
    return { instruction: proposal.instruction + "\n" + text } as const;
  }
  if (isActionableSiteProposal(text) || isPoliteSiteChange(text)) return { instruction: text } as const;
  return null;
}
