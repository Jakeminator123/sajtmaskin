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

// Identifiera vad verbet avser före tolkningen av tillägget. Då kan en okänd
// tidsangivelse eller precisering aldrig bli ett fristående bygge av råfrasen.
const courtesy = /^(?:(?:ja|okej|ok|hej|snälla|please)[\s!,.]+)*(?:(?:(?:kan|vill) (?:du|ni)|skulle (?:du|ni) kunna|(?:can|could|would|will) you)\s+)?(?:(?:också|gärna|snälla|please|även|kunna)\s+)*/iu;
const proposalObject = /^(bygg(?:a)?|gör(?:a)?|skapa|genomför(?:a)?|implementera|build|create|do|implement)\s+(?:(?:gärna|nu|please)\s+)*(?:(?:ditt|det|the|your)\s+)?(förslag(?:et)?|förändringen|ändringen|proposal|den|det|it|that)(?=[\s,.!?？]|$)/iu;
const namedSitePart = /^(?:[\p{L}-]+\s+){0,3}[\p{L}-]*(?:menyn|formuläret|sektionen|knappen|rubriken|sidan|bilden|layouten|sidfoten|sidhuvudet|kalendern|kartan|tabellen|panelen|kortet|fältet)\b/iu;
const immediateSuffix = /^(?:(?:nu|tack|gärna|precis|now|please)[\s,.!]*)*(?:(?:med|utan|with|without)\s+\S[\s\S]*)?$/iu;
const laterTime = /(?:^|\s)(?:i\s*morgon|i\s*övermorgon|nästa (?:vecka|månad)|tomorrow|next (?:week|month))(?=[\s,.!?？]|$)/iu;
const deferredOrder = /(?:^|[\s,])(?:(?:om|innan|förrän|if|until|before)\s+(?:jag|vi|du|ni|i|we|you)\b|(?:när|when|once)\s+(?:jag|vi|du|ni|i|we|you)\s+(?:bekräftar|godkänner|säger|ger klartecken|är redo|ber om|confirm|approve|say|give|are ready)\b|(?:vänta|avvakta|senare|kanske|later|maybe)\b|(?:eller|or)\s+(?:ska(?:ll)?|borde|bör|skulle|should|could)\b)/iu;

export function demoProposalIntent(text: string) {
  // Citerad text kan vara den nya rubriken, inklusive frågetecken och ord som ”senare”.
  const instruction = text.replace(/"[^"]*"|[“”][^”]*”|[‘’][^’]*’|'[^']*'/gu, "rubrik");
  if (isReadOnlyComposerRequest(instruction) || deferredOrder.test(instruction) || laterTime.test(instruction)) {
    return "discuss";
  }
  const command = instruction.trim().replace(courtesy, "");
  const object = proposalObject.exec(command);
  if (object) {
    if (/[?？]/u.test(command) && command === instruction.trim()) return "discuss";
    const suffix = command.slice(object[0].length).trim().replace(/^[\s,.!]+|[\s,.!?？]+$/gu, "");
    const hasCondition = /(?:^|[\s,])(?:om|när|efter|före|innan|förrän|if|when|after|before|until)(?=\s|$)/iu.test(suffix);
    if (hasCondition) return "discuss";
    if (immediateSuffix.test(suffix)) return "accept";
    if (/^(?:den|det)$/iu.test(object[2]) && namedSitePart.test(suffix)) return null;
    if (/^gör/iu.test(object[1]) && /^\p{L}+(?:are|re)$/iu.test(suffix)) return null;
    return "discuss";
  }
  if (/[?？]/u.test(instruction) && !isPoliteSiteChange(instruction)) return "discuss";
  if (isFirstBuildReference(text) || isImplicitProposalAcceptance(text)) {
    return "accept";
  }
  // En indirekt hänvisning som inte gick att tolka kräver ett förtydligande.
  if (/(?:^|\s)(?:förslaget|the proposal)(?=[\s,.!?？]|$)/iu.test(instruction)) return "discuss";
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
