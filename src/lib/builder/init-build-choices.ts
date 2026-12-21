/**
 * Byggval — init controls in the preview panel's welcome state.
 *
 * All wiring is structured (2026-07-31, ägarbeslut: no prompt-text injection
 * into the chat input). Every choice has a real receiver:
 *
 * - Hemsida/App → `meta.buildIntent`, and it filters which site types are shown.
 * - Site type → `meta.scaffoldMode: "manual"` + `meta.scaffoldId`
 *   (manual scaffold selection in orchestrate).
 * - Page count → `meta.pageCountHint` — `buildRoutePlan` prefers it over the
 *   prompt-text regex (`detectExplicitPageCount`) and caps it at
 *   `MAX_ROUTES_PER_GENERATION`.
 * - Style → `meta.styleChoiceHint`, resolved server-side ahead of the preliminary
 *   init `variantHintId`; plus `meta.styleKeywordsHint` for the pairs the map
 *   leaves unmapped.
 * - Tone → `meta.toneKeywordsHint` into variant matching, plus a Swedish copy
 *   directive.
 * - Color mode → `meta.colorModeHint` (picks the color cluster's light/dark
 *   palette) and `meta.styleKeywordsHint`.
 * - Complexity → `meta.complexityHint` into `deriveBuildSpec` (`complex`
 *   floors qualityTarget at premium + heavy context-bias; `simple` biases
 *   context lighter) AND a Swedish section-count directive (below).
 * - Complexity / color mode / tone → Swedish LLM directives appended to the
 *   custom-instructions channel (`body.system` → `customInstructions` →
 *   dynamic context) — structured, never touches the visible chat input.
 *
 * The Färg control is NOT part of this module — it reuses the existing
 * `designTheme`/`themeColors` shell state, which follow-ups also carry.
 */

import { z } from "zod";
import { PREVIEW_BACKDROP_VIDEO_SOURCES } from "./preview-backdrop-media";
import { SCAFFOLD_CLIENT_LIST } from "@/lib/gen/scaffolds/scaffold-client-list.generated";
import { DEFAULT_FIRST_BUILD_PAGE_COUNT } from "@/lib/gen/route-plan/page-ceiling";

/**
 * Hemsida vs App. Maps onto the existing `BuildIntent` (`website` | `app`), which
 * the engine has always had but no builder control ever exposed — it was decided
 * by which landing entry the user came through, plus an auto-promotion when the
 * scaffold matcher landed on a dashboard.
 *
 * `template` is deliberately absent: that intent belongs to the gallery import
 * path, not to a freeform build.
 */
export type BuildTargetChoice = "auto" | "website" | "app";

export type SiteTypeChoice =
  | "auto"
  | "starter"
  | "landing"
  | "saas"
  | "portfolio"
  | "blog"
  | "shop"
  | "dashboard"
  | "appshell"
  | "auth";

export type ComplexityChoice = "auto" | "simple" | "medium" | "complex";

export type StyleChoice =
  | "auto"
  | "warm"
  | "corporate"
  | "bold"
  | "editorial"
  | "minimal";

/**
 * Swedish labels for the style choices (UX-06). The wire values never change:
 * `styleChoiceHint` and the keyword hints below go by the value, never the label.
 */
export const STYLE_CHOICE_LABELS: Record<Exclude<StyleChoice, "auto">, string> = {
  warm: "Varm & lokal",
  corporate: "Affärsmässig",
  bold: "Uttrycksfull",
  editorial: "Redaktionell",
  minimal: "Minimalistisk",
};

export type ColorModeChoice = "auto" | "light" | "dark";

export type ToneChoice = "auto" | "professional" | "warm" | "playful";

/** The optional hero override uses a durable source URL, never a preview blob. */
export const initHeroChoiceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({
    kind: z.enum(["image", "video"]),
    placement: z.enum(["before-title", "after-title"]),
    url: z.string().max(2048).url().refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !/[\s<>"`\\]/u.test(value);
      } catch {
        return false;
      }
    }),
  }),
]);
export type InitHeroChoice = z.infer<typeof initHeroChoiceSchema>;

export type HeroVersionRef = { versionId: string; filesRevision: string };
export type ConfirmedHeroOrder = { source: HeroVersionRef; base: HeroVersionRef; choice: InitHeroChoice };

