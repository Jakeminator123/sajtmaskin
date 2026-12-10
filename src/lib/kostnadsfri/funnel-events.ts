/**
 * Trattloggen för direktlänken (2026-12-08): vokabulären för raderna i
 * `kostnadsfri_funnel_events`. Kompletterar stegen i `page_views`
 * (`KOSTNADSFRI_STEP_EVENTS` i analytics-paths.ts), som ligger kvar orörda och
 * är serverns sanning för `alina`, frågorna vid bygget, `bygge` och `byggstart`.
 *
 * Tre källor:
 * - servern: `klick` när `GET /q/<token>` löser en giltig token;
 * - förslagssidan med mejlets korta länk (27 tecken), via
 *   `POST /api/kostnadsfri/<slug>/steg`;
 * - byggaren med inbjudans osparade kampanjkonto, via `POST /api/kostnadsfri/steg`.
 *
 * Mejl-id:t sätts alltid av servern (ur token eller kampanjprojektets
 * aktiveringsmejl), aldrig ur något webbläsaren skickar. Klienthändelser kan
 * ändå upprepas eller blåsas upp av den som har länken: de är underlag för
 * statistik och får aldrig styra något. Inget här lagrar IP, user agent eller
 * e-post. Klientsäker: inga Node-importer.
 */
import { z } from "zod/v4";

/**
 * Raderna sparas i 730 dagar, två år (issue #2051, Jakob 2026-12-10). Det dagliga jobbet
 * `GET /api/kostnadsfri/funnel-retention` raderar äldre rader; inga aggregat
 * sparas, så adminens detaljtratt täcker högst de senaste 730 dagarna.
 */
export const KOSTNADSFRI_FUNNEL_RETENTION_DAYS = 730;

/** Bara servern skriver dessa. */
export const KOSTNADSFRI_SERVER_FUNNEL_EVENTS = ["klick"] as const;

/** Förslagssidan (mejlvägen). `value` anges i kommentaren när händelsen bär ett. */
export const KOSTNADSFRI_PAGE_FUNNEL_EVENTS = [
  "sidvisning", // sidan laddades och körde JavaScript, en gång per sidladdning
  "sidtid", // value: synlig tid på sidan i ms hittills under besöket (största värdet per besök gäller)
  "fraga1-visad",
  "fraga2-visad",
  "fraga3-visad",
  "fraga1-svar", // value: ms från att frågan visades till svaret
  "fraga2-svar",
  "fraga3-svar",
  "fraga1-hopp", // value: ms från att frågan visades till «Hoppa över»
  "fraga2-hopp",
  "fraga3-hopp",
  "alina-rost", // Alinas röst började spela
  "alina-rost-av", // besökaren stängde av rösten
  "alina-rost-fel", // rösten kunde inte spelas (tak, talserverfel)
  "alina-titta", // «Titta på utkastet först» mitt i frågorna
  "alina-tillbaka", // «Tillbaka till Alina»
  "bygg-klick", // value: ms från sidladdningen till trycket på Alinas byggknapp
  "bygg-fel", // byggaren kunde inte öppnas efter ett tryck
  "cta-byggaren", // «Öppna i byggaren» eller «Gör den till er egen»
  "cta-fortsatt", // «Fortsätt där ni slutade» / «Öppna sajten i byggaren» / «Fortsätt i byggaren»
  "cta-ladda-ned", // «Ladda ned»
  "cta-projekt", // «Gå till Projekt»
  "cta-titta-forst", // hälsningens «Titta först» / «Stäng»
  "visa-mobil", // växlade förslaget till mobilvy
] as const;

/**
 * Byggaren med inbjudans osparade kampanjkonto. Registreringen (rutan vid
 * Ladda ner, GitHub och Publicera) loggas av servern i `page_views`
 * (`/registrering-kampanj/*`, campaign-register-events.ts), inte här.
 */
export const KOSTNADSFRI_BUILDER_FUNNEL_EVENTS = [
  "byggare-visad", // byggaren laddades, en gång per sidladdning
  "byggare-tid", // value: synlig tid i byggaren i ms hittills under besöket (största värdet per besök gäller)
] as const;

