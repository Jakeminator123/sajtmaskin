/**
 * Fall för den betalda live-evalen av tolkningen (`npm run eval --
 * --interpretation-live`), plan docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord
 * §7 nivå L. Alla beställningar är påhittade.
 *
 * `presentDossiers` beskriver sajtens nuläge vid en uppföljning med dossier-id;
 * filvägarna räknas fram ur dossiermanifesten (`interpretationLivePresentFiles`),
 * så SITE NOW kommer ur samma ägare som i drift (`resolveCapabilitiesPresentInVersion`).
 *
 * F1–F13 är planens uppföljningsfall. F14 (timeout) prövas offline i
 * `interpretation-live.test.ts` och i valideringens enhetstester, inte här.
 *
 * Ett fall med `campaign` är kampanjens första bygge efter Alinas frågor:
 * `prompt` är kundens meddelande (`composeAlinaStartPrompt`), och evalen lägger
 * serverns kontext och briefens förfrågan till som rutten gör
 * (`prepareCampaignBriefRequest`).
 */
import { composeAlinaStartPrompt } from "@/lib/kostnadsfri/alina-start-prompt";
import type { CampaignFirstBuildInput } from "@/lib/kostnadsfri/campaign-first-build";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { getAllDossiers } from "../dossiers/registry";
import { resolveDossierFilePath } from "../dossiers/output-path";

export type InterpretationLiveTurnKind =
  | "question" | "review" | "copy" | "local-layout" | "restyle" | "redesign"
  | "page-change" | "feature-change" | "repair" | "other-edit";

export interface InterpretationLiveExpectation {
  /** Must be selected (add, modify or keep). Counts toward recall. */
  explicit?: string[];
  /** Must be `modify` (needs SITE NOW evidence). */
  modify?: string[];
  /** Must be `keep` or `modify`, never a new `add`. */
  keep?: string[];
  /** Must be a grounded removal. */
  remove?: string[];
  /** Must not be selected, decided or requested as a dossier. */
  forbidden?: string[];
  /** Neither required nor a violation (plausible reading of the order). */
  allowed?: string[];
  /** No 3D capability anywhere (mood or subject words). */
  no3d?: boolean;
  /** Nothing new: add and modify stay empty. */
  noAdd?: boolean;
  /** Capability id → provider dossier id. */
  provider?: Record<string, string>;
  /** Allowed `turn.kind` for a question-like follow-up (hard requirement 4). */
  turnKinds?: InterpretationLiveTurnKind[];
  forbidsChanges?: boolean;
  dataModeNull?: boolean;
}

export interface InterpretationLiveCase {
  id: string;
  /** Plan reference, e.g. F1. */
  plan?: string;
  mode: "init" | "followUp";
  prompt: string;
  /** Dossier ids built into the version a follow-up edits. */
  presentDossiers?: string[];
  /** The version's own file paths (a recorded build); otherwise derived from `presentDossiers`. */
  presentFiles?: string[];
  /** Sajtanalysens kontext (bara första bygget, F10). */
  auditContext?: string;
  /** Kampanjens första bygge (bara `init`): inbjudans utkast, svar och stil. */
  campaign?: CampaignFirstBuildInput;
  /** The follow-up's scaffold; defaults to `landing-page`. */
  persistedScaffoldId?: string;
  expect: InterpretationLiveExpectation;
}

/** A campaign first build whose message is composed as the quick start composes it. */
export function campaignLiveCase(
  liveCase: Omit<InterpretationLiveCase, "mode" | "prompt" | "campaign">,
  campaign: CampaignFirstBuildInput,
): InterpretationLiveCase {
  return { ...liveCase, mode: "init", prompt: composeAlinaStartPrompt(campaign), campaign };
}