export const initRegistryIdSchema = z.string().max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
/** Most dossier ids one set of build choices carries (the init start's function limit). */
export const MAX_INIT_DOSSIER_IDS = 64;
export const initDossierIdsSchema = z.array(initRegistryIdSchema).max(MAX_INIT_DOSSIER_IDS);
/** A template id from the Blob manifest (`template-blob-manifest.json`), e.g. `XOMN4texeRO`. */
export const initTemplateIdSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

/** Exact current selections take precedence when a stale order also excludes one. */
export function normalizeInitDossierExclusions<T extends { dossierIds?: string[]; excludedDossierIds?: string[] }>(
  choices: T,
): Omit<T, "excludedDossierIds"> & { excludedDossierIds?: string[] } {
  if (!choices.excludedDossierIds) return choices;
  const { excludedDossierIds, ...rest } = choices;
  const selected = new Set(choices.dossierIds);
  const excluded = [...new Set(excludedDossierIds)].filter((id) => !selected.has(id)).sort();
  return { ...rest, ...(excluded.length ? { excludedDossierIds: excluded } : {}) };
}

export function describeInitPrimaryAction(choices?: Pick<InitBuildChoices, "dossierIds" | "primaryDossierId"> | null) {
  const id = choices?.primaryDossierId;
  if (!id || !choices?.dossierIds?.includes(id)) return "";
  return "Link the main call to action in the homepage hero to the visitor-facing section or page for " + id + ".";
}

export function readInitHeroChoice(value: unknown): InitHeroChoice | undefined {
  return initHeroChoiceSchema.safeParse(value).data;
}

export function describeInitHero(choice: InitHeroChoice): string {
  if (choice.kind === "none") {
    return "Mark the homepage hero wrapper with data-sajtmaskin-hero and keep it text-only. Display no image or video in the hero, including background media.";
  }
  const element = choice.kind === "video" ? "native <video> with a playable source" : "image";
  const position = choice.placement === "before-title" ? "before" : "after";
  return [
    "Mark the homepage hero wrapper with data-sajtmaskin-hero and its chosen media element with data-sajtmaskin-hero-media.",
    `Place the chosen ${element} ${position} the main heading within the homepage hero, in both visible and document order.`,
    "Keep the title block and the media block as siblings in one vertical column at every breakpoint, including wide desktop.",
    ...(choice.kind === "image" ? [
      "Use a separate <figure data-stock-photo-frame> for the chosen image. Below 768px preserve its intrinsic aspect ratio, full width and auto height. Never force a landscape photo into a portrait frame or use it as a cropped background.",
    ] : []),
    choice.placement === "before-title"
      ? "The bottom edge of the media must be above the top edge of the H1."
      : "The top edge of the media must be below the bottom edge of the H1.",
    ...(choice.kind === "video" ? ["Show native controls so the visitor can play the selected video."] : []),
    ...(choice.kind === "video" && PREVIEW_BACKDROP_VIDEO_SOURCES.some(({ src }) => src === choice.url)
      ? ["This is Sajtmaskin's sample film about its platform. If you add a caption, identify it as a demonstration film in the site's language."]
      : []),
    `Use this exact media URL: ${choice.url}`,
  ].join(" ");
}

export interface InitBuildChoices {
  hero?: InitHeroChoice;
  variantId?: string;
  /**
   * The inspiration card the customer clicked. It belongs to `variantId`, so it
   * is sent only together with it; the server accepts it only when it is one of
   * that variant's allowed templates (`resolveTemplateForGeneration`).
   */
  inspirationTemplateId?: string;
  dossierIds?: string[];
  excludedDossierIds?: string[];
  primaryDossierId?: string;
  /** Hemsida eller App — narrows which site types are offered. */
  buildTarget: BuildTargetChoice;
  siteType: SiteTypeChoice;
  /** 0 = auto (no preference), otherwise 1–MAX_PAGE_COUNT_CHOICE. */
  pageCount: number;
  complexity: ComplexityChoice;
  style: StyleChoice;
  colorMode: ColorModeChoice;
  /** Copy/voice tone for the generated texts. */
  tone: ToneChoice;
}

export const DEFAULT_INIT_BUILD_CHOICES: InitBuildChoices = {
  buildTarget: "auto",
  siteType: "auto",
  pageCount: 0,
  complexity: "auto",
  style: "auto",
  colorMode: "auto",
  tone: "auto",
};

/**
 * Max page count the control offers. Deliberately 3 (ägarbeslut 2026-07-31):
 * larger initial builds spread the token budget thin and lower per-page
 * quality. The route plan uses a per-round ceiling of 4 level-1/2 pages
 * (2026-08-14) and keeps pages the user named in the prompt and required
 * scaffold companions; an absolute brake of 8 still caps a long name-list.
 */
