import { CAMPAIGN_REGISTER_STAGES, campaignRegisterEventPath } from "@/lib/analytics/campaign-register-events";
import { DEFAULT_BUILD_INTENT } from "@/lib/builder/build-intent";
import { buildInitBuildChoicesMeta, DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { prepareInitDesignChoices } from "@/lib/gen/scaffold-variants/variant-hints";
import { matchScaffold, scaffoldForExplicitIntent } from "@/lib/gen/scaffolds/matcher";
import { buildAlinaBuildGuide, type AlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import {
  ALINA_CLEAN_START_LINE,
  ALINA_PLAN_KEYS,
  alinaPlanDefaults,
  alinaPlanLine,
  buildAlinaPlan,
  normalizeAlinaPlan,
  type AlinaPlanSection,
} from "@/lib/kostnadsfri/alina-plan";
import {
  alinaClosingLine,
  alinaQuestionCountText,
  buildAlinaStart,
  type AlinaIntro,
  type AlinaQuestion,
} from "@/lib/kostnadsfri/alina-questions";
import {
  alinaCompanyFacts,
  alinaStartInputSchema,
  composeAlinaStartPrompt,
  normalizeAlinaAnswers,
  type NormalizedAlinaAnswer,
} from "@/lib/kostnadsfri/alina-start-prompt";
import { ALINA_STYLES, readAlinaStyle, type AlinaStyleId } from "@/lib/kostnadsfri/alina-style";
import { KOSTNADSFRI_STEP_EVENTS, kostnadsfriStepEventPath, type KostnadsfriStepEvent } from "@/lib/kostnadsfri/analytics-paths";
import { CAMPAIGN_REGISTER_INTENTS } from "@/lib/kostnadsfri/campaign-account";
import { buildCampaignFirstBuildContext } from "@/lib/kostnadsfri/campaign-first-build";
import { alinaPlanSiteFor } from "@/lib/kostnadsfri/draft-floor";
import {
  funnelEventValue,
  KOSTNADSFRI_BUILDER_FUNNEL_EVENTS,
  KOSTNADSFRI_PAGE_FUNNEL_EVENTS,
  KOSTNADSFRI_SERVER_FUNNEL_EVENTS,
} from "@/lib/kostnadsfri/funnel-events";
import { prepareThemedQuickSite, type ThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { isQuickThemeId, QUICK_THEME_REGISTRY, QUICK_THEMES, type QuickThemeId } from "@/lib/kostnadsfri/quick-themes/registry";

/**
 * «Alinas väg till byggaren» in the atlas (`/atlas/alina`): the direct-link
 * flow from the mail's short link to the first build, computed bottom-up from
 * the same functions the flow runs, for one fictional sample company.
 *
 * Pure: no database, no model call, no network. Steps that need one say so
 * (`computed: false`) and only link their sources.
 *
 * D3: the sample has a name, an industry label, a place, a registration year
 * and an activity text. No org number, e-mail, phone, person, address or website.
 */

export const ALINA_PATH_DEFAULT_THEME: QuickThemeId = "bygg";

/** The one sample company. Its industry and activity follow the chosen theme. */
export const ALINA_PATH_SAMPLE = {
  companyName: "Exempelföretaget i Norrtälje AB",
  place: "Norrtälje",
  registeredAt: "2016-05-01",
} as const;

/**
 * The sample's register row per theme: an industry label the theme rules
 * recognise and a short activity text. No theme variant is matched from these
 * (the test holds both); a variant has its own row below.
 */
const SAMPLE_REGISTER: Record<QuickThemeId, { industry: string; activity: string }> = {
  bygg: { industry: "Bygg – Snickeri", activity: "Bolaget ska bedriva snickeri, köksrenovering och platsbyggda inredningar." },
  fastighet: { industry: "Fastighetsförvaltning", activity: "Bolaget ska äga och förvalta bostäder och lokaler." },
  handel: { industry: "Handel – Butik", activity: "Bolaget ska bedriva butikshandel med kläder och skor." },
  industri: { industry: "Industri – Tillverkning", activity: "Bolaget ska bedriva bearbetning av detaljer i stål och aluminium." },
  it: { industry: "IT – Webb/Utveckling", activity: "Bolaget ska bedriva webbutveckling, drift och support åt små företag." },
  kreativ: { industry: "Design – Grafisk", activity: "Bolaget ska bedriva grafisk formgivning och trycksaker." },
  mat: { industry: "Restaurang", activity: "Bolaget ska bedriva restaurang med lunch och middag." },
  natur: { industry: "Fritid – Sport", activity: "Bolaget ska bedriva padel, gym och träning i grupp." },
  original: { industry: "Övrigt", activity: "Bolaget ska bedriva tjänster åt företag och privatpersoner." },
  radgivning: { industry: "Konsult – Ledarskap", activity: "Bolaget ska bedriva rådgivning i ledarskap och organisation." },
  service: { industry: "Städning", activity: "Bolaget ska bedriva städning av kontor och hem samt fönsterputs." },
  transport: { industry: "Transport – Åkeri", activity: "Bolaget ska bedriva åkeri och godstransporter." },
  utbildning: { industry: "Utbildning", activity: "Bolaget ska bedriva utbildning i arbetsmiljö och första hjälpen." },
  vard: { industry: "Hälsa – Massage", activity: "Bolaget ska bedriva massage och friskvård." },
};

/**
 * The sample's register row per theme variant, keyed `theme/variant`. The flow
 * picks a variant from the register text, so each row is written to be picked
 * as that variant by the flow's own rules (the test holds every row).
 */
const SAMPLE_VARIANT_REGISTER: Record<string, { industry: string; activity: string }> = {
  "bygg/vvs": { industry: "Bygg – VVS", activity: "Bolaget ska bedriva rörinstallation och service av värmepumpar." },
  "bygg/el": { industry: "Bygg – El", activity: "Bolaget ska bedriva elinstallation och service av elanläggningar." },
  "bygg/maleri": { industry: "Bygg – Måleri", activity: "Bolaget ska bedriva måleri och tapetsering." },
  "fastighet/formedling": { industry: "Fastighetsförmedling", activity: "Bolaget ska bedriva förmedling av bostäder och lokaler." },
  "handel/e-handel": { industry: "Handel – E-handel", activity: "Bolaget ska bedriva e-handel med kläder och skor." },
  "industri/produkt": { industry: "Industri – Tillverkning", activity: "Bolaget ska bedriva tillverkning av möbler och inredning." },
  "industri/uthyrning": { industry: "Uthyrning", activity: "Bolaget ska bedriva uthyrning av maskiner och liftar." },
  "industri/energi": { industry: "Energi", activity: "Bolaget ska bedriva installation av solceller och laddstolpar." },
  "it/spel": { industry: "IT – Spelutveckling", activity: "Bolaget ska bedriva spelutveckling och utgivning av digitala spel." },
  "kreativ/musik": { industry: "Kultur – Musik", activity: "Bolaget ska bedriva musikproduktion och ljudinspelning." },
  "mat/upplevelse": { industry: "Hotell", activity: "Bolaget ska bedriva hotell och konferens." },
  "mat/catering": { industry: "Catering", activity: "Bolaget ska bedriva catering till företag och fester." },
  "natur/djuromsorg": { industry: "Djurvård", activity: "Bolaget ska bedriva hunddagis och hundpensionat." },
  "natur/klinik": { industry: "Veterinär", activity: "Bolaget ska bedriva veterinärklinik för smådjur." },
  "natur/konsult": { industry: "Lantbruk", activity: "Bolaget ska bedriva konsultverksamhet och analys inom lantbruk." },
  "natur/marin": { industry: "Sjöfart", activity: "Bolaget ska bedriva båtvarv och vinterförvaring av båtar." },
  "radgivning/regulatorisk": { industry: "Konsult – Regulatoriskt", activity: "Bolaget ska bedriva regulatorisk rådgivning åt företag inom läkemedel." },
  "radgivning/juridik": { industry: "Juridik", activity: "Bolaget ska bedriva juridisk rådgivning åt företag." },
  "radgivning/ekonomi": { industry: "Redovisning", activity: "Bolaget ska bedriva redovisning, bokslut och lönehantering." },
  "service/bevakning": { industry: "Bevakning", activity: "Bolaget ska bedriva bevakning och larmtjänster." },
  "transport/taxi": { industry: "Transport – Taxi", activity: "Bolaget ska bedriva taxi och persontransporter." },
  "transport/verkstad": { industry: "Fordon – Verkstad", activity: "Bolaget ska bedriva bilverkstad och däckservice." },
  "transport/bilhandel": { industry: "Fordon – Handel", activity: "Bolaget ska bedriva handel med bilar." },
  "utbildning/bemanning": { industry: "Bemanning", activity: "Bolaget ska bedriva bemanning och rekrytering." },
  "utbildning/coach": { industry: "Coaching", activity: "Bolaget ska bedriva coachning av chefer och ledningsgrupper." },
  "vard/omsorg": { industry: "Omsorg", activity: "Bolaget ska bedriva hemtjänst och personlig assistans." },
  "vard/kurs": { industry: "Hälsa – Yoga", activity: "Bolaget ska bedriva yoga och kurser i avslappning." },
};

function sampleRegister(theme: QuickThemeId, variant?: string): { industry: string; activity: string } {
  const row = variant ? SAMPLE_VARIANT_REGISTER[`${theme}/${variant}`] : undefined;
  return row ?? SAMPLE_REGISTER[theme];
}

export function alinaPathSampleProfile(theme: QuickThemeId, variant?: string) {
  const row = sampleRegister(theme, variant);
  return {
    companyName: ALINA_PATH_SAMPLE.companyName,
    industry: row.industry,
    businessDescription: row.activity,
    registeredOffice: ALINA_PATH_SAMPLE.place,
    registeredAt: ALINA_PATH_SAMPLE.registeredAt,
  };
}

/**
 * The sample's draft, made by the flow's own `prepareThemedQuickSite`, variant
 * and its headings included. The three photo templates are left out: they are
 * chosen by name and activity, not by theme.
 */
export function buildAlinaPathSite(theme: QuickThemeId, variant?: string): ThemedQuickSite {
  const made = prepareThemedQuickSite(alinaPathSampleProfile(theme, variant));
  if (!made) throw new Error(`The sample draft for ${theme} could not be made`);
  // The test holds every sample to its own theme and variant; this only keeps the page up if a rule moves.
  const site = made.template === theme ? made : { ...made, template: theme, category: QUICK_THEMES[theme].label };
  if (site.variant === variant) return site;
  const { variant: _matched, ...base } = site;
  return variant ? { ...base, variant } : base;
}

/** Only the fields `alinaCompanyFacts` reads, as `readCampaignFirstBuildInput` passes the stored page. */
function samplePage(theme: QuickThemeId, variant?: string): KostnadsfriPage {
  const profile = alinaPathSampleProfile(theme, variant);
  return { company_name: profile.companyName, extra_data: { profile } } as unknown as KostnadsfriPage;
}

// ---------------------------------------------------------------------------
// Choice and query
// ---------------------------------------------------------------------------

export type AlinaPathInput = { theme?: string; variant?: string; action?: string; style?: string };
export type AlinaPathChoice = { theme: QuickThemeId; variant?: string; action: string; style?: AlinaStyleId };
export type AlinaPathQuery = Record<string, string | string[] | undefined>;

const QUERY_KEYS = { theme: "tema", variant: "variant", action: "atgard", style: "stil" } as const;

function first(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : Array.isArray(value) ? value[0] : undefined;
}

export function readAlinaPathQuery(query: AlinaPathQuery): AlinaPathInput {
  return {
    theme: first(query[QUERY_KEYS.theme]),
    variant: first(query[QUERY_KEYS.variant]),
    action: first(query[QUERY_KEYS.action]),
    style: first(query[QUERY_KEYS.style]),
  };
}

/** The page's address for a choice. Defaults are left out, so the bare page is the default sample. */
export function alinaPathHref(choice: Partial<AlinaPathChoice>): string {
  const params = new URLSearchParams();
  if (choice.theme && choice.theme !== ALINA_PATH_DEFAULT_THEME) params.set(QUERY_KEYS.theme, choice.theme);
  if (choice.variant) params.set(QUERY_KEYS.variant, choice.variant);
  if (choice.action) params.set(QUERY_KEYS.action, choice.action);
  if (choice.style) params.set(QUERY_KEYS.style, choice.style);
  const query = params.toString();
  return query ? `/atlas/alina?${query}` : "/atlas/alina";
}

// ---------------------------------------------------------------------------
// Sheet
// ---------------------------------------------------------------------------

export type AlinaPathOption = { id: string; label: string; href: string; selected: boolean };

type StepBase = {
  number: number;
  title: string;
  summary: string;
  /** True when the step's content was computed from the flow's code for this request. */
  computed: boolean;
  /** What the step cannot show here, in plain words. */
  limit?: string;
  sources: string[];
  tests: string[];
};

export type AlinaPathQuestion = AlinaQuestion & { chosenId: string };

export type AlinaPathStep =
  | (StepBase & { id: "mejl"; routes: Array<{ label: string; path: string }> })
  | (StepBase & {
      id: "forslag";
      intro: AlinaIntro;
      countLine: string;
      questions: AlinaPathQuestion[];
      planKey: string;
      planLine: string;
      plan: AlinaPlanSection[];
      cleanStartLine: string;
      styles: Array<{ id: string; label: string; about: string; selected: boolean }>;
      closingLine: string;
    })
  | (StepBase & {
      id: "bygg";
      payload: string;
      schemaAccepts: boolean;
      server: { answers: NormalizedAlinaAnswer[]; sections: string[] | null; style: string | null };
    })
  | (StepBase & { id: "prompt"; prompt: string })
  | (StepBase & {
      id: "forsta-bygget";
      context: string;
      buildIntent: string;
      scaffold: { id: string; label: string } | null;
      styleChoiceHint: string | null;
      styleKeywords: string[];
      pinned: { id: string; label: string } | null;
      candidates: Array<{ id: string; label: string }>;
    })
  | (StepBase & { id: "rad"; guide: AlinaBuildGuide })
  | (StepBase & {
      id: "tratt";
      groups: Array<{ title: string; where: string; table: string; events: Array<{ name: string; timed: boolean; step?: number; path?: string }> }>;
    })
  | (StepBase & { id: "efter"; register: Array<{ stage: string; paths: string[] }> });

export type AlinaPathSheet = {
  choice: AlinaPathChoice;
  company: { name: string; industry: string; place: string; activity: string; registered: string };
  options: {
    themes: AlinaPathOption[];
    variants: AlinaPathOption[];
    actions: AlinaPathOption[];
    styles: AlinaPathOption[];
  };
  steps: AlinaPathStep[];
};

/** Where in the flow each server step row is written (`KOSTNADSFRI_STEP_EVENTS`). The test holds it complete. */
export const ALINA_PATH_STEP_EVENT_STEP: Record<KostnadsfriStepEvent, number> = {
  alina: 2,
  "fraga1-besvarad": 3,
  "fraga1-hoppad": 3,
  "fraga2-besvarad": 3,
  "fraga2-hoppad": 3,
  "fraga3-besvarad": 3,
  "fraga3-hoppad": 3,
  bygge: 3,
  byggstart: 4,
};

function sorted<T>(items: readonly T[], label: (item: T) => string): T[] {
  return [...items].sort((a, b) => label(a).localeCompare(label(b), "sv-SE"));
}

export function buildAlinaPathSheet(input: AlinaPathInput = {}): AlinaPathSheet {
  const theme = isQuickThemeId(input.theme) ? input.theme : ALINA_PATH_DEFAULT_THEME;
  const variants = QUICK_THEMES[theme].variants ?? [];
  const variant = variants.some((item) => item.id === input.variant) ? input.variant : undefined;
  const site = buildAlinaPathSite(theme, variant);
  const page = samplePage(theme, variant);
  const activity = sampleRegister(theme, variant).activity;

  // Förslagssidan: hälsningen, frågorna, planen och stilen, som kuben får dem.
  const start = buildAlinaStart(site);
  const actionQuestion = start.questions.find((question) => question.id === "action");
  const action = actionQuestion?.choices.some((choice) => choice.id === input.action)
    ? input.action!
    : (actionQuestion?.suggestedChoiceId ?? actionQuestion?.choices[0]?.id ?? "");
  const style = readAlinaStyle(input.style)?.id;
  const choice: AlinaPathChoice = { theme, ...(variant && { variant }), action, ...(style && { style }) };
  const questions: AlinaPathQuestion[] = start.questions.map((question) => ({
    ...question,
    chosenId: question.id === "action" ? action : question.choices[0].id,
  }));
  const planAnswers = questions.map((question) => ({ questionId: question.id, choiceId: question.chosenId }));
  // The plan as the cube shows it: the parts the sketch has are preselected (SKISSGOLV2).
  const planSite = alinaPlanSiteFor(site);
  const plannedIds = alinaPlanDefaults(planSite, planAnswers);

  // «Bygg vår sajt»: kroppen som `quick-demo-page.tsx` skickar, och det servern behåller.
  const startBody = {
    answers: questions.map((question) => ({ questionId: question.id, choiceId: question.chosenId })),
    ...(plannedIds.length > 0 ? { sections: plannedIds } : {}),
    ...(style ? { style } : {}),
  };
  const parsed = alinaStartInputSchema.safeParse(startBody);
  const answers = parsed.success ? normalizeAlinaAnswers(site, parsed.data.answers) : [];
  const sections = parsed.success ? normalizeAlinaPlan(site, answers, parsed.data.sections) : null;
  const keptStyle = parsed.success ? readAlinaStyle(parsed.data.style)?.id : undefined;

  const facts = alinaCompanyFacts(page, site);
  const prompt = composeAlinaStartPrompt({ site, facts, answers, sections: sections ?? undefined, style: keptStyle });
  const context = buildCampaignFirstBuildContext({ site, facts, activity, answers, sections: sections ?? [], style: keptStyle });

  // Designvariant: samma steg som `campaign-first-build-phase.ts`, med byggarens egna Byggval på auto.
  const buildIntent = DEFAULT_BUILD_INTENT;
  const scaffold = scaffoldForExplicitIntent(matchScaffold(prompt, buildIntent), buildIntent);
  const styleKeywords = keptStyle
    ? (buildInitBuildChoicesMeta({ ...DEFAULT_INIT_BUILD_CHOICES, style: keptStyle }).styleKeywordsHint ?? [])
    : [];
  const design = prepareInitDesignChoices(scaffold, prompt, {
    ...(keptStyle && { styleChoiceHint: keptStyle }),
    styleKeywordsHint: styleKeywords,
    toneKeywordsHint: [],
  });

  const guide = buildAlinaBuildGuide({ site: planSite, answers, sections: sections ?? undefined });
  const planKey = variant && ALINA_PLAN_KEYS.includes(`${theme}/${variant}`)
    ? `${theme}/${variant}`
    : ALINA_PLAN_KEYS.includes(theme) ? theme : "allmän plan";

  const steps: AlinaPathStep[] = [
    {
      id: "mejl",
      number: 1,
      title: "Mejlets länk",
      summary:
        "Mejlet bär en kort länk. Servern slår upp token, skriver en klickrad efter svaret och skickar besökaren vidare till förslagssidan med samma token.",
      computed: false,
      limit: "Uppslaget av token kräver databasen.",
      routes: [
        { label: "Länken i mejlet", path: "/q/<token>" },
        { label: "Förslagssidan", path: "/kostnadsfri/<slug>?visa=<token>" },
      ],
      sources: [
        "src/app/q/[token]/route.ts",
        "src/lib/db/services/kostnadsfri-quick-mail-link.ts",
        "src/lib/kostnadsfri/quick-mail-link.ts",
        "src/app/kostnadsfri/[slug]/page.tsx",
      ],
      tests: [
        "src/app/q/[token]/route.test.ts",
        "src/lib/db/services/kostnadsfri-quick-mail-link.test.ts",
        "src/app/kostnadsfri/[slug]/page.test.tsx",
      ],
    },
    {
      id: "forslag",
      number: 2,
      title: "Förslagssidan med Alinas kub",
      summary:
        "Utkastet visas som en ritning. Runt det ligger kubens sidor: Alinas hälsning, högst tre frågor, stilen och planen med sajtens delar. Allt är fast per branschtema, utan modellanrop.",
      computed: true,
      intro: start.intro,
      countLine: alinaQuestionCountText(start.questions.length, true),
      questions,
      planKey,
      planLine: alinaPlanLine(planSite, planAnswers, plannedIds),
      plan: buildAlinaPlan(planSite, planAnswers),
      cleanStartLine: ALINA_CLEAN_START_LINE,
      styles: [
        { id: "", label: "Som utkastet", about: "Utkastets färger och ton leder", selected: !style },
        ...ALINA_STYLES.map((item) => ({ id: item.id, label: item.label, about: item.about, selected: item.id === style })),
      ],
      closingLine: alinaClosingLine(true, true),
      sources: [
        "src/lib/kostnadsfri/quick-site-themed.ts",
        "src/lib/kostnadsfri/quick-themes/registry.ts",
        "src/lib/kostnadsfri/alina-questions.ts",
        "src/lib/kostnadsfri/alina-plan.ts",
        "src/lib/kostnadsfri/alina-style.ts",
        "src/components/kostnadsfri/alina-cube.tsx",
        "src/components/kostnadsfri/quick-demo-page.tsx",
      ],
      tests: [
        "src/lib/kostnadsfri/quick-site.test.ts",
        "src/lib/kostnadsfri/quick-themes/contract.test.ts",
        "src/lib/kostnadsfri/alina-questions.test.ts",
        "src/lib/kostnadsfri/alina-plan.test.ts",
        "src/lib/kostnadsfri/alina-style.test.ts",
        "src/components/kostnadsfri/quick-demo-page.test.tsx",
      ],
    },
    {
      id: "bygg",
      number: 3,
      title: "«Bygg vår sajt»",
      summary:
        "Knappen skickar svaren, planens delar och stilen. Servern prövar kroppen mot schemat och behåller bara sina egna id:n. Projektet, utkastet som första version och en väntande engångsstart skapas i samma transaktion.",
      computed: true,
      limit: "Kroppen och serverns tolkning är lästa ur koden. Projektet och starten kräver databasen och visas inte.",
      payload: JSON.stringify({ kind: "builder", start: startBody }, null, 2),
      schemaAccepts: parsed.success,
      server: { answers, sections, style: keptStyle ?? null },
      sources: [
        "src/lib/kostnadsfri/alina-start-prompt.ts",
        "src/app/api/kostnadsfri/[slug]/demo/route.ts",
        "src/lib/kostnadsfri/draft-version.ts",
      ],
      tests: ["src/lib/kostnadsfri/alina-start-prompt.test.ts", "src/app/api/kostnadsfri/[slug]/demo/route.test.ts"],
    },
    {
      id: "prompt",
      number: 4,
      title: "Byggarens första meddelande",
      summary:
        "När byggaren hämtar starten sätter servern ihop kundens första meddelande i chatten: namn, bransch, ort och svaren som citerad data. Registrets verksamhetstext följer inte med här.",
      computed: true,
      prompt,
      sources: [
        "src/lib/kostnadsfri/alina-start-prompt.ts",
        "src/lib/db/services/kostnadsfri-quick-start.ts",
        "src/app/api/kostnadsfri/quick-start/route.ts",
        "src/app/builder/page-controller/useQuickStartFollowup.ts",
      ],
      tests: [
        "src/lib/kostnadsfri/alina-start-prompt.test.ts",
        "src/lib/db/services/kostnadsfri-quick-start.test.ts",
        "src/app/api/kostnadsfri/quick-start/route.test.ts",
        "src/app/builder/page-controller/useQuickStartFollowup.test.tsx",
      ],
    },
    {
      id: "forsta-bygget",
      number: 5,
      title: "Första bygget",
      summary:
        "Turen körs som en riktig första generering. Servern lägger ett underlag till briefen och kodgenereringen, men aldrig i chattmeddelandet. Stilen blir byggets stilval och kan låsa en designvariant.",
      computed: true,
      limit:
        "Underlaget, scaffold och variant är lästa ur koden. Byggläget är alltid Hemsida: servern låser det i kampanjfasen, oavsett ord i texten. Byggarens egna Byggval antas vara auto. Briefen och kodgenereringen är modellanrop och körs inte här.",
      context,
      buildIntent,
      scaffold: scaffold ? { id: scaffold.id, label: scaffold.label } : null,
      styleChoiceHint: keptStyle ?? null,
      styleKeywords,
      pinned: design.pinned ? { id: design.pinned.id, label: design.pinned.label } : null,
      candidates: design.candidates.map((item) => ({ id: item.id, label: item.label })),
      sources: [
        "src/lib/kostnadsfri/campaign-first-build.ts",
        "src/lib/api/engine/chats/chat-message-stream/campaign-first-build-phase.ts",
        "src/lib/gen/scaffolds/matcher.ts",
        "src/lib/builder/init-build-choices.ts",
        "src/lib/gen/scaffold-variants/variant-hints.ts",
        "src/lib/gen/scaffold-variants/style-choice-variants.ts",
      ],
      tests: [
        "src/lib/kostnadsfri/campaign-first-build.test.ts",
        "src/lib/api/engine/chats/chat-message-stream/campaign-first-build-phase.test.ts",
        "src/lib/gen/scaffolds/matcher.test.ts",
        "src/lib/builder/init-build-choices.test.ts",
        "src/lib/gen/scaffold-variants/variant-hints.test.ts",
        "src/lib/gen/scaffold-variants/style-choice-variants.test.ts",
      ],
    },
    {
      id: "rad",
      number: 6,
      title: "Alinas råd och frågor under bygget",
      summary:
        "Medan bygget pågår visar byggaren Alinas kort: råd om affären utifrån svaret och planens delar, och korta frågor om affären, en i taget, som alla går att hoppa över: vad sajten ska hjälpa till med först och sedan följdfrågorna nedan. Svaren stannar i webbläsaren. När första versionen finns blir alla svar ett förslag på första ändringen, som kunden själv skickar. Har kunden slagit på rösten och syns scenen överst på Chatt läser Alina frågorna, aldrig svaren.",
      computed: true,
      guide,
      sources: [
        "src/lib/kostnadsfri/alina-build-guide.ts",
        "src/lib/kostnadsfri/alina-build-voice.ts",
        "src/components/kostnadsfri/alina-build-guide-card.tsx",
      ],
      tests: [
        "src/lib/kostnadsfri/alina-build-guide.test.ts",
        "src/lib/kostnadsfri/alina-build-voice.test.ts",
        "src/components/kostnadsfri/alina-build-guide-card.test.tsx",
      ],
    },
    {
      id: "tratt",
      number: 7,
      title: "Tratten",
      summary:
        "Varje steg lämnar rader i två tabeller. Händelsenamnen nedan är lästa ur koden. Siffrorna finns i admin, inte här.",
      computed: true,
      limit: "Bara vokabulären. Databasen läses inte.",
      groups: [
        {
          title: "Klicket på mejlets länk (steg 1)",
          where: "GET /q/<token>, skrivs av servern",
          table: "kostnadsfri_funnel_events",
          events: KOSTNADSFRI_SERVER_FUNNEL_EVENTS.map((name) => ({ name, timed: funnelEventValue(name, 1) !== null })),
        },
        {
          title: "Förslagssidan (steg 2 och 3)",
          where: "POST /api/kostnadsfri/<slug>/steg, från sidan",
          table: "kostnadsfri_funnel_events",
          events: KOSTNADSFRI_PAGE_FUNNEL_EVENTS.map((name) => ({ name, timed: funnelEventValue(name, 1) !== null })),
        },
        {
          title: "Byggaren (steg 4 till 6)",
          where: "POST /api/kostnadsfri/steg, från byggaren",
          table: "kostnadsfri_funnel_events",
          events: KOSTNADSFRI_BUILDER_FUNNEL_EVENTS.map((name) => ({ name, timed: funnelEventValue(name, 1) !== null })),
        },
        {
          title: "Serverns steg",
          where: "Skrivs bara av servern",
          table: "page_views",
          events: KOSTNADSFRI_STEP_EVENTS.map((name) => ({
            name,
            timed: false,
            step: ALINA_PATH_STEP_EVENT_STEP[name],
            path: kostnadsfriStepEventPath("<slug>", name),
          })),
        },
      ],
      sources: [
        "src/lib/kostnadsfri/funnel-events.ts",
        "src/lib/kostnadsfri/analytics-paths.ts",
        "src/lib/db/services/kostnadsfri-funnel-events.ts",
        "src/app/api/kostnadsfri/[slug]/steg/route.ts",
        "src/app/api/kostnadsfri/steg/route.ts",
        "src/app/admin/kostnadsfri/page.tsx",
      ],
      tests: [
        "src/lib/kostnadsfri/funnel-events.test.ts",
        "src/lib/kostnadsfri/analytics-paths.test.ts",
        "src/app/api/kostnadsfri/[slug]/steg/route.test.ts",
        "src/app/api/kostnadsfri/steg/route.test.ts",
      ],
    },
    {
      id: "efter",
      number: 8,
      title: "Efter bygget",
      summary:
        "Kampanjkontot är osparat. När kunden laddar ner, exporterar till GitHub eller publicerar öppnas registreringen i stället. Efter registreringen flyttas projekten till kundens eget konto och byggaren fortsätter med åtgärden.",
      computed: false,
      limit: "Registreringen kräver ett konto. Sökvägarna nedan är lästa ur koden.",
      register: CAMPAIGN_REGISTER_STAGES.map((stage) => ({
        stage,
        paths: CAMPAIGN_REGISTER_INTENTS.map((intent) => campaignRegisterEventPath(stage, intent)),
      })),
      sources: [
        "src/lib/kostnadsfri/campaign-register-gate.ts",
        "src/lib/kostnadsfri/campaign-account.ts",
        "src/components/kostnadsfri/campaign-account-banner.tsx",
        "src/lib/analytics/campaign-register-events.ts",
        "src/lib/analytics/track-campaign-register.ts",
      ],
      tests: [
        "src/lib/kostnadsfri/campaign-register-gate.test.tsx",
        "src/lib/kostnadsfri/campaign-account.test.ts",
        "src/components/kostnadsfri/campaign-account-banner.test.tsx",
        "src/lib/analytics/campaign-register-events.test.ts",
      ],
    },
  ];

  // Defaults stay out of the links, so the bare address is the default sample.
  const keep = { theme, variant, action: action === actionQuestion?.suggestedChoiceId ? undefined : action, style };
  return {
    choice,
    company: {
      name: ALINA_PATH_SAMPLE.companyName,
      industry: site.category,
      place: ALINA_PATH_SAMPLE.place,
      activity,
      registered: site.founded ?? "",
    },
    options: {
      themes: sorted(QUICK_THEME_REGISTRY, (item) => item.label).map((item) => ({
        id: item.id,
        label: item.label,
        href: alinaPathHref({ theme: item.id, style }),
        selected: item.id === theme,
      })),
      variants: [
        { id: "", label: "Temats grund", href: alinaPathHref({ ...keep, variant: undefined }), selected: !variant },
        ...variants.map((item) => ({
          id: item.id,
          label: item.id,
          href: alinaPathHref({ ...keep, variant: item.id }),
          selected: item.id === variant,
        })),
      ],
      actions: (actionQuestion?.choices ?? []).map((item) => ({
        id: item.id,
        label: item.label,
        href: alinaPathHref({ ...keep, action: item.id === actionQuestion?.suggestedChoiceId ? undefined : item.id }),
        selected: item.id === action,
      })),
      styles: [
        { id: "", label: "Som utkastet", href: alinaPathHref({ ...keep, style: undefined }), selected: !style },
        ...ALINA_STYLES.map((item) => ({
          id: item.id,
          label: item.label,
          href: alinaPathHref({ ...keep, style: item.id }),
          selected: item.id === style,
        })),
      ],
    },
    steps,
  };
}

/** Alinas register: what she may do, for whom, and the decisions behind it (generated by `docs:generate`). */
export const ALINA_REGISTER_PATH = "docs/generated/alina.generated.md";

/** Every repository path the sheet links, for the existence test. */
export function alinaPathLinkedFiles(sheet: AlinaPathSheet): string[] {
  return [...new Set([ALINA_REGISTER_PATH, ...sheet.steps.flatMap((step) => [...step.sources, ...step.tests])])];
}
