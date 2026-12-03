import {
  composerAllowsAgentBuild,
  isAgentProposalReference,
  isBareProposalConfirmation,
  isImplicitProposalAcceptance,
  isReadOnlyComposerRequest,
  resolveComposerDecision,
  type ComposerDecision,
  type ComposerMode,
} from "@/lib/builder/composer-route";
import { resolveAgentProposalReference } from "@/lib/builder/composer-route-reference";
import { parseAgentBuildOrder } from "@/lib/openclaw/agent-build-order";
import { prepareFirstBuildBrief } from "@/lib/openclaw/first-build-brief";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { validateOpenClawApplyQuickEditAction } from "@/lib/openclaw/quick-edit-action";
import { applyFollowUp, createInitialVersion, THEME_PROMPTS, type SiteVersion } from "@/app/demo/_lib/mock-data";
import { sketchOrder } from "@/app/demo/_lib/studio-order";

export type Outcome = "agent" | "quick" | "build" | "builderReply" | "clarify" | "blocked";
export const outcomes: Record<Outcome, string> = {
  agent: "Sajtagenten",
  quick: "Snabborder",
  build: "Full byggorder",
  builderReply: "Svar till byggmotorn",
  clarify: "Förtydligande",
  blocked: "Blockerad",
};

type TurnResult = {
  kind: Outcome;
  reply: string;
  routing: ReturnType<typeof resolveComposerDecision>;
  order?: { instruction: string; details: Record<string, unknown> };
  builderReply?: { text: string; baseVersion: string };
  next?: SiteVersion;
  advice?: OpenClawMessage;
};

const themeOrders: readonly string[] = Object.values(THEME_PROMPTS).map((text) => text.toLowerCase());

function isSupportedSketchOrder(instruction: string): boolean {
  const clauses = instruction.trim().toLowerCase().replace(/[.!]$/u, "").split(/\s+och\s+(?=lägg till )/u);
  return clauses.every((clause) =>
    themeOrders.includes(clause) ||
    /^gör (?:sajten|den) mörk(?:are)?$/u.test(clause) ||
    /^lägg till (?:bokning|en bokningssektion)$/u.test(clause),
  );
}

type TurnInput = {
  text: string;
  mode: ComposerMode;
  site: SiteVersion | null;
  history: readonly OpenClawMessage[];
  agentCanBuild: boolean;
  builderAwaitingReply: boolean;
};

function resolveWorkbenchComposer(input: TurnInput) {
  const { text, mode, site, history, agentCanBuild, builderAwaitingReply } = input;
  const target = site ? { chatId: "lokal-demo", versionId: site.id } : null;
  const explicitReference = isAgentProposalReference(text);
  const bareConfirmation = isBareProposalConfirmation(text);
  const proposal = explicitReference || bareConfirmation
    ? resolveAgentProposalReference({ text, messages: history, target })
    : null;
  const implicit = isImplicitProposalAcceptance(text) || bareConfirmation;
  const routing = resolveComposerDecision({
    text, mode, hasChat: Boolean(target), welcomeConversation: true,
    welcomeHasTurns: history.length > 0, hasAttachments: false,
    agentAvailable: true, agentConfigured: true, agentCanBuild,
    builderAwaitingReply: Boolean(site) && builderAwaitingReply,
    hasCompetingProposal: implicit && Boolean(proposal?.kind === "resolved" || proposal?.hasActionableAlternatives),
  });
  const canAnswerBuilder = Boolean(site && mode === "auto" && builderAwaitingReply && text.trim() &&
    !isReadOnlyComposerRequest(text) && routing.route !== "build");
  return { target, proposal, explicitReference, routing, canAnswerBuilder };
}

export function canAnswerWorkbenchQuestion(input: TurnInput): boolean {
  return resolveWorkbenchComposer(input).canAnswerBuilder;
}

