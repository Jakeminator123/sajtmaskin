import {
  isActionableSiteProposal,
  isFirstBuildReference,
  isImplicitProposalAcceptance,
  isPoliteSiteChange,
  isReadOnlyComposerRequest,
} from "@/lib/builder/composer-route";
import { SECTION_LABELS, SITE_THEMES, visibleSections } from "./mock-data";
import type { Studio, StudioState } from "./use-studio";
import { isExplicitOpenClawWebSearch, requestedSourcePageUrl } from "@/lib/openclaw/source-page";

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
    order: (state.versions[0]?.prompt ?? state.pending?.version.prompt ?? "").slice(0, 2400),
    version: activeVersion?.number ?? null,
    heading: activeVersion?.content.hero.title.slice(0, 500) ?? "",
    theme: activeVersion ? SITE_THEMES[activeVersion.theme].label : "",
    sections: activeVersion ? visibleSections(activeVersion.content).map((id) => SECTION_LABELS[id]) : [],
    ...(activeVersion && {
      content: {
        business: activeVersion.content.brand.slice(0, 240),
        city: activeVersion.content.city.slice(0, 240),
        lead: activeVersion.content.hero.lead.slice(0, 500),
        offers: activeVersion.content.offers.slice(0, 12).map(({ name, price }) => ({ name: name.slice(0, 160), price: price.slice(0, 80) })),
        hours: activeVersion.content.hours.slice(0, 7).map(({ day, time }) => ({ day: day.slice(0, 80), time: time.slice(0, 100) })),
        booking: activeVersion.content.booking,
        latestChange: activeVersion.summary.slice(0, 500),
        selectedSection: state.selectedSection ? SECTION_LABELS[state.selectedSection] : null,
      },
    }),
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
const deferredOrder = /(?:^|[\s,])(?:om|när|efter|före|innan|förrän|först|vänta|avvakta|senare|kanske|i\s*morgon|i\s*övermorgon|nästa (?:vecka|månad)|(?:på |till )?(?:mån|tis|ons|tors|fre|lör|sön)dag|if|when|once|after|before|until|later|maybe|tomorrow|next (?:week|month)|(?:eller|or)\s+(?:ska(?:ll)?|borde|bör|skulle|should|could))(?=[\s,.!?？]|$)/iu;

export function demoProposalIntent(text: string) {
  if (isExplicitOpenClawWebSearch(text) || requestedSourcePageUrl(text)) return "discuss";
  // Citerad text kan vara den nya rubriken, inklusive frågetecken och ord som ”senare”.
  const instruction = text.replace(/"[^"]*"|[“”][^”]*”|[‘’][^’]*’|'[^']*'/gu, "rubrik");
  // ”Gör om” är ett verb och ”en sektion om när vi öppnar” anger innehåll.
  // Övriga tids- och villkorsbisatser får diskuteras innan något byggs.
  const timing = instruction.replace(/\b(?:gör|bygg|skriv)\s+om\s+/iu, "ändra ")
    .replace(/\b(en sektion|en sida|ett stycke|en text)\s+om\s+(?:när|hur|vad|varför|vilka)\s+/giu, "$1 avseende ");
  if (isReadOnlyComposerRequest(instruction) || deferredOrder.test(timing)) {
    return "discuss";
  }
  const command = instruction.trim().replace(courtesy, "");
  if (/^kör (?:på|igång)(?: med (?:ditt |det )?förslag(?:et)?)?(?: nu)?[\s.!]*$/iu.test(command)) return "accept";
  const object = proposalObject.exec(command);
  if (object) {
    if (/[?？]/u.test(command) && command === instruction.trim()) return "discuss";
    const suffix = command.slice(object[0].length).trim().replace(/^[\s,.!]+|[\s,.!?？]+$/gu, "");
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