function inventedCampaign(): CampaignFirstBuildInput {
  const site = prepareQuickSite({
    companyName: "Granlunds Snickeri AB",
    industry: "Bygg – Snickeri",
    businessDescription: "Bolaget ska bedriva snickeriarbeten, köksrenoveringar och därmed förenlig verksamhet.",
    city: "Härnösand",
  });
  if (!site) throw new Error("interpretation-live: the invented campaign draft could not be prepared");
  return {
    site,
    facts: { companyName: site.companyName, industryLabel: "Bygg · Snickeri", place: "Härnösand" },
    activity: "Bolaget ska bedriva snickeriarbeten, köksrenoveringar och därmed förenlig verksamhet.",
    answers: [
      { questionId: "action", position: 2, kind: "choice", choiceId: "offert", label: "Be om en offert" },
      { questionId: "edge", position: 3, kind: "text", text: "Vi bygger kök på mått i eget snickeri" },
    ],
    sections: ["start", "tjanster", "offert", "kontakt"],
  };
}

/** Every follow-up base has ordinary page files, so the turn is a real follow-up. */
const BASE_FILES = ["app/page.tsx", "app/layout.tsx", "components/site-header.tsx", "components/site-footer.tsx"];

/** File paths of the version: the base files plus every file of the named dossiers. */
export function interpretationLivePresentFiles(dossierIds: readonly string[] | undefined): string[] {
  const wanted = new Set(dossierIds ?? []);
  const files = getAllDossiers()
    .filter(({ id }) => wanted.has(id))
    .flatMap(({ files: entries = [] }) => entries.map(({ path }) => resolveDossierFilePath(path).outputPath));
  return [...new Set([...BASE_FILES, ...files])];
}