export const KOSTNADSFRI_FUNNEL_EVENTS = [
  ...KOSTNADSFRI_SERVER_FUNNEL_EVENTS,
  ...KOSTNADSFRI_PAGE_FUNNEL_EVENTS,
  ...KOSTNADSFRI_BUILDER_FUNNEL_EVENTS,
] as const;

export type KostnadsfriServerFunnelEvent = (typeof KOSTNADSFRI_SERVER_FUNNEL_EVENTS)[number];
export type KostnadsfriPageFunnelEvent = (typeof KOSTNADSFRI_PAGE_FUNNEL_EVENTS)[number];
export type KostnadsfriBuilderFunnelEvent = (typeof KOSTNADSFRI_BUILDER_FUNNEL_EVENTS)[number];
export type KostnadsfriFunnelEvent = (typeof KOSTNADSFRI_FUNNEL_EVENTS)[number];

const FUNNEL_EVENT_SET: ReadonlySet<string> = new Set(KOSTNADSFRI_FUNNEL_EVENTS);

export function isKostnadsfriFunnelEvent(value: unknown): value is KostnadsfriFunnelEvent {
  return typeof value === "string" && FUNNEL_EVENT_SET.has(value);
}

/** Händelser vars `value` är en tid i ms. Övriga sparas utan värde. */
const TIMED_EVENTS: ReadonlySet<KostnadsfriFunnelEvent> = new Set([
  "sidtid",
  "fraga1-svar", "fraga2-svar", "fraga3-svar",
  "fraga1-hopp", "fraga2-hopp", "fraga3-hopp",
  "bygg-klick",
  "byggare-tid",
]);

/** Längsta tid som sparas (6 h). Längre tider är en flik som stått öppen, inte engagemang. */
export const KOSTNADSFRI_FUNNEL_MAX_MS = 6 * 60 * 60 * 1000;

/** Värdet som sparas: heltal ms för tidshändelser (klippt till taket), annars null. */
export function funnelEventValue(event: KostnadsfriFunnelEvent, value: unknown): number | null {
  if (!TIMED_EVENTS.has(event)) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.round(value), KOSTNADSFRI_FUNNEL_MAX_MS);
}

/** Besöks-id: 32 gemena hextecken, slumpat per sidladdning och bara i minnet. */
export const FUNNEL_VISIT_ID_RE = /^[a-f0-9]{32}$/;

/** Högst så många händelser per anrop. Sidan skickar i små omgångar. */
export const KOSTNADSFRI_FUNNEL_BATCH_MAX = 20;

function eventBatchSchema<const T extends readonly [string, ...string[]]>(events: T) {
  return z.object({
    visitId: z.string().regex(FUNNEL_VISIT_ID_RE),
    events: z
      .array(z.object({ event: z.enum(events), value: z.number().nonnegative().optional() }))
      .min(1)
      .max(KOSTNADSFRI_FUNNEL_BATCH_MAX),
  });
}

/** Kroppen till `POST /api/kostnadsfri/<slug>/steg`. */
export const pageFunnelBatchSchema = eventBatchSchema(KOSTNADSFRI_PAGE_FUNNEL_EVENTS);
/** Kroppen till `POST /api/kostnadsfri/steg` (byggaren). */
export const builderFunnelBatchSchema = eventBatchSchema(KOSTNADSFRI_BUILDER_FUNNEL_EVENTS);

export type KostnadsfriFunnelBatch<E extends KostnadsfriFunnelEvent = KostnadsfriFunnelEvent> = {
  visitId: string;
  events: Array<{ event: E; value?: number }>;
};

export type KostnadsfriFunnelEnv = "production" | "preview" | "development";

/** Miljön som skrev raden, ur Vercels `VERCEL_ENV`. Lokalt och okänt blir `development`. */
export function kostnadsfriFunnelEnv(vercelEnv: string | undefined): KostnadsfriFunnelEnv {
  return vercelEnv === "production" || vercelEnv === "preview" ? vercelEnv : "development";
}

/** `fraga2-svar` → 2. Null för andra händelser. */
export function funnelQuestionPosition(event: string): 1 | 2 | 3 | null {
  const match = /^fraga([123])-(?:visad|svar|hopp)$/.exec(event);
  return match ? (Number(match[1]) as 1 | 2 | 3) : null;
}
