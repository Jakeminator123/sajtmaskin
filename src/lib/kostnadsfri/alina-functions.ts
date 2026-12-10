/**
 * Funktionsraden på kubens ritning (FUNKTIONSRAD, steg 1 i förslaget BLOCKVAL):
 * kunden kan bocka i avancerade funktioner innan första bygget startar.
 *
 * Listan är fast, som Alinas frågor och plan (kampanjens D2): inget modellanrop
 * och ingen kostnad på förslagssidan. Den har de åtta förmågor som F2-spärren
 * parkerar till integrationssteget, var och en med sitt standardsyskon, plus
 * bokningen (Cal.com), som byggs direkt. Testet håller listan mot blockregistret
 * och F2-mängden, så att de inte glider isär.
 *
 * Ingen ruta är förbockad. «Alina föreslår» är en märkning på högst en obockad
 * ruta, härledd ur kundens klick på frågan om vad besökarna ska göra, aldrig ur
 * ord (D1) och aldrig ett val (D6). Servern godtar bara listans egna id
 * (`normalizeAlinaFunctions`); valen blir byggets `initBuildChoices.dossierIds`
 * (`campaign-first-build-phase.ts`), samma väg som ett klick i Byggförval. Ett
 * valt hårt block parkeras där F2-spärren redan lägger det och byggs vid
 * «Bygg integrationer»; spärren ändras inte.
 *
 * Klientsäker: märket för hårda block läses från Byggblock-panelens ägare
 * (`dossier-axes.ts`, som bara importerar en typ), så kuben och panelen säger samma ord.
 */
import { describeF3Requirement } from "@/lib/builder/dossier-axes";
import type { AlinaPlanAnswer, AlinaPlanSite } from "./alina-plan";

export type AlinaFunction = {
  /** The dossier id the build gets. */
  id: string;
  /** The dossier's own manifest label, as the Byggblock panel shows it. */
  label: string;
  /** F2 parks it: the real function is built at «Bygg integrationer». */
  parked: boolean;
};

/** In the list's base order. Labels are the manifests' own (the test holds them together). */
const FUNCTIONS = [
  { id: "calcom-booking", label: "Tidsbokning — Cal.com", parked: false },
  { id: "resend-contact-form", label: "Kontaktformulär — Resend", parked: true },
  { id: "mailchimp-newsletter", label: "Nyhetsbrev — Mailchimp", parked: true },
  { id: "stripe-checkout", label: "Betalning — Stripe", parked: true },
  { id: "openai-chat", label: "AI-chatt — OpenAI", parked: true },
  { id: "vercel-blob-media", label: "Mediabibliotek — Vercel Blob", parked: true },
  { id: "visitor-counter", label: "Besöksräknare — egen statistiksida", parked: true },
  { id: "clerk-auth", label: "Inloggning — Clerk", parked: true },
  { id: "postgres-drizzle", label: "Databas — Postgres (standard)", parked: true },
] as const satisfies ReadonlyArray<AlinaFunction>;

export type AlinaFunctionId = (typeof FUNCTIONS)[number]["id"];

/** Every function the cube offers, in the base order. */
export const ALINA_FUNCTIONS: ReadonlyArray<AlinaFunction> = FUNCTIONS;
export const ALINA_FUNCTION_IDS: readonly string[] = FUNCTIONS.map((item) => item.id);
const KNOWN: ReadonlySet<string> = new Set(ALINA_FUNCTION_IDS);

/** How many rows show before «Visa alla». */
export const ALINA_FUNCTIONS_SHOWN = 4;

const BOOKING_FIRST: readonly AlinaFunctionId[] = ["calcom-booking", "resend-contact-form"];
const FOOD: readonly AlinaFunctionId[] = ["calcom-booking", "mailchimp-newsletter"];
const CARE: readonly AlinaFunctionId[] = ["calcom-booking", "resend-contact-form"];
const OUTDOORS: readonly AlinaFunctionId[] = ["calcom-booking", "stripe-checkout"];

/**
 * What comes first for a theme (or «theme/variant», or a photo template); the
 * rest follows the base order. The test holds every key to the plan's themes.
 */
