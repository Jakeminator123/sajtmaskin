/**
 * Read model for the direct-link funnel (mail with a `/q` link -> Alina ->
 * builder). Client-safe: types and constants only. The server builds it in
 * `src/lib/db/services/kostnadsfri-step-stats.ts`; the admin renders it.
 */
import type { KostnadsfriStepEvent } from "./analytics-paths";
import type { CampaignRegisterIntent } from "./campaign-account";

/** Funnel order for the direct-link cohort (M4). The UI renders rows in exactly this order. */
export const KOSTNADSFRI_FUNNEL_STEPS = [
  "accepted",        // cohort size: accepted first mails in the period that carried a /q direct link
  "opened",          // distinct cohort mail ids with an `alina` row (can be inflated by link scanners that run JS)
  "answered",        // distinct cohort mail ids with at least one `fragaN-besvarad` row (answers are written together with `bygge`, so this is a subset of pressedBuild)
  "pressedBuild",    // distinct cohort mail ids with a `bygge` row
  "buildStarted",    // distinct cohort mail ids with a `byggstart` row (the first build reached the build route; before 2026-12-12: the builder took the start)
  "firstBuildDone",  // cohort mails with a `byggstart` row whose invitation has quickBuilder.completedEdits >= 1 and is attributed to that mail (a verified, promoted AI version; the imported draft never counts)
  "changedAgain",    // the same, with completedEdits >= 2
  "accountSaved",    // the same `byggstart` row and attribution, and the campaign account was saved (users.provider = 'kostnadsfri_claimed')
] as const;
export type KostnadsfriFunnelStep = (typeof KOSTNADSFRI_FUNNEL_STEPS)[number];

export type KostnadsfriFunnelVariant = "all" | "text" | "animated";

export type KostnadsfriFunnelQuestion = {
  position: 1 | 2 | 3;
  /** Distinct cohort mail ids with `fraga<position>-besvarad`. */
  answered: number;
  /** Distinct cohort mail ids with `fraga<position>-hoppad`. */
  skipped: number;
};

export type KostnadsfriFunnelGroup = {
  /** "all" is the union of text and animated. The cohort mail's variant comes from kostnadsfri_mail_events.variant. */
  variant: KostnadsfriFunnelVariant;
  /** null only when the source of that one number could not be read (today: accountSaved when the users read failed). Never a fake 0. */
  counts: Record<KostnadsfriFunnelStep, number | null>;
  /** Cohort mails whose invitation's quickBuilder facts are unknown (map value null or missing). When > 0, firstBuildDone, changedAgain and accountSaved are lower bounds. */
  buildFactsUnknown: number;
  /** Cohort mails with an attributed build (completedEdits >= 1) but no `byggstart` row: built through the older flow before the step rows existed. Not part of firstBuildDone, changedAgain or accountSaved. */
  builtWithoutSteps: number;
  /** Always exactly three entries, positions 1, 2, 3 in that order. */
  questions: [KostnadsfriFunnelQuestion, KostnadsfriFunnelQuestion, KostnadsfriFunnelQuestion];
};

export type KostnadsfriStepFunnel = {
  /** false when the step rows or the cohort mails could not be read: then groups = [], outsideCohort = null, unlinked = null. */
  available: boolean;
  /** false when the step read hit its group cap (the numbers are then a lower bound). Always false when available is false. */
  complete: boolean;
  /** The period in days, the same as the admin's `days`. The cohort is mails with smtp_accepted_at inside it, and step rows are read from the same start. */
  windowDays: number;
  checkedAt: string; // ISO
  /** When available: exactly three groups, in the order ["all", "text", "animated"], including zero groups. */
  groups: KostnadsfriFunnelGroup[];
  /** Per step event: distinct VERIFIED mail ids that reached the step but are not in the cohort (follow-up mail, accepted before the period, or no direct link). All 9 keys are present, with zeros. */
  outsideCohort: Record<KostnadsfriStepEvent, number> | null;
  /** Per step event: distinct invitations (slugs) with a row for the step that has NO verified mail id ("utan mejlkoppling"). All 9 keys are present, with zeros. */
  unlinked: Record<KostnadsfriStepEvent, number> | null;
  /** Additive (2026-12-08): the fine-grained funnel. Missing on an older server; present whenever available is true. */
  detail?: KostnadsfriFunnelDetail;
  /** Additive (2026-12-08): registreringen vid Ladda ner, GitHub och Publicera. Missing on an older server; present whenever available is true. */
  registration?: KostnadsfriRegistrationFunnel;
};

