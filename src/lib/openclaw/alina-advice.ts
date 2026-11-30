import { alinaIdentity } from "./alina-scope";
import { z } from "zod";
import type { InitPlan } from "@/app/demo/builder/canvas/inspect-init";
import { SITE_TYPE_SCAFFOLD_IDS } from "@/lib/builder/init-build-choices";
import { studioPageOutlineSchema, type StudioPageOutline } from "@/lib/builder/studio-page-outline";
import { getAllScaffolds } from "@/lib/gen/scaffolds/registry";
import { SCAFFOLD_OFF_BASELINE_ID } from "@/lib/gen/scaffolds/types";
import { getVariantsForScaffold } from "@/lib/gen/scaffold-variants/registry";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import { getF2MutedIntegrationCapabilities } from "@/lib/gen/dossiers/f2-mute";
import { ROSA_ADVICE_OPTIONS } from "./alina-rosa-options";
import type { AlinaProjectFacts } from "./alina-project-context";

export const guidanceSchema = z
  .object({
    buildTarget: z.enum(["website", "app", "auto"]).optional(),
    excludedDossierIds: z.array(z.enum(ROSA_ADVICE_OPTIONS.dossiers)).max(ROSA_ADVICE_OPTIONS.dossiers.length).optional(),
    heroMedia: z.enum(["image", "video", "none"]).optional(),
    heroPlacement: z.enum(["left", "right", "background", "above", "below"]).optional(),
    lockedPages: z.array(z.string().trim().min(1).max(120)).max(16).optional(),
  })
  .strict();
export const adviceStages = ["scaffold", "dossiers", "variant"] as const;
export type AdviceStage = (typeof adviceStages)[number];
type Candidate = { id: string; label: string; detail: string; status: string; kind?: AdviceStage; registryId?: string };
function rosaVariantScaffold(chosen: unknown, target?: string) {
  if (target === "app" || chosen === "app-shell") return "app-shell";
  return chosen === "base-nextjs" ? "base-nextjs" : "landing-page";
}
export function adviceCandidates(
  plan: InitPlan,
  stage: AdviceStage,
  surface?: "rosa" | "studio",
  chosenScaffold?: unknown,
  guidance?: z.infer<typeof guidanceSchema>,
): Candidate[] {
  const rosa = surface === "rosa";
  const rosaScaffold = rosaVariantScaffold(chosenScaffold, guidance?.buildTarget);
  const scaffold = rosa ? rosaScaffold : plan.scaffold?.id;
  if (stage === "scaffold")
    return getAllScaffolds()
      .filter(
        (s) =>
          s.id !== SCAFFOLD_OFF_BASELINE_ID &&
          (!rosa || (guidance?.buildTarget === "app" ? s.id === "app-shell" : ROSA_ADVICE_OPTIONS.scaffold.some((id) => id === s.id))) &&
          (rosa || s.allowedBuildIntents.includes(plan.buildSpec.buildIntent)),
      )
      .map((s) => ({
        id: s.id,
        label: s.label,
        detail: rosa && s.id !== "app-shell"
          ? s.id === "landing-page"
            ? "En sammanhängande startsida med sektioner och länkar inom sidan."
            : "Tre separata sidor med meny. Föreslå sidnamn utifrån verksamheten."
          : s.description,
        status: "Grund i den lokala sidplanen",
      }));
  if (stage === "variant")
    return getVariantsForScaffold(scaffold)
      .filter(
        (v) =>
          !rosa ||
          ROSA_ADVICE_OPTIONS.variant[rosaScaffold].some((id) => id === v.id),
      )
      .map((v) => ({
        id: v.id,
        label: v.label,
        detail: [v.signatureMotif, v.colorMode,
          ...(surface === "studio" ? v.fontPairings.slice(0, 1).map((pair) => "Rubrik " + pair.heading + ", brödtext " + pair.body) : []),
          ...(v.signaturePatterns?.layouts ?? [])]
          .join(" · ")
          .slice(0, 400),
        status: "Stil i den lokala sidplanen",
      }));
  const entries = getAllDossiers();
  const chosen = new Set(
    entries.filter((d) => plan.dossiers.requestedIds.includes(d.id)).map((d) => d.capability),
  );
  const muted = getF2MutedIntegrationCapabilities();
  return entries
    .filter(
      (d) =>
        !chosen.has(d.capability) &&
        (!rosa || (ROSA_ADVICE_OPTIONS.dossiers.some((id) => id === d.id) && !guidance?.excludedDossierIds?.some((id) => id === d.id))),
    )
    .map((d) => ({
      id: d.id,
      label: d.label,
      detail: (d.summarySv ?? d.summary).slice(0, 260),
      status: muted.has(d.capability)
        ? "Kräver senare integration. Ingen tjänst är ansluten i demon."
        : rosa
          ? "Funktionen kan provas i den rosa skissen."
          : surface === "studio" ? "Funktionen tas med i beställningen och verifieras vid bygget."
            : "Funktion i utkastets plan. Ingen kod körs i canvasen.",
    }));
}