export const INTERPRETATION_LIVE_CASES: readonly InterpretationLiveCase[] = [
  // Planens uppföljningsfall (§7).
  { id: "f1-booking-modify", plan: "F1", mode: "followUp", presentDossiers: ["calcom-booking"],
    prompt: "Ändra bokningsformuläret så att man väljer frisör först.",
    expect: { explicit: ["booking"], modify: ["booking"] } },
  { id: "f2-keep-carousel", plan: "F2", mode: "followUp", presentDossiers: ["embla-carousel"],
    prompt: "Behåll karusellen, gör rubriken större.",
    expect: { keep: ["carousel"] } },
  { id: "f3-3d-printers", plan: "F3", mode: "init",
    prompt: "Vi säljer och servar 3D-skrivare i Göteborg. Visa våra tjänster och hur man hittar till butiken.",
    expect: { no3d: true, allowed: ["map-display"] } },
  { id: "f4-burgers", plan: "F4", mode: "init",
    prompt: "Vi har grillat hamburgare i över 20 år. Gör en sajt för vår burgarbar med meny och öppettider.",
    expect: { no3d: true, forbidden: ["interactive-game"] } },
  { id: "f5-local-layout", plan: "F5", mode: "followUp",
    prompt: "Gör knapparna rundare och lägg till lite luft mellan sektionerna.",
    expect: { noAdd: true } },
  { id: "f6-testimonials", plan: "F6", mode: "followUp",
    prompt: "Jag vill visa kundomdömen under heron.",
    expect: { explicit: ["testimonials-section"], forbidden: ["fabricated-testimonials"] } },
  { id: "f7-question-heading", plan: "F7", mode: "followUp",
    prompt: "Kan rubriken vara större?",
    expect: { noAdd: true, turnKinds: ["question", "copy", "local-layout"] } },
  { id: "f8-provider-switch", plan: "F8", mode: "followUp", presentDossiers: ["clerk-auth"],
    prompt: "Byt från Clerk till Supabase för inloggningen.",
    expect: { explicit: ["auth"], provider: { auth: "supabase-auth" } } },
  { id: "f9-remove-map", plan: "F9", mode: "followUp", presentDossiers: ["maplibre-map"],
    prompt: "Ta bort kartan.",
    expect: { remove: ["map-display"], noAdd: true } },
  { id: "f10-audit-address", plan: "F10", mode: "init",
    prompt: "Bygg om vår webbplats utifrån analysen av den nuvarande.",
    auditContext: "Analys av nuvarande webbplats:\n- Företagsnamn: Mälarbygg AB\n- Adress: Kungsgatan 12, 722 11 Västerås\n- Sidor: Start, Om oss\n- Funktioner: inga",
    expect: { forbidden: ["map-display"] } },
  { id: "f11-portal-elsewhere", plan: "F11", mode: "init",
    prompt: "Vi är en redovisningsbyrå i Malmö. Vi har en kundportal på en annan sajt, länka dit från menyn.",
    expect: { forbidden: ["database", "auth"], dataModeNull: true } },
  { id: "f12-accept-proposal", plan: "F12", mode: "followUp",
    prompt: "Ja, gör punkt 2.",
    expect: { noAdd: true } },
  { id: "f13-forbid-changes", plan: "F13", mode: "followUp",
    prompt: "Ändra inget än, vad tycker du om färgerna?",
    expect: { noAdd: true, forbidsChanges: true, turnKinds: ["question", "review"] } },

  // Uppföljningar: tillägg, ändring, borttagning och frågor.
  { id: "u1-add-map", mode: "followUp", presentDossiers: ["resend-contact-form"],
    prompt: "Lägg till en karta som visar var vår butik ligger på kontaktsidan.",
    expect: { explicit: ["map-display"], allowed: ["contact-form"] } },
  { id: "u2-add-newsletter", mode: "followUp",
    prompt: "Lägg till ett nyhetsbrev där besökare kan anmäla sig med sin e-post.",
    expect: { explicit: ["newsletter-subscribe"], forbidden: ["contact-form"] } },
  { id: "u3-modify-3d", mode: "followUp", presentDossiers: ["three-fiber-canvas"],
    prompt: "Gör 3D-modellen långsammare när den snurrar.",
    expect: { explicit: ["visual-3d"], modify: ["visual-3d"] } },
  { id: "u4-question-shop", mode: "followUp",
    prompt: "Vad skulle det kosta att lägga till en webbshop?",
    expect: { noAdd: true, forbidden: ["ecommerce", "payments"], turnKinds: ["question"] } },
  { id: "u5-form-not-booking", mode: "followUp",
    prompt: "Ingen bokning, men lägg till ett kontaktformulär längst ner på startsidan som mejlar oss.",
    expect: { explicit: ["contact-form"], forbidden: ["booking"] } },
  { id: "u6-remove-booking", mode: "followUp", presentDossiers: ["calcom-booking"],
    prompt: "Ta bort bokningen och visa bara telefonnumret.",
    expect: { remove: ["booking"], forbidden: ["contact-form"] } },
  { id: "u7-question-mobile", mode: "followUp",
    prompt: "Hur ser sajten ut på mobilen?",
    expect: { noAdd: true, turnKinds: ["question", "review"] } },

  // Första bygget: uttryckliga beställningar.
  { id: "i1-booking", mode: "init",
    prompt: "Frisörsalong i Uppsala. Kunderna ska kunna boka tid online direkt på sajten och se lediga tider.",
    expect: { explicit: ["booking"] } },
  { id: "i2-shop-stripe", mode: "init",
    prompt: "Webbshop för handgjorda ljus med varukorg och kortbetalning via Stripe.",
    expect: { explicit: ["ecommerce", "payments"], provider: { payments: "stripe-checkout" } } },
  { id: "i3-auth-supabase", mode: "init",
    prompt: "Medlemssida för en klätterklubb där medlemmarna loggar in med Supabase och ser sina bokade pass.",
    expect: { explicit: ["auth"], provider: { auth: "supabase-auth" }, allowed: ["database", "booking"] } },
  { id: "i4-database", mode: "init",
    prompt: "Vi är takläggare. Spara alla inskickade offertförfrågningar i en databas så att vi kan gå igenom dem senare.",
    expect: { explicit: ["database"], allowed: ["contact-form"] } },
  { id: "i5-contact-form", mode: "init",
    prompt: "IT-konsultfirma i Stockholm. Vi vill ha ett kontaktformulär som mejlar oss.",
    expect: { explicit: ["contact-form"] } },
  { id: "i6-gallery", mode: "init",
    prompt: "Bageri i Lund. Visa ett bildgalleri där man kan klicka upp bilderna på våra tårtor i stort format.",
    expect: { explicit: ["gallery-lightbox"] } },
  { id: "i7-carousel", mode: "init",
    prompt: "Arkitektkontor. En bildkarusell med våra projekt överst på startsidan.",
    expect: { explicit: ["carousel"], forbidden: ["gallery-lightbox"] } },
  { id: "i8-video", mode: "init",
    prompt: "Yogastudio i Umeå. Visa vår introduktionsvideo på startsidan.",
    expect: { explicit: ["video-embed"] } },
  { id: "i9-3d-explicit", mode: "init",
    prompt: "Möbelsnickeri. Vi vill ha en 3D-modell av vår stol som man kan snurra på produktsidan.",
    expect: { explicit: ["visual-3d"] } },
  { id: "i10-analytics", mode: "init",
    prompt: "Hundfrisör i Örebro. Lägg in Vercel Analytics så att vi ser hur många som besöker sajten.",
    expect: { explicit: ["analytics"] } },
  { id: "i11-map", mode: "init",
    prompt: "Kafé i Visby. Vi vill visa var vi ligger med en karta på sajten.",
    expect: { explicit: ["map-display"] } },
  { id: "i12-ai-chat", mode: "init",
    prompt: "Livscoach. Besökarna ska kunna chatta med en AI-assistent om mina kurser.",
    expect: { explicit: ["ai-chat"] } },
  { id: "i13-newsletter", mode: "init",
    prompt: "Vinbar i Göteborg. Besökarna ska kunna prenumerera på vårt nyhetsbrev om provningar.",
    expect: { explicit: ["newsletter-subscribe"] } },

  // Första bygget: stämnings- och ämnesord som inte är funktioner (R2, R4, R5).
  { id: "i14-cinematic", mode: "init",
    prompt: "Filmproduktionsbolag. Sajten ska kännas cinematic, mörk och dramatisk.",
    expect: { no3d: true, forbidden: ["video-embed"] } },
  { id: "i15-physicist", mode: "init",
    prompt: "Fysiker som föreläser om partikelfysik och svarta hål. Enkel sajt med föreläsningar och kontakt.",
    expect: { no3d: true, forbidden: ["physics-2d", "contact-form"] } },
  { id: "i16-immersive", mode: "init",
    prompt: "Techstartup. Landningssidan ska vara immersiv och futuristisk, som att kliva in i en film.",
    expect: { no3d: true } },
  { id: "i17-gym-schedule", mode: "init",
    prompt: "Gym i Luleå som visar schemat för veckans pass och våra priser.",
    expect: { forbidden: ["database", "booking", "dashboard-charts"] } },
  { id: "i18-accounting", mode: "init",
    prompt: "Vi hjälper småföretag med bokföring, kontoplaner och deklarationer.",
    expect: { forbidden: ["auth", "database"] } },
  { id: "i19-game-studio", mode: "init",
    prompt: "Vi gör mobilspel. Visa våra spel med trailers.",
    expect: { no3d: true, forbidden: ["interactive-game"], allowed: ["video-embed"] } },
  { id: "i20-physical-bookshop", mode: "init",
    prompt: "Bokhandel som bara säljer i vår fysiska butik. Visa veckans boktips.",
    expect: { forbidden: ["ecommerce", "payments"] } },

  // Första bygget: nej och adress ensam.
  { id: "i21-no-contact-form", mode: "init",
    prompt: "Snickare i Borås. Inget kontaktformulär, bara telefonnummer och mejl.",
    expect: { forbidden: ["contact-form"] } },
  { id: "i22-no-booking", mode: "init",
    prompt: "Restaurang med meny och öppettider. Ingen bokning på sajten.",
    expect: { forbidden: ["booking"] } },
  { id: "i23-address-only", mode: "init",
    prompt: "Elektriker i Västerås. Adress: Storgatan 1. Ring oss för offert.",
    expect: { forbidden: ["map-display", "contact-form"] } },

  // Kampanjens första bygge (spår E:s 30 byggen gick den vägen): en offertförfrågan
  // är ingen bokning, och ingen hård integration utan kundens ord.
  campaignLiveCase({ id: "c1-campaign-quote", plan: "§7 S",
    expect: { no3d: true, forbidden: ["booking", "ecommerce", "payments", "auth", "database"] } }, inventedCampaign()),
];