export function simulateTurn(input: TurnInput, replyToBuilder = false): TurnResult {
  const { text, mode, site, history, agentCanBuild } = input;
  const { target, proposal, explicitReference, routing: decision, canAnswerBuilder } = resolveWorkbenchComposer(input);
  let routing: ComposerDecision = replyToBuilder && canAnswerBuilder ? { route: "build", answersBuilder: true } : decision;
  if (routing.route === "blocked") {
    return { kind: "blocked", routing, reply: "Komposern stoppade utskicket. Utkastet finns kvar." };
  }

  if (routing.clarifyBuilderOrProposal) {
    return { kind: "clarify", routing, reply: "Menar du frågan från byggmotorn eller Sajtagentens förslag? Välj Svara på byggfrågan eller skriv vilken punkt du vill genomföra." };
  }
  if (routing.answersBuilder && site) {
    return {
      kind: "builderReply", routing, builderReply: { text, baseVersion: site.id },
      reply: "Provet visar att byggmotorn är mottagare. Hur svaret tolkas och vad som händer sedan beror på vilken byggfråga som väntar.",
    };
  }
  if (routing.route === "agent" && proposal?.kind === "clarify" && (explicitReference || proposal.hasActionableAlternatives)) {
    return { kind: "clarify", routing, reply: proposal.message };
  }
  const proposalInstruction = routing.route === "agent" && proposal?.kind === "resolved" ? proposal.reference.instruction : undefined;
  const authorized = composerAllowsAgentBuild({ mode, text, proposalInstruction });
  if (site && proposalInstruction && authorized && mode === "auto" && !agentCanBuild) routing = { route: "build" };
  if (routing.route === "agent" && (!site || !agentCanBuild || !authorized)) {
    const proposals = /(?:^|[^\p{L}])(?:föreslå|förslag|alternativ|förbättra)(?!\p{L})/iu.test(text);
    const reply = proposals && site
      ? "1. Byt huvudrubriken till ”En plats för kvarteret”.\n2. Gör sajten mörk och lägg till bokning."
      : site
        ? `Skissen för ${site.content.brand} har rubriken ”${site.content.hero.title}”. Du kan be om förslag eller skriva en konkret ändring.`
        : "Vi kan prata om sajtens mål här. Skriv vem sajten är till för, vad besökaren ska kunna göra eller be om ett första bygge.";
    return {
      kind: "agent", routing, reply,
      advice: { id: `råd-${history.length + 1}`, role: "assistant", content: reply, timestamp: Date.now(), builderTarget: target },
    };
  }

  const instruction = site ? proposalInstruction ?? text : prepareFirstBuildBrief(text, history);
  if (instruction === null) {
    return { kind: "clarify", routing, reply: "Vilken sajt vill du bygga? Beskriv det du vill ha med i första versionen." };
  }
  if (!site && instruction.length > MAX_CHAT_MESSAGE_CHARS) {
    return { kind: "clarify", routing, reply: "Beställningen är för lång. Sammanfatta vad som ska byggas i en kortare beställning." };
  }
  // Only explicit edits supported by the sketched fields may change a sketch.
  const exact = site
    ? /^(?:byt|ändra|sätt)\s+(huvudrubriken|rubriken|knapptexten)\s+till\s+(?:[“”"]([^“”"\r\n]+)[“”"][.!]?|([^“”"\r\n]+))$/iu.exec(instruction)
    : null;
  const additionalCommand = exact?.[3] && /(?:[.;]\s+|\s+och\s+)(?:lägg|ta|byt|ändra|sätt|gör|skapa)\b/iu.test(exact[3]);
  let editedHero: SiteVersion | undefined;
  if (site && exact && !additionalCommand) {
    const field = exact[1].toLowerCase() === "knapptexten" ? "cta" : "title";
    const replacement = (exact[2] ?? exact[3]).trim();
    const before = site.content.hero[field];
    if (!before || !replacement || before === replacement) {
      return { kind: "clarify", routing, reply: "Ange en ny text för ett fält som redan finns i skissen." };
    }
    const checked = validateOpenClawApplyQuickEditAction({
      type: "apply_quick_edit",
      ops: [{ kind: "replace_text", path: "app/page.tsx", find: before, replace: replacement }],
    });
    if (checked.ok) {
      editedHero = {
        ...site, id: `v${site.number + 1}`, number: site.number + 1, parentId: site.id,
        prompt: instruction,
        summary: "Den exakta textändringen visas i skissen.",
        changed: ["hero"],
        createdAt: Date.now(),
        content: { ...site.content, hero: { ...site.content.hero, [field]: replacement } },
      };
      if (routing.route === "agent") {
        return {
          kind: "quick", routing, next: editedHero,
          reply: editedHero.summary,
          order: { instruction, details: { kundtext: text, basversion: site.id, simuleradÅtgärd: checked.action } },
        };
      }
    }
  }

  const firstSite = site ? undefined : createInitialVersion(instruction, "auto");
  const followUp = site && isSupportedSketchOrder(instruction) ? applyFollowUp(site, instruction, null) : undefined;
  const next = firstSite ?? editedHero ?? (followUp?.changed.length ? followUp : undefined);
  const forwardedOrder = routing.route === "agent" ? parseAgentBuildOrder({
    originalCustomerPrompt: text,
    agentCustomerTurnId: `lokal-tur-${history.length + 1}`,
    agentActionId: `lokal-order-${history.length + 1}`,
  }) : undefined;
  return {
    kind: "build", routing, next,
    reply: next ? next.summary : "Ordern visas nedan. Ingen skissändring simulerades.",
    order: {
      instruction,
      details: {
        kundtext: text,
        basversion: site?.id ?? null,
        instruktion: instruction,
        ...(forwardedOrder ? { sajtagentOrder: forwardedOrder } : {}),
        ...(firstSite && { demotsStartorder: sketchOrder(firstSite) }),
      },
    },
  };
}