/**
 * Registreringen vid åtgärd (ägarbeslut 2026-12-08): stegen som servern skriver
 * i `page_views` under `/registrering-kampanj/<visad|klar|aterupptagen>[/<åtgärd>]`,
 * alltid med kampanjkontots id. Enheten är kampanjkontot (en inbjudan).
 */
export type KostnadsfriRegistrationCounts = {
  /** Registreringsrutan öppnades (`visad`). */
  opened: number;
  /** Projekten flyttades till kundens eget konto (`klar`). */
  done: number;
  /** Byggaren fortsatte med åtgärden efter registreringen (`aterupptagen`). */
  resumed: number;
};

export type KostnadsfriRegistrationScope = {
  /** Distinkta kampanjkonton per åtgärd kunden tryckte på. */
  byIntent: Record<CampaignRegisterIntent, KostnadsfriRegistrationCounts>;
  /** Registreringar som blev klara utan känd åtgärd (webbläsaren saknade sparbegäran). Ingår i `total.done`. */
  doneWithoutIntent: number;
  /** Distinkta kampanjkonton per steg, oavsett åtgärd. */
  total: KostnadsfriRegistrationCounts;
};

export type KostnadsfriRegistrationFunnel = {
  /** false när stegen inte kunde läsas; då är talen nollor. */
  available: boolean;
  /** false när läsningen nådde sitt tak; talen är då en undre gräns. */
  complete: boolean;
  /** Alla kampanjkonton i perioden: mejlvägen och den klassiska vägen. */
  all: KostnadsfriRegistrationScope;
  /** Kampanjkonton vars bygge hör till ett mejl i direktlänkens kohort. */
  cohort: KostnadsfriRegistrationScope;
  /** Rader vars konto inte är en känd inbjudans kampanjkonto (t.ex. `klar` skrivna med kundens id före 2026-12-08). */
  unlinkedRows: number;
};

/**
 * Detaljtratten (2026-12-08): samma kohort, men med trattloggen
 * (`kostnadsfri_funnel_events`) och genereringsloggen. Ett steg räknas som nått
 * när mottagaren nått det eller något senare steg, så att tratten alltid är
 * fallande också för besök från före klickloggen. Undantaget är
 * {@link KOSTNADSFRI_DETAIL_DIRECT_STAGES}.
 */
export const KOSTNADSFRI_DETAIL_STAGES = [
  "accepted", // kohortens mejl
  "clicked", // `klick` på /q (räknar även länkskannrar)
  "loaded", // sidan körde i en webbläsare: `sidvisning` eller stegraden `alina`
  "answered", // minst en fråga besvarad eller överhoppad
  "pressedBuild", // `bygg-klick` eller stegraden `bygge`
  "buildStarted", // stegraden `byggstart`
  // Livscykelns två sista händelser (kriterium B3, 2026-12-12), skilda åt. Skissen och annan importerad HTML räknas aldrig.
  "versionSaved", // AI-bygget sparade en version: en version utan `edit_kind` och med `message_id` i byggarchatten efter starten, en lyckad körning i genereringsloggen efter starten, eller pageUsable
  "pageUsable", // sidan går att använda: en sådan version klarade verifieringen och befordrades (`verification_state = 'passed'` och `release_state = 'promoted'`), eller completedEdits >= 1
  "registerOpened", // tryckte på Ladda ner, GitHub eller Publicera: registreringsrutan öppnades (`/registrering-kampanj/visad/*`)
  "accountSaved", // kampanjkontot sparat (samma regel som ovan)
] as const;
export type KostnadsfriDetailStage = (typeof KOSTNADSFRI_DETAIL_STAGES)[number];

/**
 * Steg som inte krävs för nästa och därför bara räknas när mottagaren själv
 * nådde dem: sedan kuben (2026-12-09) går bygget att starta utan svar, och
 * registreringsrutan öppnas också efter ett misslyckat första bygge. Raden
 * «av steget före» jämför dem och stegen efter dem med närmaste steg som krävs.
 */
export const KOSTNADSFRI_DETAIL_DIRECT_STAGES: ReadonlySet<KostnadsfriDetailStage> = new Set([
  "answered",
  "versionSaved",
  "pageUsable",
]);

/**
 * Direkt räknade steg som ändå alltid föregås av ett annat direkt steg: en
 * användbar sida är alltid en sparad version, så «av steget före» för den är
 * andelen sparade versioner som blev användbara.
 */
const KOSTNADSFRI_DETAIL_PREVIOUS_DIRECT: Partial<Record<KostnadsfriDetailStage, KostnadsfriDetailStage>> = {
  pageUsable: "versionSaved",
};