const THEME_FIRST: Record<string, readonly AlinaFunctionId[]> = {
  bygg: ["resend-contact-form", "vercel-blob-media"],
  fastighet: ["resend-contact-form", "calcom-booking", "vercel-blob-media"],
  handel: ["stripe-checkout", "mailchimp-newsletter"],
  "handel/e-handel": ["stripe-checkout", "mailchimp-newsletter", "clerk-auth"],
  industri: ["resend-contact-form"],
  it: ["calcom-booking", "openai-chat", "resend-contact-form"],
  kreativ: ["vercel-blob-media", "calcom-booking", "resend-contact-form"],
  mat: FOOD,
  "mat/catering": ["resend-contact-form"],
  natur: OUTDOORS,
  radgivning: ["calcom-booking", "resend-contact-form", "mailchimp-newsletter"],
  service: BOOKING_FIRST,
  transport: BOOKING_FIRST,
  utbildning: ["calcom-booking", "stripe-checkout", "clerk-auth"],
  vard: CARE,
  // The photo templates belong to a theme, as in `alina-plan.ts`.
  cafe: FOOD,
  barber: CARE,
  wilderness: OUTDOORS,
};

/** The theme keys with an order of their own. The test holds them to the plan's keys and the photo templates. */
export const ALINA_FUNCTION_THEME_KEYS: readonly string[] = Object.keys(THEME_FIRST);

/** The function a quick choice on «Vad ska besökarna helst göra» points at. Clicks only, never words (D1). */
const ACTION_FUNCTION: Record<string, AlinaFunctionId> = {
  boka: "calcom-booking",
  handla: "stripe-checkout",
  offert: "resend-contact-form",
};

function firstFor(site: AlinaPlanSite): readonly AlinaFunctionId[] {
  const template = String(site.template);
  const variant = typeof site.variant === "string" && site.variant ? `${template}/${site.variant}` : "";
  if (variant && Object.hasOwn(THEME_FIRST, variant)) return THEME_FIRST[variant];
  return Object.hasOwn(THEME_FIRST, template) ? THEME_FIRST[template] : [];
}

/** At most one function Alina suggests: from the visitor's click on the action question, never ticked. */
export function alinaSuggestedFunction(answers: ReadonlyArray<AlinaPlanAnswer>): AlinaFunctionId | undefined {
  const action = answers.find((answer) => answer.questionId === "action")?.choiceId;
  return action && Object.hasOwn(ACTION_FUNCTION, action) ? ACTION_FUNCTION[action] : undefined;
}

/**
 * The cube's function row: every function, ordered by the theme, with the
 * suggestion (if any) first. Nothing is ticked here; the page keeps the ticks.
 */
export function alinaFunctionRow(
  site: AlinaPlanSite,
  answers: ReadonlyArray<AlinaPlanAnswer> = [],
): Array<AlinaFunction & { suggested: boolean }> {
  const suggested = alinaSuggestedFunction(answers);
  const first = [...(suggested ? [suggested] : []), ...firstFor(site)];
  const order = [...new Set<string>([...first, ...ALINA_FUNCTION_IDS])];
  return order.map((id) => {
    const item = FUNCTIONS.find((entry) => entry.id === id)!;
    return { ...item, suggested: item.id === suggested };
  });
}

/**
 * The visitor's ticks as the server accepts them: only the list's own ids, in
 * the base order, each once. Anything else is dropped without an error, so a
 * forged or stale id never reaches the build.
 */
export function normalizeAlinaFunctions(chosen: unknown): AlinaFunctionId[] {
  if (!Array.isArray(chosen)) return [];
  const picked = new Set(chosen.filter((id): id is string => typeof id === "string" && KNOWN.has(id)));
  return FUNCTIONS.filter((item) => picked.has(item.id)).map((item) => item.id);
}

/** The Byggblock panel's own word for when the real function is built. */
export function alinaFunctionBadge(item: Pick<AlinaFunction, "parked">): string {
  return describeF3Requirement(item.parked).label;
}

export const ALINA_FUNCTIONS_HEADING = "Funktioner (valfritt)";
export const ALINA_FUNCTION_SUGGESTED = "Alina föreslår";
export const ALINA_FUNCTIONS_NOTE =
  "Första bygget gör designen. En funktion som kräver integrationsbygge visas som demo och byggs på riktigt när ni trycker «Bygg integrationer» i byggaren.";