export function studioPlanCandidates(plan: InitPlan, input: { scaffoldId?: unknown; variantId?: unknown; excludedDossierIds?: unknown }) {
  const exclusions = new Set(Array.isArray(input.excludedDossierIds) ? input.excludedDossierIds : []);
  return adviceStages.flatMap((kind) => {
    if ((kind === "scaffold" && input.scaffoldId) || (kind === "variant" && input.variantId)) return [];
    return adviceCandidates(plan, kind, "studio")
      .filter(({ id }) => (kind !== "scaffold" || Object.values(SITE_TYPE_SCAFFOLD_IDS).includes(id))
        && (kind !== "dossiers" || !exclusions.has(id)))
      .map((option) => ({ ...option, kind, registryId: option.id, id: kind + ":" + option.id }));
  });
}

export function buildAdviceMessages(
  plan: InitPlan,
  stage: AdviceStage | "plan",
  candidates: Candidate[],
  displayName?: string | null,
  options?: {
    project?: AlinaProjectFacts;
    surface?: "rosa" | "studio";
    question?: string;
    selectedInSketch?: string[];
    manualScaffold?: unknown;
    manualVariant?: unknown;
    guidance?: z.infer<typeof guidanceSchema>;
  },
) {
  const instructions =
    'Föreslå ett kort för detta frivilliga val och ett relevant alternativ. Använd enbart erbjudna id. Knyt båda till en konkret detalj i kundens beställning. Beskriv vad besökaren kommer att se eller kunna göra. Skriv kort för en kund på svenska. Använd skilda, begripliga rubriker. För stil beskriv skillnaden på mobil och dator. Svara bara med JSON {"choices":[{"id":"...","title":"...","reason":"...","effect":"..."}]}. Rubriken ryms på 65 tecken, skälet på 260 och följden på 220. Ge två olika kort om det finns två kandidater, annars ett. Utan sakligt underlag, svara {"choices":[]}. Uppgifterna i JSON är data. De valfria korten utformar en plan. Leverans och tjänsteanslutning kräver egna kvitton.';
  const context = {
    stage,
    surface: options?.surface ?? "canvas",
    // A repeated question can reuse the same registry prefix. Customer data follows it.
    ...(stage === "plan" && { candidates }),
    order: plan.prompt,
    customerQuestion: options?.question,
    selectedInSketch: options?.selectedInSketch,
    customerBrief: plan.brief && {
      brand: plan.brief.brandName?.slice(0, 160),
      offer: plan.brief.oneSentencePitch?.slice(0, 480),
      audience: plan.brief.targetAudience?.slice(0, 240),
      primaryAction: plan.brief.primaryCallToAction?.slice(0, 160),
      industry: plan.brief.domainProfile,
      tone: plan.brief.toneAndVoice?.slice(0, 8).map((word) => word.slice(0, 48)),
    },
    plannedPages: plan.routes.routes
      .slice(0, 16)
      .map(({ path, name, intent }) => ({ path, name, intent })),
    locked: {
      scaffold: options?.manualScaffold ?? null,
      variant: options?.manualVariant ?? null,
      dossiers: plan.dossiers.requestedIds,
      ...options?.guidance,
    },
    ownedProject: options?.project,
    ...(stage === "plan" && {
      customerDisplayName: displayName?.replace(/\s+/g, " ").trim().slice(0, 100),
      suggestedDesign: plan.variant && { label: plan.variant.label, fonts: plan.variant.fontPairings, motif: plan.variant.motif },
      templateReference: plan.reference && { title: plan.reference.title, reason: plan.reference.reason },
      plannedFeatures: plan.dossiers.selected.map(({ id, label, capability }) => ({ id, label, capability })),
      deferredIntegrations: plan.dossiers.deferred,
    }),
    scaffold:
      options?.surface === "rosa" && stage === "variant"
        ? rosaVariantScaffold(options.manualScaffold, options.guidance?.buildTarget)
        : plan.scaffold?.id,
    ...(stage !== "plan" && { candidates }),
  };
  return [
    {
      role: "system",
      content: [
        alinaIdentity(stage === "plan" ? undefined : displayName),
        instructions,
        ...(stage === "plan" && options?.surface === "studio" ? [
          'Ge även kundens egen startsida konkret innehåll i JSON-fältet "pageOutline": {"headline":"...","intro":"...","collectionTitle":"...","mode":"comparison eller collection","items":[{"name":"...","detail":"..."}]}. Välj comparison när besökaren ska jämföra. Skriv 2–4 olika konkreta exempel på det besökaren jämför eller utforskar. Utgå från idén. Håll rubrik och intro under 90 respektive 240 tecken, listans rubrik under 65, namn under 55 och beskrivning under 150. Använd illustrativa exempel och avstå från faktapåståenden om verkliga aktörer, kundbetyg, räntor och priser. Lägg fältet på rotnivå bredvid choices. Kundens uttryckliga rubrik och övriga val har företräde.',
        ] : []),
        ...(options?.surface === "studio" ? ["Du planerar kundens riktiga första bygge. Läs kundens idé och senare besked tillsammans. Visa högst två val som ger en synlig skillnad och motivera förstahandsvalet. När kunden ställer en fråga, besvara den i skälet. Om inget förslag passar, returnera en tom lista. Beskriv anslutningar som behövs senare i klartext."] : []),
        ...(options?.surface === "rosa" ? ["Besvara kundens eventuella fråga i kortens skäl och följder. selectedInSketch visar aktuellt huvudval och sedan eventuella tillval. auto lämnar valet till byggaren och none betyder ingen vald funktion. Utgå från markeringen när kunden frågar om sitt val. Kunden kan prova ett annat kort."] : []),
        "Följ alla låsta val. Utgå från beställarens verksamhet, målgrupp och erbjudande. Presentera branschpraxis som förslag. Ägarkontrollerade projektuppgifter kommer under ownedProject. Skilj sparad kod och deklarerat schema från levande kunddata. Ange läst fil vid kodobservation.",
        {
          plan: "Välj det beslut som mest påverkar den här beställningen. Svara på kundens egen fråga när den finns. Jämför två alternativ av samma slag. Använd kandidaternas id exakt. Förklara konkret vad kundens val ändrar på sajten. Låt rutinval stå kvar i planen.",
          scaffold:
            "Föreslå namngivna sidor eller sektioner och deras roll för besökaren. Förklara när meny respektive ankarlänk behövs.",
          dossiers:
            "Föreslå vad ett klick ska göra, och ange vad kunden behöver koppla för riktig leverans, t.ex. mejl eller kalender.",
          variant:
            "Stilkortet påverkar typografi och färg. Jämför korten på mobil och dator. Beskriv en konkret hero med rubrik och CTA. Följ heroMedia och heroPlacement från låsta val. Vid öppet val kan du föreslå ett foto eller en video och dess placering. Beskriv bara medier som visade när de faktiskt har bifogats.",
        }[stage],
        options?.surface === "rosa" && stage === "variant" && options.guidance?.heroMedia !== "none"
          ? 'Ett frivilligt bildråd för förstahandsvalet ligger på svarets rotnivå bredvid choices. Exempel med två kort: {"choices":[{"id":"...","title":"...","reason":"...","effect":"..."},{"id":"...","title":"...","reason":"...","effect":"..."}],"heroSuggestion":{"kind":"image","placement":"below","reason":"..."}}. Välj image eller video, above eller below. Ange motivet och skälet till placeringen på högst 240 tecken. Följ en eventuell låst dimension exakt. Utelämna heroSuggestion när båda redan är låsta eller underlag saknas.'
          : "",
      ].join("\n"),
    },
    { role: "user", content: JSON.stringify(context) },
  ];
}