export const MAX_PAGE_COUNT_CHOICE = 3;

/**
 * Help text under «Antal sidor» when Auto is chosen (BEVIS-F1). Read from
 * `DEFAULT_FIRST_BUILD_PAGE_COUNT`, so it follows the first build's default
 * (`page-ceiling.ts`): apps and the pages a shop or login needs are outside it.
 */
export function autoPageCountHelpText(defaultPageCount = DEFAULT_FIRST_BUILD_PAGE_COUNT): string {
  const pages = defaultPageCount === 1 ? "en sida" : `${defaultPageCount} sidor`;
  return `Auto: en hemsida börjar med ${pages}. Övriga ämnen blir avsnitt på startsidan och kan bli egna sidor senare. ` +
    "Sidor som en butik eller inloggning kräver läggs till. För en app väljer AI antalet.";
}

/** Scaffold ids per site-type choice (must resolve in the scaffold registry). */
export const SITE_TYPE_SCAFFOLD_IDS: Record<Exclude<SiteTypeChoice, "auto">, string> = {
  starter: "base-nextjs",
  landing: "landing-page",
  saas: "saas-landing",
  portfolio: "portfolio",
  blog: "blog",
  shop: "ecommerce",
  dashboard: "dashboard",
  appshell: "app-shell",
  auth: "auth-pages",
};

/**
 * Whether a site type can be built for the chosen target.
 *
 * The allow-list lives on the scaffold manifests and is generated into
 * `SCAFFOLD_CLIENT_LIST` (byte- and parity-gated) so this stays client-safe.
 * Offering Dashboard under "Hemsida" would be a dead end: the
 * matcher's app branch and the embedding guards both refuse that combination.
 */
export function isSiteTypeAllowedForTarget(
  siteType: SiteTypeChoice,
  target: BuildTargetChoice,
): boolean {
  if (siteType === "auto") return true;
  // Anything other than a real target means "no preference expressed", so nothing
  // is filtered. Checking for `"auto"` alone would let a missing value fall into
  // the allow-list lookup below and hide every chip.
  if (target !== "website" && target !== "app") return true;
  const scaffoldId = SITE_TYPE_SCAFFOLD_IDS[siteType];
  const entry = SCAFFOLD_CLIENT_LIST.find((scaffold) => scaffold.id === scaffoldId);
  return entry ? entry.allowedBuildIntents.includes(target) : false;
}

// English tokens matching variant `keywords` in config/scaffold-variants/**
// (pickScaffoldVariant compares style keywords against variant keywords).
const STYLE_KEYWORD_HINTS: Record<Exclude<StyleChoice, "auto">, string[]> = {
  warm: ["warm", "lokal", "community", "friendly"],
  corporate: ["corporate", "professional", "b2b", "trust"],
  bold: ["bold", "startup", "launch", "momentum"],
  editorial: ["editorial", "elegant", "magazine", "premium"],
  // Obs: inte "clean" — den boostar ljus-taggade varianter och skulle kunna
  // trumfa ett mörkt färgläge (samma skäl som "ren" ströks ur promptspåret).
  minimal: ["minimal", "typography", "studio", "white-space"],
};

// "dark mode"/"light mode" feed both the embedding text and the keyword
// scorer (variant keyword "dark" word-boundary-matches inside "dark mode").
const COLOR_MODE_KEYWORD_HINTS: Record<Exclude<ColorModeChoice, "auto">, string[]> = {
  light: ["light mode"],
  dark: ["dark mode"],
};

// English tokens matching variant `keywords`, same channel as the style hints.
// Tone used to reach the model ONLY as a Swedish sentence in custom instructions,
// which meant it never touched variant matching at all — the scorer reads
// `toneKeywords`, and nothing filled them unless a Deep Brief ran.
const TONE_KEYWORD_HINTS: Record<Exclude<ToneChoice, "auto">, string[]> = {
  professional: ["professional", "trust", "corporate"],
  warm: ["warm", "friendly", "community"],
  playful: ["playful", "bold", "energetic"],
};