/** Närmaste tidigare steg som inte är direkt räknat, eller null för första steget. */
export function kostnadsfriDetailPreviousStage(stage: KostnadsfriDetailStage): KostnadsfriDetailStage | null {
  const direct = KOSTNADSFRI_DETAIL_PREVIOUS_DIRECT[stage];
  if (direct) return direct;
  for (let index = KOSTNADSFRI_DETAIL_STAGES.indexOf(stage) - 1; index >= 0; index -= 1) {
    const previous = KOSTNADSFRI_DETAIL_STAGES[index];
    if (!KOSTNADSFRI_DETAIL_DIRECT_STAGES.has(previous)) return previous;
  }
  return null;
}

export const KOSTNADSFRI_DETAIL_CTAS = [
  "cta-byggaren",
  "cta-fortsatt",
  "cta-ladda-ned",
  "cta-projekt",
  "cta-titta-forst",
] as const;
export type KostnadsfriDetailCta = (typeof KOSTNADSFRI_DETAIL_CTAS)[number];

export type KostnadsfriDetailRow = {
  /** `all`, en kampanj, ett tema eller en dag (`YYYY-MM-DD`, svensk tid för SMTP-acceptansen). */
  key: string;
  label: string;
  /** Antal mottagare som nått minst steget. */
  reached: Record<KostnadsfriDetailStage, number>;
};

export type KostnadsfriDetailQuestion = {
  position: 1 | 2 | 3;
  /** Mottagare som fick se frågan (`fragaN-visad`). */
  shown: number;
  /** Besvarade: trattloggens `fragaN-svar` eller stegraden `fragaN-besvarad`. */
  answered: number;
  /** Överhoppade: `fragaN-hopp` eller `fragaN-hoppad`. */
  skipped: number;
  /** Såg frågan men varken svarade, hoppade över eller tryckte på byggknappen: lämnade här. */
  leftHere: number;
  /** Median ms från att frågan visades till svar eller hopp. null utan mätningar. */
  medianMs: number | null;
};

export type KostnadsfriFunnelDetail = {
  /** false när trattloggen inte kunde läsas (till exempel innan migrationen är applicerad). */
  available: boolean;
  /** false när läsningen nådde sitt tak; talen är då en undre gräns. */
  complete: boolean;
  overall: KostnadsfriDetailRow;
  /** Var mottagarna stannade: antal per sista nådda steg. */
  stoppedAt: Record<KostnadsfriDetailStage, number>;
  questions: KostnadsfriDetailQuestion[];
  engagement: {
    /** Mottagare med minst ett mätt besök (`sidvisning`). */
    visited: number;
    /** Mottagare som kom tillbaka minst 30 minuter efter första besöket. */
    revisited: number;
    /** Median synlig tid på förslagssidan per mottagare (alla besök), ms. */
    medianPageMs: number | null;
    /** Median tid från sidladdning till Alinas byggknapp, ms. */
    medianToBuildClickMs: number | null;
    voicePlayed: number;
    voiceOff: number;
    voiceFailed: number;
    /** Tittade på utkastet mitt i frågorna. */
    peeked: number;
    /** Trycket på byggknappen gav fel (byggaren öppnades inte). */
    buildClickFailed: number;
    builderVisited: number;
    /** Median synlig tid i byggaren per mottagare, ms. */
    medianBuilderMs: number | null;
    /** Startade bygget men genereringsloggen har bara misslyckade körningar efter starten. */
    buildFailed: number;
    /** Median för första lyckade körningens längd, ms. */
    medianBuildMs: number | null;
    /** false när genereringsloggen inte kunde läsas: buildFailed och medianBuildMs är då okända (0 och null). */
    buildLogAvailable: boolean;
    /** false när byggarchattens versioner inte kunde läsas: versionSaved och pageUsable vilar då bara på genereringsloggen och completedEdits och är en undre gräns. */
    buildVersionsAvailable: boolean;
  };
  /** Mottagare per knapptryck. */
  ctas: Record<KostnadsfriDetailCta, number>;
  byCampaign: KostnadsfriDetailRow[];
  byIndustry: KostnadsfriDetailRow[];
  byDay: KostnadsfriDetailRow[];
  /** Klickrader per miljö (alla klick i perioden, även utan mejlkoppling). */
  clicksByEnv: Record<"production" | "preview" | "development", number>;
  /** Trattloggens rader utan verifierat mejl-id eller utanför kohorten. */
  outsideCohortRows: number;
};