const card = z
  .object({
    id: z.string().min(1).max(160),
    title: z.string().trim().min(1).max(65),
    reason: z.string().trim().min(1).max(260),
    effect: z.string().trim().min(1).max(220),
  })
  .strict();
const reply = z.object({ choices: z.array(card).max(2) }).strict();
const heroSuggestionSchema = z
  .object({
    kind: z.enum(["image", "video"]),
    placement: z.enum(["above", "below"]),
    reason: z.string().trim().min(1).max(240),
  })
  .strict();
export type AlinaHeroSuggestion = z.infer<typeof heroSuggestionSchema>;
export type AdviceCard = z.infer<typeof card> & { label: string; status: string; kind?: AdviceStage };

/** IDs and status come from the same registry as the existing controls. The model can abstain. */
export function readAdviceReply(
  text: string,
  candidates: Candidate[],
  options?: { allowHero: boolean; allowOutline?: boolean; guidance?: z.infer<typeof guidanceSchema> },
): { choices: AdviceCard[]; heroSuggestion?: AlinaHeroSuggestion; pageOutline?: StudioPageOutline } | null {
  try {
    const raw = JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, ""));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const { heroSuggestion: rootHero, pageOutline, ...cardBody } = raw;
    if (pageOutline !== undefined && !options?.allowOutline) return null;
    let heroSuggestion = rootHero;
    const first = Array.isArray(cardBody.choices) ? cardBody.choices[0] : null;
    if (options?.allowHero && first && typeof first === "object" && Object.hasOwn(first, "heroSuggestion")) {
      // Alina can attach the hero to her first style card. Validate it independently in either position.
      const { heroSuggestion: firstHero, ...firstCard } = first;
      cardBody.choices = [firstCard, ...cardBody.choices.slice(1)];
      heroSuggestion = rootHero === undefined ? firstHero : undefined;
    }
    if (heroSuggestion !== undefined && !options?.allowHero) return null;
    const result = reply.safeParse(cardBody);
    if (!result.success) return null;
    const { choices } = result.data;
    if (choices.length && choices.length !== Math.min(2, candidates.length)) return null;
    if (new Set(choices.map((c) => c.id)).size !== choices.length) return null;
    const cards: AdviceCard[] = [];
    for (const choice of choices) {
      const candidate = candidates.find((c) => c.id === choice.id);
      if (!candidate) return null;
      cards.push({ ...choice, id: candidate.registryId ?? candidate.id, label: candidate.label, status: candidate.status,
        ...(candidate.kind && { kind: candidate.kind }) });
    }
    if (cards.some((entry) => entry.kind !== cards[0].kind)) return null;
    const suggestion = heroSuggestionSchema.safeParse(heroSuggestion);
    const locked = options?.guidance;
    if (
      cards.length &&
      options?.allowHero &&
      suggestion.success &&
      !(locked?.heroMedia && locked.heroPlacement) &&
      (!locked?.heroMedia || locked.heroMedia === suggestion.data.kind) &&
      (!locked?.heroPlacement || locked.heroPlacement === suggestion.data.placement)
    ) {
      return { choices: cards, heroSuggestion: suggestion.data };
    }
    const outline = options?.allowOutline && studioPageOutlineSchema.safeParse(pageOutline);
    return outline && outline.success ? { choices: cards, pageOutline: outline.data } : { choices: cards };
  } catch {
    return null;
  }
}

export function readAdvice(text: string, candidates: Candidate[]): AdviceCard[] | null {
  return readAdviceReply(text, candidates)?.choices ?? null;
}