export interface InitBuildChoicesMeta {
  heroChoice?: InitHeroChoice;
  variantId?: string;
  /** Only with `variantId`; see `InitBuildChoices.inspirationTemplateId`. */
  inspirationTemplateId?: string;
  dossierIds?: string[];
  excludedDossierIds?: string[];
  primaryDossierId?: string;
  scaffoldId?: string;
  /** Byggval Hemsida/App → `BuildIntent`. Overrides the entry-derived intent. */
  buildIntent?: "website" | "app";
  /**
   * Marks the intent above as a user decision, not an inherited default. Without
   * it an explicit "Hemsida" could still be promoted to `app` by the auto-matcher
   * landing on a dashboard.
   */
  buildIntentExplicit?: true;
  pageCountHint?: number;
  styleKeywordsHint?: string[];
  /**
   * The raw style choice, resolved server-side to a concrete variant id once the
   * scaffold is known. Sent alongside `styleKeywordsHint` rather than replacing
   * it: the keywords still steer the brief and any scaffold/style pair the map
   * deliberately leaves unmapped.
   */
  styleChoiceHint?: Exclude<StyleChoice, "auto">;
  toneKeywordsHint?: string[];
  /** Ljust/mörkt, needed server-side to pick the color cluster's palette. */
  colorModeHint?: "light" | "dark";
  /** Mirrors `BuildSpecComplexityHint` on the server. */
  complexityHint?: "simple" | "medium" | "complex";
}

/** Read the exact atlas picks on either side of the create request. */
export function readInitCompositionChoices(value: unknown): Pick<InitBuildChoicesMeta, "heroChoice" | "variantId" | "inspirationTemplateId" | "dossierIds" | "excludedDossierIds" | "primaryDossierId"> {
  if (!value || typeof value !== "object") return {};
  const fields = value as Record<string, unknown>;
  const heroChoice = readInitHeroChoice(fields.heroChoice);
  const variantId = initRegistryIdSchema.safeParse(fields.variantId).data;
  // A card belongs to one variant; without the variant it is not an order.
  const inspirationTemplateId = variantId ? initTemplateIdSchema.safeParse(fields.inspirationTemplateId).data : undefined;
  const dossierIds = initDossierIdsSchema.safeParse(fields.dossierIds).data;
  const excludedDossierIds = initDossierIdsSchema.safeParse(fields.excludedDossierIds).data;
  return normalizeInitDossierExclusions({
    ...(excludedDossierIds && { excludedDossierIds }),
    ...(heroChoice && { heroChoice }),
    ...(variantId && { variantId }),
    ...(inspirationTemplateId && { inspirationTemplateId }),
    ...(dossierIds?.length && { dossierIds: [...new Set(dossierIds)] }),
    ...(typeof fields.primaryDossierId === "string" && dossierIds?.includes(fields.primaryDossierId) &&
      { primaryDossierId: fields.primaryDossierId }),
  });
}

/** Structured request-meta signals for the current choices ({} when all auto). */
export function buildInitBuildChoicesMeta(choices: InitBuildChoices): InitBuildChoicesMeta {
  const meta: InitBuildChoicesMeta = readInitCompositionChoices({
    heroChoice: choices.hero, variantId: choices.variantId, inspirationTemplateId: choices.inspirationTemplateId,
    dossierIds: choices.dossierIds,
    primaryDossierId: choices.primaryDossierId, excludedDossierIds: choices.excludedDossierIds,
  });
  // An explicit site type that contradicts the target is dropped rather than
  // sent. The UI hides those chips, so this only fires for a choices object the
  // panel did not produce — but shipping the contradiction would put an app-only
  // scaffold behind a website intent, which `allowedBuildIntents` forbids.
  if (
    choices.siteType !== "auto" &&
    isSiteTypeAllowedForTarget(choices.siteType, choices.buildTarget)
  ) {
    meta.scaffoldId = SITE_TYPE_SCAFFOLD_IDS[choices.siteType];
  }
  // Positive check, not `!== "auto"`. A partial `InitBuildChoices` with no
  // `buildTarget` also fails a negative check, which would set the explicit flag
  // with no intent to go with it — `useCreateChat` would then send the
  // landing-derived intent marked as a user decision, suppressing promotion and
  // rejecting app scaffolds on a choice nobody made.
  if (choices.buildTarget === "website" || choices.buildTarget === "app") {
    meta.buildIntent = choices.buildTarget;
    meta.buildIntentExplicit = true;
  }
  if (choices.pageCount >= 1) {
    meta.pageCountHint = Math.min(Math.trunc(choices.pageCount), MAX_PAGE_COUNT_CHOICE);
  }
  const styleKeywords = [
    ...(choices.style !== "auto" ? STYLE_KEYWORD_HINTS[choices.style] : []),
    ...(choices.colorMode !== "auto" ? COLOR_MODE_KEYWORD_HINTS[choices.colorMode] : []),
  ];
  if (styleKeywords.length > 0) {
    meta.styleKeywordsHint = styleKeywords;
  }
  if (choices.style !== "auto") {
    meta.styleChoiceHint = choices.style;
  }
  if (choices.tone !== "auto") {
    meta.toneKeywordsHint = TONE_KEYWORD_HINTS[choices.tone];
  }
  if (choices.colorMode !== "auto") {
    meta.colorModeHint = choices.colorMode;
  }
  if (choices.complexity !== "auto") {
    meta.complexityHint = choices.complexity;
  }
  return meta;
}

