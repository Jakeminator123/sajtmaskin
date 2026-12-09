import type { SafeHtml } from "./html";

/**
 * Kontraktet för ett branschtema i snabbförslaget. Ett tema är en fil i
 * `themes/<id>.ts` och en rad i `registry.ts`. Allt temat ritar är ren HTML
 * och CSS: inga skript, inga externa resurser, inga style-attribut, inga
 * HTML-kommentarer och bara attribut som fungerar oförändrade i JSX
 * (`class`, `id`, `href="#…"`, `aria-*` med text, `role`, `open`).
 * `contract.test.ts` kontrollerar varje tema i registret.
 */

export type QuickStep = { readonly title: string; readonly description: string };
export type QuickSteps = readonly [QuickStep, QuickStep, QuickStep];

/** papper, bläck, dämpad text, linje, djup yta, accent, ljus accent */
export type QuickPalette = readonly [string, string, string, string, string, string, string];

/** Ett systemtypsnitt och vikten det ser rätt ut i. Sidans CSP stoppar webbtypsnitt. */
export type QuickFont = { readonly family: string; readonly weight: number };

export type QuickOffering = { readonly title: string; readonly description: string };

/**
 * En undertyp inom temat, till exempel taxi inom transport. Väljs när förslaget
 * förbereds och sparas som `variant` i förslaget, så samma företag alltid får
 * samma undertyp. Byt aldrig namn på ett id som har använts: ett okänt id
 * visas som temats grundutförande.
 */
export type QuickThemeVariant = {
  /** a–z, 0–9 och bindestreck, högst 32 tecken. */
  readonly id: string;
  /** Testas mot «branschetikett + verksamhetstext» i gemener (med å, ä, ö). */
  readonly match: RegExp;
  /** Ersätter temats rubriker när rubriken väljs. `{namn}` byts mot namnet. */
  readonly headings?: readonly string[];
  readonly lead?: string;
  readonly steps?: QuickSteps;
  readonly stepsHeading?: string;
};

/** Det rendraren vet om förslaget. All text är oescapad: använd `html`. */
export type ThemedRenderContext = Readonly<{
  themeId: string;
  /** Undertypens id när förslaget har en känd undertyp. */
  variant?: string;
  /** `look % 3`: 0 delad hjälte, 1 mörk hjälte, 2 bred hjälte med band. */
  layout: 0 | 1 | 2;
  /** `floor(look / 3)`: temats första eller andra färgställning. */
  palette: 0 | 1;
  look: number;
  companyName: string;
  /** Namnet utan «AB», med versalnamn omskrivna för rubriker. */
  brand: string;
  /** Monogrammet, 1–4 tecken. */
  mark: string;
  heading: string;
  introduction: string;
  about: string;
  /** Visad bransch, till exempel «Snickeri & inredning». */
  category: string;
  /** Branschen för löptext: «snickeri och inredning». */
  field: string;
  place?: string;
  founded?: string;
  orgNumber?: string;
  /** Utbudet som det visas, med temats korta stödrad när beskrivning saknas. */
  offerings: readonly QuickOffering[];
  /** Titlar på högst 34 tecken, i ordning. Bra för hjältebild och listor. */
  shortTitles: readonly string[];
}>;

export type QuickFeaturePlacement = "after-offer" | "after-steps" | "after-about";

/**
 * En egen sektion. Rendraren lägger den i
 * `<section class="feature f-<id>" aria-labelledby="feature-<id>">` med
 * rubrik och eyebrow; `body` är innehållet under rubriken.
 */
export type QuickFeature = {
  /** a–z, 0–9 och bindestreck. Blir klassen `f-<id>` och rubrikens id `feature-<id>`. */
  readonly id: string;
  readonly placement: QuickFeaturePlacement;
  readonly eyebrow: string;
  readonly title: string;
  readonly body: SafeHtml;
};

export type QuickThemeSlots = {
  /** Innehållet i `<div class="art" aria-hidden="true">` i hjälten. Standard: monogram, korta titlar och ort. */
  readonly heroArt?: (ctx: ThemedRenderContext) => SafeHtml;
  /** `<li>`-raderna i `<ol class="cards n<antal>">`. Standard: titel och stödrad. */
  readonly cards?: (ctx: ThemedRenderContext) => SafeHtml;
  /** Högst två egna sektioner; fler visas inte. */
  readonly features?: (ctx: ThemedRenderContext) => readonly QuickFeature[];
  /** `true` döljer sektionen «Så går det till», till exempel när en egen sektion ersätter den. */
  readonly hideSteps?: (ctx: ThemedRenderContext) => boolean;
};

export type QuickThemeDefinition<Id extends string = string> = {
  readonly id: Id;
  /** Regel mot branschetiketten i gemener utan diakritiska tecken. Registrets ordning avgör. */
  readonly match?: RegExp;
  /** Kategori när branschetiketten saknas eller inte går att visa. */
  readonly label: string;
  /** Menyns och sektionens namn för utbudet. */
  readonly nav: string;
  readonly section: string;
  readonly action: string;
  /** Två rubriker. `{namn}` byts mot företagets namn. */
  readonly headings: readonly [string, string];
  /** Avslutar ingressen när verksamheten inte går att läsa, «med … i fokus». */
  readonly lead: string;
  readonly steps: QuickSteps;
  /** Rubriken över stegen. */
  readonly stepsHeading: string;
  readonly palettes: readonly [QuickPalette, QuickPalette];
  readonly display: QuickFont;
  /** Rubriker i versaler. */
  readonly upper?: boolean;
  /** Bakgrundsmönster i hjältebilden, bara CSS-gradienter. `var(--tint)` är accentens ton. */
  readonly pattern: string;
  /**
   * Korta, neutrala stödrader för kort utan beskrivning: [mönster mot titeln i gemener, text].
   * Texten beskriver arbetets art, aldrig fakta om företaget.
   */
  readonly cardHints?: ReadonlyArray<readonly [RegExp, string]>;
  readonly variants?: readonly QuickThemeVariant[];
  /** Temats egen CSS, efter grundstilen. Varje selektor börjar med `.t-<id>`, keyframes heter `<id>-…`. */
  readonly css?: string;
  readonly slots?: QuickThemeSlots;
};

/**
 * Klassen på ett tjänstekort som bara har en rubrik. I ett rutnät av fristående
 * kort blir kortet så högt som sin rubrik, i stället för att sträckas till radens
 * högsta kort och lämna en tom yta (`quick-site-themed-styles.ts`). Ingen text
 * hittas på för att fylla det. Teman med egna `cards` sätter den själva.
 */
export const QUICK_BARE_CARD = "bare";

/** Håller temats id som literal typ, så registret kan härleda `QuickThemeId`. */
export function defineQuickTheme<const Id extends string>(theme: QuickThemeDefinition<Id>): QuickThemeDefinition<Id> {
  return theme;
}