const COMPLEXITY_DIRECTIVES: Record<Exclude<ComplexityChoice, "auto">, string> = {
  simple: "Håll sajten enkel och avskalad med få sektioner per sida.",
  medium: "Lagom detaljnivå med några genomarbetade sektioner per sida.",
  complex: "Gör sajten innehållsrik och detaljerad med många genomarbetade sektioner.",
};

const COLOR_MODE_DIRECTIVES: Record<Exclude<ColorModeChoice, "auto">, string> = {
  light: "Använd ett ljust färgtema.",
  dark: "Använd ett mörkt färgtema.",
};

const TONE_DIRECTIVES: Record<Exclude<ToneChoice, "auto">, string> = {
  professional: "Ton i texterna: professionell och saklig.",
  warm: "Ton i texterna: varm och personlig.",
  playful: "Ton i texterna: lekfull och energisk.",
};

/**
 * Swedish LLM directives complementing the structured signals: complexity
 * carries the section-count language the LLM needs (BuildSpec only carries
 * budgets/quality), color mode and tone lack pipeline fields entirely.
 * Appended to the custom-instructions channel by `useCreateChat` — never
 * written into the visible chat input. Returns "" when none is active.
 */
export function buildInitBuildChoicesInstructions(choices: InitBuildChoices): string {
  const directives: string[] = [];
  if (choices.complexity !== "auto") {
    directives.push(COMPLEXITY_DIRECTIVES[choices.complexity]);
  }
  if (choices.colorMode !== "auto") {
    directives.push(COLOR_MODE_DIRECTIVES[choices.colorMode]);
  }
  if (choices.tone !== "auto") {
    directives.push(TONE_DIRECTIVES[choices.tone]);
  }
  return directives.join(" ");
}

/**
 * One edit of the customer's choices. A new site type or style drops the
 * variant, and an inspiration card never outlives the variant it was picked
 * under: when `variantId` changes or goes, the card goes too, unless the same
 * edit picks a new card. A full replacement (hydration, a restored draft) is
 * not an edit and keeps its own pair.
 */
export function editInitBuildChoices(current: InitBuildChoices, partial: Partial<InitBuildChoices>): InitBuildChoices {
  const next = { ...current, ...partial };
  if (next.siteType !== current.siteType || next.style !== current.style) delete next.variantId;
  const cardPicked = "inspirationTemplateId" in partial && next.inspirationTemplateId !== current.inspirationTemplateId;
  if (!next.variantId || (next.variantId !== current.variantId && !cardPicked) || !next.inspirationTemplateId) {
    delete next.inspirationTemplateId;
  }
  return next;
}

// ─────────────────────────────────────────────────────────────────────────
// Delad store (modul-singleton) — EN källa för aktuella val.
//
// Både panelen (skriver + initierar sin state härifrån) och `useCreateChat`
// (läser vid skapning, nollställer vid lyckad skapning) använder samma
// värde. Det gör att valen överlever att välkomstpanelen av-/ommonteras
// under en misslyckad skapning (panelen återfår dem vid remount), och att
// UI och skickade signaler aldrig kan desynka — tidigare event+ref-lösning
// hade båda felmoderna. Prenumeranter läser samma värde även efter handoff.
// ─────────────────────────────────────────────────────────────────────────

let currentInitBuildChoices: InitBuildChoices = DEFAULT_INIT_BUILD_CHOICES;
let customerChangedInitBuildChoices = false;
/** Set when the customer's own saved draft restored the choices on this page (SM-144). */
let draftRestoredInitBuildChoices = false;

export const storedInitBuildChoicesSchema = z.object({
  buildTarget: z.enum(["auto", "website", "app"]),
  siteType: z.enum(["auto", "starter", "landing", "saas", "portfolio", "blog", "shop", "dashboard", "appshell", "auth"]),
  pageCount: z.number().int().min(0).max(20),
  complexity: z.enum(["auto", "simple", "medium", "complex"]),
  style: z.enum(["auto", "warm", "corporate", "bold", "editorial", "minimal"]),
  colorMode: z.enum(["auto", "light", "dark"]),
  tone: z.enum(["auto", "professional", "warm", "playful"]),
  hero: initHeroChoiceSchema.optional(),
  variantId: initRegistryIdSchema.optional(),
  inspirationTemplateId: initTemplateIdSchema.optional(),
  dossierIds: initDossierIdsSchema.optional(),
  excludedDossierIds: initDossierIdsSchema.optional(),
  primaryDossierId: initRegistryIdSchema.optional(),
});

const listeners = new Set<() => void>();

export function subscribeInitBuildChoices(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getCurrentInitBuildChoices(): InitBuildChoices {
  return currentInitBuildChoices;
}

export function setCurrentInitBuildChoices(choices: InitBuildChoices, options?: { source: "hydration" }): void {
  if (options?.source !== "hydration") customerChangedInitBuildChoices = true;
  if (currentInitBuildChoices === choices) return;
  currentInitBuildChoices = choices;
  for (const listener of listeners) listener();
}

/** Tests: forget the page's project. */
export function resetInitBuildChoicesProjectForTests(): void {
  initBuildChoicesProjectId = null;
}

/** Called by useCreateChat after a successful create (choices consumed). */
export function resetInitBuildChoices(): void {
  setCurrentInitBuildChoices(DEFAULT_INIT_BUILD_CHOICES, { source: "hydration" });
  customerChangedInitBuildChoices = false;
  draftRestoredInitBuildChoices = false;
}

/** The project whose page the choices were made on (L5b PR M). */
let initBuildChoicesProjectId: string | null = null;

/**
 * The store is one per page, but its choices belong to one project: moving
 * from project A to project B resets them, so A's choices (and A's «the
 * customer changed them» flag) never reach B's first build or B's saved
 * build basis. The page's first project id only takes ownership, so choices
 * made before it arrives (a guest, a project still being created) stay. A
 * moment without a project (`null`) keeps the owner.
 */
export function bindInitBuildChoicesToProject(projectId: string | null): void {
  if (!projectId || projectId === initBuildChoicesProjectId) return;
  const previous = initBuildChoicesProjectId;
  initBuildChoicesProjectId = projectId;
  if (previous !== null) resetInitBuildChoices();
}

/**
 * The mail link's guided order hydrates its saved choices, unless the
 * customer's own draft already restored theirs after a reload or login
 * (SM-144): those started from the guided ones and add what the customer
 * changed. Returns whether the guided choices were applied.
 *
 * `projectId`, the order's project, then owns the choices (#2255 F-C): the
 * guided entry binds no project itself, so without it the next ordinary
 * project's first bind would only take ownership and keep the guided choices.
 * Also when the customer's restored draft wins: those choices are this order's too.
 */
export function hydrateGuidedInitBuildChoices(choices: InitBuildChoices, projectId?: string | null): boolean {
  if (projectId) initBuildChoicesProjectId = projectId;
  if (draftRestoredInitBuildChoices) return false;
  setCurrentInitBuildChoices(choices, { source: "hydration" });
  return true;
}

/**
 * The choices the customer made, or `undefined` while they are still the
 * defaults or a hydrated order's (SM-144). A saved draft carries only these, so
 * a default is never stored as if the customer had chosen it.
 */
export function getCustomerInitBuildChoices(): InitBuildChoices | undefined {
  return customerChangedInitBuildChoices ? currentInitBuildChoices : undefined;
}

/**
 * Restore a submitted order after reload; an explicit customer choice always wins.
 * `asCustomerChoice` (SM-144): the choices come from the customer's own saved
 * draft, so they stay the customer's and are saved again if the draft is.
 */
export function restoreSubmittedInitBuildChoices(
  value: unknown,
  options?: { asCustomerChoice?: boolean },
): boolean {
  if (customerChangedInitBuildChoices) return false;
  const parsed = storedInitBuildChoicesSchema.safeParse(value);
  if (!parsed.success) return false;
  setCurrentInitBuildChoices(parsed.data, options?.asCustomerChoice ? undefined : { source: "hydration" });
  if (options?.asCustomerChoice) draftRestoredInitBuildChoices = true;
  return true;
}
