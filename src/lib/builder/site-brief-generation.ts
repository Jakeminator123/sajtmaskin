/**
 * Shared Deep Brief (structured site brief) generation for `/api/ai/brief`
 * and server-side auto-brief in create-chat streams.
 */
import {
    getBriefingEnvKeysFromManifest,
    getInterpretationMode,
    getPerTierBriefingFromManifest,
    type BuildProfileId,
} from "@/lib/ai-models/load-manifest";
import { workloadOpenAIServiceTierOption } from "@/lib/ai-models/workload-reasoning";
import {
    attachBriefReasoningSummary,
    extractGenerateObjectReasoning,
    openaiBriefReasoningProviderOptions,
    supportsOpenAIReasoningSummary,
} from "@/lib/builder/deep-brief-visibility";
import { createDirectModel, getTemperatureConfig } from "@/lib/builder/direct-model";
import { DOMAIN_PROFILES } from "@/lib/builder/domain-inference";
import {
    isAnthropicAssistModel,
    isOpenAIAssistModel,
    isPromptAssistModelAllowed,
    normalizeAssistModel,
    resolvePromptAssistProvider,
} from "@/lib/builder/prompt-assist";
import { normalizeInitDossierExclusions, initHeroChoiceSchema, initRegistryIdSchema, initDossierIdsSchema } from "./init-build-choices";
import { MAX_AI_BRIEF_PROMPT_CHARS } from "@/lib/builder/prompt-limits";
import {
    ASSIST_MAX_OUTPUT_TOKENS,
    AUTO_BRIEF_MODEL_ANTHROPIC,
    AUTO_BRIEF_MODEL_OPENAI,
    BRIEF_MODEL,
    BRIEF_MAX_OUTPUT_TOKENS,
} from "@/lib/gen/defaults";
import { devLogAppend } from "@/lib/logging/dev-log";
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { debugLog } from "@/lib/utils/debug";
import type { OpenAIReasoningEffort } from "@/lib/models/openai-capabilities";
import type { InterpretationFailure } from "@/lib/gen/orchestrate/types";
import { generateObject } from "ai";
import {
  buildCustomerIntentGuidance,
  customerIntentOutputSchema,
  customerIntentSchema,
  customerIntentV2OutputSchema,
  readCustomerIntentForPrompt,
  readCustomerIntentPerClaim,
  type CustomerIntent,
} from "./customer-intent";
import { formatSiteCapabilitiesNow } from "./customer-intent-capabilities";
import {
  briefStarterCacheKey,
  briefStarterPlacement,
  briefStarterSchema,
  formatStarterCatalogForBrief,
} from "@/lib/gen/scaffolds/starter";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  COMPOSITION_OPTIONS_GUIDANCE,
  compositionOptionsOutputSchema,
  compositionOptionsSchema,
} from "./design-plan";
import { isShortBriefInput } from "./prompt-strength";
import { formatBusinessFactsForBrief } from "./brief-business-facts";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";

export const briefRequestSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1, "prompt is required")
    .max(MAX_AI_BRIEF_PROMPT_CHARS, `prompt too long (max ${MAX_AI_BRIEF_PROMPT_CHARS} chars)`),
  provider: z.enum(["openai", "anthropic"]).optional(),
  model: z.string().min(1).optional().default(BRIEF_MODEL),
  temperature: z.number().min(0).max(2).optional(),
  imageGenerations: z.boolean().optional().default(true),
  maxTokens: z.number().int().positive().max(BRIEF_MAX_OUTPUT_TOKENS).optional(),
  source: z.string().trim().max(80).optional(),
  /**
   * H15: the app project the order belongs to. The route reads that project's
   * Företagsuppgifter only after checking that the caller owns it.
   */
  projectId: z.string().trim().min(1).max(200).optional(),
  /** Byggval Hemsida/App — hard intent for the brief LLM. */
  buildIntent: z.enum(["website", "app"]).optional(),
  scaffoldId: z.string().trim().min(1).max(80).optional(),
  heroChoice: initHeroChoiceSchema.optional(),
  variantId: initRegistryIdSchema.optional(),
  dossierIds: initDossierIdsSchema.optional(),
  excludedDossierIds: initDossierIdsSchema.optional(),
  primaryDossierId: initRegistryIdSchema.optional(),
  pageCountHint: z.number().int().min(1).max(3).optional(),
  styleChoiceHint: z.string().trim().min(1).max(40).optional(),
  styleKeywordsHint: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
  toneKeywordsHint: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
  colorModeHint: z.enum(["light", "dark"]).optional(),
  complexityHint: z.enum(["simple", "medium", "complex"]).optional(),
  designThemePreset: z.string().max(30).optional(),
  themeColors: z.object({
    primary: z.string().max(200),
    secondary: z.string().max(200),
    accent: z.string().max(200),
  }).nullable().optional(),
  /** H09: the order has an attached document, so the brief does not expand it. */
  attachedDocument: z.boolean().optional(),
}).transform(normalizeInitDossierExclusions);

function resolveMaxTokens(requested: number | undefined): number {
  const base = typeof requested === "number" ? requested : ASSIST_MAX_OUTPUT_TOKENS;
  const capped = Math.min(base, BRIEF_MAX_OUTPUT_TOKENS);
  if (typeof requested === "number" && capped !== requested) {
    debugLog("AI", "Brief maxTokens capped by env limit", {
      requested,
      capped,
      envLimit: BRIEF_MAX_OUTPUT_TOKENS,
    });
  }
  return capped;
}

function normalizeBriefLogSource(source: string | undefined): string {
  const normalized = source?.trim();
  return normalized ? normalized : "unspecified";
}

export type BriefTrace = {
  source: string;
  promptHash: string;
  traceId: string;
};

function stableTracePayload(input: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    sorted[key] = input[key] ?? null;
  }
  return JSON.stringify(sorted);
}

export function buildBriefTrace(input: {
  source?: string;
  prompt: string;
  modelId: string;
  imageGenerations: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Extra fields hashed into promptHash (Byggval, etc.). */
  extraHashFields?: Record<string, unknown>;
}): BriefTrace {
  const source = normalizeBriefLogSource(input.source);
  const promptHash = createHash("sha256")
    .update(
      stableTracePayload({
        prompt: input.prompt.trim(),
        imageGenerations: input.imageGenerations,
        temperature: typeof input.temperature === "number" ? input.temperature : null,
        maxTokens: typeof input.maxTokens === "number" ? input.maxTokens : null,
        ...(input.extraHashFields ?? {}),
      }),
      "utf8",
    )
    .digest("hex")
    .slice(0, 24);

  return {
    source,
    promptHash,
    traceId: `brief:${source}:${input.modelId}:${promptHash}`,
  };
}

const sectionTypeSchema = z.enum([
  "hero",
  "features",
  "benefits",
  "social-proof",
  "testimonials",
  "pricing",
  "faq",
  "gallery",
  "about",
  "contact",
  "cta",
  "footer",
  "custom",
]);

const domainProfileSchema = z.enum(DOMAIN_PROFILES).describe(
  "Choose the industry of the site the customer wants to build. Distinguish the customer from businesses they link to or mention. Use general when the order leaves the industry open.",
);

const motionLevelSchema = z.enum(["minimal", "moderate", "lively"]);
const qualityBarSchema = z.enum(["clean", "premium", "bold-dramatic"]);

const BRIEF_EXPANSION_AREAS = ["pages", "sections", "copy", "tone", "imagery"] as const;

/**
 * What the brief filled in because a short order left the content open. Only
 * requested when the model assesses a short initial order (see `shouldAssessBriefScope`), so
 * every other brief call keeps its exact schema.
 */
export const briefExpansionSchema = z.object({
  applied: z.boolean().describe("true when conventional content was planned beyond the customer's own words"),
  assumptions: z
    .array(
      z.object({
        area: z.enum(BRIEF_EXPANSION_AREAS),
        text: z.string().trim().min(1).max(240)
          .describe("One short sentence in the customer's language naming what was assumed"),
      }),
    )
    .max(8),
});

export type BriefExpansion = z.infer<typeof briefExpansionSchema>;

export const siteBriefSchema = z.object({
  designCompositions: compositionOptionsSchema.optional(),
  expansion: briefExpansionSchema.optional(),
  projectTitle: z.string().describe("Short internal project title"),
  brandName: z.string().describe("Brand/company name if present, else empty string"),
  oneSentencePitch: z.string().describe("A single sentence describing what the site is about"),
  targetAudience: z.string().describe("Primary audience / persona"),
  primaryCallToAction: z.string().describe('Main CTA label, e.g. "Book a demo"'),
  toneAndVoice: z.array(z.string()).min(1).max(8).describe("Tone keywords"),
  domainProfile: domainProfileSchema,
  motionLevel: motionLevelSchema.describe("How much motion the generated site should use"),
  qualityBar: qualityBarSchema.describe("Visual quality bar for downstream prompt guidance"),
  seasonalHints: z
    .array(z.string())
    .max(8)
    .describe("Optional seasonal or contextual visual hints; empty array when none"),
  requestedCapabilities: z
    .array(z.string())
    .max(12)
    .describe(
      "Real requested capability ids in kebab-case from the CAPABILITY CATALOG in the system prompt. There is ONE auth capability (`auth`) — the provider (Clerk default / Supabase on explicit ask) resolves downstream. Plain content sections (FAQ, pricing, testimonials, logo row, stats, CTA, multi-step form UI) are page content, not capability ids. Do not list generic page sections like hero, about, contact, footer, or SEO.",
    ),
  pages: z
    .array(
      z.object({
        name: z.string().describe("Navigation label"),
        path: z.string().describe('Route path, e.g. "/" or "/pricing"'),
        purpose: z.string().describe("Why this page exists"),
        sections: z
          .array(
            z.object({
              type: sectionTypeSchema,
              heading: z.string(),
              bullets: z.array(z.string()).min(1).max(8),
            }),
          )
          .min(1)
          .max(14),
      }),
    )
    .min(1)
    .max(10),
  visualDirection: z.object({
    styleKeywords: z.array(z.string()).min(2).max(12),
    colorPalette: z.object({
      primary: z.string().describe("Hex or CSS color"),
      secondary: z.string().describe("Hex or CSS color"),
      accent: z.string().describe("Hex or CSS color"),
      background: z.string().describe("Hex or CSS color"),
      text: z.string().describe("Hex or CSS color"),
    }),
    typography: z.object({
      headings: z.string().describe('Font suggestion for headings (e.g. "Inter", "Sora")'),
      body: z.string().describe('Font suggestion for body (e.g. "Inter", "Source Sans 3")'),
    }),
  }),
  imagery: z.object({
    needsImages: z.boolean(),
    styleKeywords: z.array(z.string()).min(2).max(12),
    suggestedSubjects: z.array(z.string()).min(2).max(16),
    altTextRules: z.array(z.string()).min(2).max(8),
    // Stored and prepared briefs predate it; the image phase reads it via `readOpeningPhotoQuery`.
    openingPhotoQuery: z.string().optional(),
  }),
  uiNotes: z.object({
    components: z.array(z.string()).min(3).max(16),
    interactions: z.array(z.string()).min(2).max(16),
    accessibility: z.array(z.string()).min(3).max(16),
  }),
  seo: z.object({
    titleTemplate: z.string().describe('e.g. "{page} | Brand"'),
    metaDescription: z.string().describe("One concise meta description"),
    keywords: z.array(z.string()).min(3).max(30),
  }),
});

/**
 * The English stock-photo search for the opening, written by the model that
 * already knows the business (owner decision 2026-12-09: no hand-written
 * Swedish-to-English word list). The image phase tries it only after the
 * requested subject's own search found nothing.
 */
export const OPENING_PHOTO_QUERY_GUIDANCE =
  "2-6 plain English words for a stock-photo search for the homepage opening: a concrete scene from this business's actual work, e.g. \"cup of coffee on wooden table\". When the opening waits for the customer's own photo, describe a generic stand-in from the same trade. Never name or imply a specific person, brand, place or the company itself. Add \"without ...\" for anything the photo must not show. Empty string only when the opening should not be a photo (a diagram, abstract graphics or no image).";

// Stored and OpenClaw-prepared briefs can predate the provider contract.
// `expansion` is not part of the ordinary provider contract; only the
// expanding variant below asks the model for it.
export const siteBriefOutputSchema = siteBriefSchema.omit({ expansion: true }).extend({
  customerIntent: customerIntentOutputSchema,
  designCompositions: compositionOptionsOutputSchema,
  imagery: siteBriefSchema.shape.imagery.extend({
    openingPhotoQuery: z.string().describe(OPENING_PHOTO_QUERY_GUIDANCE),
  }),
});

/** Provider contract for a short initial order: the same brief plus the required assumptions report. */
export const expandingSiteBriefOutputSchema = siteBriefOutputSchema.extend({
  expansion: briefExpansionSchema,
});

/**
 * Fallback-schemat är medvetet tolerant — varje fält har ett `.default()` så en
 * osäker modell kan utelämna det. Men OpenAI:s strikta structured outputs kräver
 * att `required` listar VARJE nyckel i `properties`, och Zods `.default()` gör
 * fältet optional i det genererade JSON-schemat. Fjorton av femton toppnycklar
 * och `bullets` i sektionsobjektet hamnade därför utanför `required`, så OpenAI
 * avvisade schemat med 422 "Missing 'bullets'" innan modellen ens svarade:
 * säkerhetsnätet fanns bara på pappret (observerat i prod 2026-07-27).
 *
 * Fallbacken skickas därför i icke-strikt läge. Toleransen är hela poängen med
 * schemat, så det är inställningen som ska ge sig — inte schemat. Nyckeln
 * ignoreras av andra leverantörer, så samma objekt kan användas på båda vägarna.
 */
export const SIMPLIFIED_SCHEMA_PROVIDER_OPTIONS = {
  openai: { strictJsonSchema: false },
} as const;

type BriefGenerateObjectProviderOptions = {
  openai: {
    reasoningSummary?: "detailed";
    reasoningEffort?: OpenAIReasoningEffort;
    strictJsonSchema?: boolean;
  };
};

/**
 * Exporterad för regressionstestet: invarianten "fallback-schemat skickas
 * icke-strikt" måste vaktas på vägen som faktiskt anropar `generateObject`.
 * Vaktar testet bara konstanten ovan blir det grönt även om den här helpern
 * slutar skicka flaggan.
 */
export function briefGenerateObjectProviderOptions(
  provider: "openai" | "anthropic",
  modelId: string,
  simplified: boolean,
): { providerOptions?: BriefGenerateObjectProviderOptions } {
  const nonStrict = { ...SIMPLIFIED_SCHEMA_PROVIDER_OPTIONS.openai };
  if (provider === "anthropic" || !supportsOpenAIReasoningSummary(modelId)) {
    return simplified ? { providerOptions: { openai: nonStrict } } : {};
  }
  if (simplified) {
    return {
      providerOptions: {
        openai: { ...openaiBriefReasoningProviderOptions(modelId).openai, ...nonStrict },
      },
    };
  }
  return { providerOptions: openaiBriefReasoningProviderOptions(modelId) };
}

export const simplifiedBriefSchema = z.object({
  customerIntent: customerIntentSchema.optional(),
  designCompositions: compositionOptionsSchema.optional(),
  projectTitle: z.string(),
  brandName: z.string().default(""),
  oneSentencePitch: z.string(),
  targetAudience: z.string().default("General audience"),
  primaryCallToAction: z.string().default("Get Started"),
  toneAndVoice: z.array(z.string()).default([]),
  domainProfile: domainProfileSchema.default("general"),
  motionLevel: motionLevelSchema.default("minimal"),
  qualityBar: qualityBarSchema.default("clean"),
  seasonalHints: z.array(z.string()).default([]),
  requestedCapabilities: z.array(z.string()).default([]),
  pages: z
    .array(
      z.object({
        name: z.string(),
        path: z.string(),
        purpose: z.string().default(""),
        sections: z
          .array(
            z.object({
              type: z.string(),
              heading: z.string(),
              bullets: z.array(z.string()).default([]),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
  visualDirection: z
    .object({
      styleKeywords: z.array(z.string()).default([]),
      colorPalette: z
        .object({
          primary: z.string().default("#3b82f6"),
          secondary: z.string().default("#6366f1"),
          accent: z.string().default("#f59e0b"),
          background: z.string().default("#0a0a0a"),
          text: z.string().default("#ffffff"),
        })
        .default({
          primary: "#3b82f6",
          secondary: "#6366f1",
          accent: "#f59e0b",
          background: "#0a0a0a",
          text: "#ffffff",
        }),
      typography: z
        .object({
          headings: z.string().default("Inter"),
          body: z.string().default("Inter"),
        })
        .default({
          headings: "Inter",
          body: "Inter",
        }),
    })
    .default({
      styleKeywords: [],
      colorPalette: {
        primary: "#3b82f6",
        secondary: "#6366f1",
        accent: "#f59e0b",
        background: "#0a0a0a",
        text: "#ffffff",
      },
      typography: {
        headings: "Inter",
        body: "Inter",
      },
    }),
  imagery: z
    .object({
      needsImages: z.boolean().default(true),
      styleKeywords: z.array(z.string()).default([]),
      suggestedSubjects: z.array(z.string()).default([]),
      altTextRules: z.array(z.string()).default([]),
      openingPhotoQuery: z.string().optional().describe(OPENING_PHOTO_QUERY_GUIDANCE),
    })
    .default({
      needsImages: true,
      styleKeywords: [],
      suggestedSubjects: [],
      altTextRules: [],
    }),
  uiNotes: z
    .object({
      components: z.array(z.string()).default([]),
      interactions: z.array(z.string()).default([]),
      accessibility: z.array(z.string()).default([]),
    })
    .default({
      components: [],
      interactions: [],
      accessibility: [],
    }),
  seo: z
    .object({
      titleTemplate: z.string().default("{page} | Site"),
      metaDescription: z.string().default(""),
      keywords: z.array(z.string()).default([]),
    })
    .default({
      titleTemplate: "{page} | Site",
      metaDescription: "",
      keywords: [],
    }),
});

/** Tolerant fallback for a short initial order; the report stays optional like every other field here. */
export const expandingSimplifiedBriefSchema = simplifiedBriefSchema.extend({
  expansion: briefExpansionSchema.optional(),
});

/**
 * Ett misslyckat brief-försök har ändå förbrukat tokens hos leverantören.
 *
 * AI SDK:s `NoObjectGeneratedError` bär `usage` när modellen svarade men svaret
 * inte gick att tolka mot schemat — då loggas den verkliga volymen. Andra fel
 * (timeout, kvot, transport) saknar siffror, och raden sparas då som ett
 * misslyckat anrop så luckan i förbrukningen går att förklara.
 */
function recordFailedBriefAttempt(params: {
  model: string;
  workload: string;
  error: unknown;
  durationMs: number;
  schema: "full" | "simplified";
  outcome: "retried_full_with_more_tokens" | "retried_with_simplified" | "gave_up";
}): void {
  const errorObject =
    params.error && typeof params.error === "object"
      ? (params.error as { usage?: unknown; name?: unknown })
      : null;
  recordLlmUsage({
    phase: "brief",
    workload: params.workload,
    model: params.model,
    usage: errorObject?.usage,
    durationMs: params.durationMs,
    ok: false,
    errorCode:
      typeof errorObject?.name === "string" ? errorObject.name : "brief_schema_failed",
    meta: {
      schema: params.schema,
      outcome: params.outcome,
    },
  });
}

function resolveAnthropicBriefModelId(model: string): string {
  const stripped = model.replace(/^anthropic-direct\//, "").replace(/^anthropic\//, "");
  return stripped.replace(/(\d+)\.(\d+)$/g, "$1-$2");
}

/**
 * Holds for every brief, not only a short order that gets expanded (H09): a
 * two-sentence order above the expansion limit can leave contact facts open too.
 */
export const BRIEF_NO_INVENTED_FACTS_RULE =
  "Never invent names, addresses, phone numbers, e-mail addresses, prices, opening hours, years in business, certifications, customer counts, awards or reviews. Omit unknown facts and contact links with missing destinations.";

const BRIEF_SYSTEM_PROMPT =
  "You are a senior product designer + information architect. " +
  "Convert the user request into a concise site or app brief that is immediately usable for implementation. " +
  "Infer the most likely site type from the user request and adjust pages, sections, and content to fit. " +
  "Be specific about pages/sections, visual direction, and copy direction. " +
  "Include every field in the schema. If a value is unknown, use an empty string. " +
  "Do NOT include any extra keys beyond the schema. Keep strings concise but detailed.\n\n" +
  "CANONICAL INIT SIGNALS:\n" +
  "- `domainProfile` must be one canonical slug from the schema; use `general` when no specific domain is clear.\n" +
  "- `motionLevel`: use `minimal` for calm or still experiences, `moderate` for selective transitions that clarify a visitor action or state, and `lively` for a request or task that benefits from more expressive motion. Match the user's motion constraints.\n" +
  "- `qualityBar`: choose from the content, desired tone and visitor's task. Use `clean` for a readable, airy hierarchy, `premium` for refined materials and detail, and `bold-dramatic` for a deliberate heightened visual expression. Scope and business location do not dictate the visual direction.\n" +
  "- `seasonalHints` should be an empty array unless the prompt clearly mentions a season, holiday, event, campaign, or location-specific seasonal cue.\n" +
  "- `requestedCapabilities` is for real implementation capabilities only. Use only ids from the CAPABILITY CATALOG in the customerIntent rules below. The integration ids are explicit-ask-only: add `payments` ONLY for a real ONE-OFF purchase/checkout ask — recurring subscriptions/memberships have NO capability id anymore (their dossier is parked): describe membership/subscription surfaces as ordinary page content and never route them to `payments`, while a newsletter signup is `newsletter-subscribe`; add `database` ONLY when the user explicitly asks for persistent server-side data storage (saving orders/bookings/submissions to a database, a data backend, or names Postgres/PostgreSQL/MongoDB/Neon — naming a DB brand still means the `database` capability / postgres-drizzle; there is no provider-specific capability id) — NOT for static content pages, NOT for a contact form alone (that is `contact-form`), and NOT for vector/semantic search stores; a content management system / headless CMS has NO capability id anymore (its dossier is parked) — describe editable content, blogs and news sections as ordinary page content and never invent a `cms` id; add `media-storage` ONLY when the user explicitly wants the site to host and show their OWN heavy media — their own MP4/video files, a growing photo library, 'ladda upp egna bilder/filmer', 'mediabibliotek', or names Vercel Blob / file storage — NOT for a few design images from the brief, NOT for embedding YouTube/Vimeo/Instagram, and NOT for visitor uploads; add `ai-chat` for any chatbot / AI-assistant surface — including tool-calling, function-calling, RAG, document Q&A, or 'chatbot som svarar från våra dokument' (those are chatbot asks, not separate capability ids; `ai-tool-calling` and `rag-chat` no longer exist). BE HONEST about what ships: the chat surface is a STANDARD conversational bot without retrieval or tool execution — describe any retrieval/tool wishes as prose in the page description, never as a working feature the chat performs. Add `analytics` ONLY when the user explicitly asks for web/traffic analytics or visitor tracking (Vercel Analytics, Plausible, Google Analytics, PostHog, 'besöksstatistik') — NEVER by default and NEVER just because a site would benefit from measuring traffic. Realtime infrastructure, in-site AI image generation and error/crash monitoring have no capability ids anymore (their dossiers are parked) — treat such asks as ordinary page content or leave them out. For login/auth of any kind use `auth` (there is ONE auth capability; the provider — Clerk by default, Supabase on an explicit Supabase ask — is resolved downstream from the prompt, so never invent a provider-specific capability id). Add `site-search` when visitors should search the site's own content (pages, products, articles) — a cmd+k navigation palette is `command-palette`, and chat-style answers from documents are `ai-chat`. Add `map-display` ONLY when the customer asks for a map (markers for stores, a venue or locations); a location heading or an address alone is NOT enough — keep the address as page content. Geocoding/routing/'near me' features are NOT covered and must not force this id. Use `physics-3d` only for explicit gravity, bouncing, falling, collisions, rigid bodies or physics simulation IN 3D — ordinary hovering/floating 3D stays `visual-3d`. Use `physics-2d` ONLY when the user explicitly asks for Matter.js, 2D/DOM physics, or physics-driven cards/images/labels that fall, stack, bounce and can be dragged on the page (no 3D, no WebGL) — NOT for CSS hover/bounce effects, confetti, parallax or drag-to-sort lists. Use `scroll-story` ONLY for explicit scrollytelling: 'scrollytelling', 'scrollberättelse', several pinned/sticky scenes or chapters that change while scrolling, an Apple-style product presentation — NOT for a hero parallax, scroll reveal/fade-in, a sticky header or a long landing page; plain parallax stays ordinary page content. Use `spatial-canvas` ONLY for an explicit pannable/zoomable canvas or workspace: React Flow / XYFlow, an infinite canvas, an interactive node graph / mind map / whiteboard with drag, pan, zoom or minimap, a portfolio or service universe visitors navigate spatially — NOT for a static flowchart or process illustration (ordinary page content), NOT a geographic map (`map-display`), NOT charts (`dashboard-charts`), NOT 3D, and persistence of the canvas is a separate `database` ask. Add `visual-3d` ONLY when the user explicitly asks for 3D, WebGL, Three.js, a mesh scene, or a GLB/GLTF model — the bare words 'canvas' or 'scene' are NOT 3D on their own, and NEVER for mood words like 'cinematic', 'immersive', 'dramatic', 'atmospheric', or 'moody' on their own; express that mood through `motionLevel`/`qualityBar` instead. `gallery-lightbox` (click-to-enlarge image gallery) and `dashboard-charts` (DATA charts/graphs or an analytics/dashboard page — NOT flow charts, org charts or process diagrams, which are ordinary page content) are explicit-ask-only. Plain content sections (FAQ, pricing table, testimonials, logo row, stats band, CTA, multi-step form UI, marquee, parallax) are ORDINARY PAGE CONTENT — describe them in `pages[].sections`, never as capability ids. Do NOT list generic structural sections like hero, about, contact, footer, or SEO, and never add a capability just because it would be nice to have.\n\n" +
  "- Add `booking` ONLY for real APPOINTMENT scheduling with provider-owned availability (consultations, treatments, classes or service times; Cal.com is the current provider) — NOT for a decorative date picker, a booking-request form, hotel rooms, restaurant tables, tickets or generic 'Boka' CTA copy.\n\n" +
  "CUSTOMER FACTS:\n" +
  `- ${BRIEF_NO_INVENTED_FACTS_RULE}\n\n` +
  "SCOPE AWARENESS (important):\n" +
  "- Honor an explicit page count and named routes. For a one-page request, put the requested sections and their navigation anchors on /.\n" +
  "- When the customer leaves scope open, group content by the visitor's tasks. A short local listing can fit on one page. Give an independent destination a route when it helps visitors navigate.";

const BRIEF_SIMPLIFIED_SYSTEM_PROMPT =
  BRIEF_SYSTEM_PROMPT +
  "\n\nIMPORTANT: Keep your response concise. Arrays can be empty if you're unsure.";

/**
 * Bump when the expansion wording or its word limit changes, so cached briefs
 * are not reused across versions. v4 (H09): limit 30 -> 80 words, and the
 * no-invented-facts rule moved to the system prompt every brief gets.
 */
export const BRIEF_EXPANSION_VERSION = "v4";

export const BRIEF_EXPANSION_GUIDANCE = [
  "FIRST-BUILD CONTENT SCOPE:",
  "Decide from the customer's actual request what content they left open. A short request can be complete. Before planning any sections, identify the requested deliverable, explicit limits, supplied facts and exclusions.",
  "- A specified list of content, named sections, exact number of sections, or deliberately minimal deliverable is binding. Set expansion.applied to false and assumptions to []. Plan precisely that content. For example, an order for exactly two sections gets those two. A name and phone number alone fit in one small contact section.",
  "- Preserve each section and feature the customer named. Only if the content scope is open, plan the information a visitor needs. A business name and trade alone normally warrant four to six purposeful sections on one page. Choose them for this visitor's task. For an app, plan the screens and states needed for the primary task.",
  "- Report only the conventional content you added as planning assumptions. In `pages[].sections`, write bullets describing what each section should cover.",
  "- Add no `requestedCapabilities`, providers or packages because of this expansion. Use confirmed phone or email links in a contact section when available. Preserve image and form exclusions.",
  "- Keep `designCompositions` consistent with the expanded section order, and `customerIntent` limited to what the customer actually wrote.",
  "- When you add conventional content, set `expansion.applied` to true. For each assumption, give its area and one short sentence in the customer's language.",
].join("\n");

/**
 * Expansion is an init decision about the text the brief plans from. A redesign
 * (prior design context) or an audit handoff already carries the site's content,
 * and so does a detailed order behind a short prepared prompt (or the reverse).
 * An attached document does too; the create route and `/api/ai/brief`
 * (`attachedDocument`) pass `allowExpansion: false`.
 */
export function shouldAssessBriefScope(input: {
  prompt: string;
  originalCustomerPrompt?: string;
  priorDesignContext?: string;
  auditContext?: string;
  /** false for a follow-up brief: the existing site is the content, even without a saved summary. */
  allowExpansion?: boolean;
}): boolean {
  if (input.allowExpansion === false) return false;
  if (input.priorDesignContext?.trim() || input.auditContext?.trim()) return false;
  const original = input.originalCustomerPrompt?.trim();
  return [input.prompt, ...(original && original !== input.prompt.trim() ? [original] : [])]
    .every(isShortBriefInput);
}

/** Cache identity for callers that key a brief before generating it. */
export function briefExpansionCacheExtras(input: Parameters<typeof shouldAssessBriefScope>[0]): Record<string, string> {
  return shouldAssessBriefScope(input) ? { briefExpansion: BRIEF_EXPANSION_VERSION } : {};
}

/**
 * Cache identity for a brief that carries `starter` (PR-7); empty otherwise,
 * so today's keys stay. The key follows the starter modes, because the catalog
 * wording (record-only or variant-decides) changes with them.
 */
export function briefStarterCacheExtras(requested: boolean | undefined): Record<string, string> {
  return requested ? { briefStarter: briefStarterCacheKey() } : {};
}

/** Keep the model's report only for a call that asked for it. */
export function readBriefExpansion(value: unknown, requested: boolean): BriefExpansion | null {
  if (!requested) return null;
  const parsed = briefExpansionSchema.safeParse(value);
  return parsed.success && parsed.data.applied ? parsed.data : null;
}

function buildBriefUserPrompt(
  prompt: string,
  imageGenerations: boolean,
  variantHints?: string,
  priorDesignContext?: string,
  auditContext?: string,
  businessFacts?: string | null,
): string {
  // Order: raw prompt -> prior design context (for clear-redesign followups)
  // -> audit context (structured audit handoff) -> the customer's confirmed
  // business facts -> variant hints -> imagery guidance. The brief model
  // chooses the industry from the order.
  return (
    prompt +
    (priorDesignContext ? `\n\n${priorDesignContext}` : "") +
    (auditContext ? `\n\n${auditContext}` : "") +
    (businessFacts ? `\n\n${businessFacts}` : "") +
    (variantHints ? `\n\n${variantHints}` : "") +
    (imageGenerations
      ? "\n\nInclude imagery guidance because image generation is enabled."
      : "\n\nImage generation is disabled; prefer layout and iconography, keep imagery optional.")
  );
}

export type SiteBriefGenerationResult = {
  brief: Record<string, unknown>;
  /** generateObject.reasoning when the provider returned a summary; otherwise null. */
  reasoningSummary: string | null;
  usedSimplified: boolean;
  provider: "openai" | "anthropic";
  normalizedModel: string;
  trace: BriefTrace;
  /** PR-4: raw v2 `customerIntent` before grounding, only in `interpretation`. */
  interpretationCandidate?: unknown;
};

export type SiteBriefHttpError = {
  status: number;
  body: Record<string, unknown>;
};

/**
 * Validates model + provider alignment and API keys. Used by `/api/ai/brief`.
 */
export function validateBriefModelForHttp(
  normalizedModel: string,
  providerOverride?: "openai" | "anthropic",
): SiteBriefHttpError | null {
  const resolvedProvider = resolvePromptAssistProvider(normalizedModel);
  if (providerOverride && providerOverride !== resolvedProvider) {
    return {
      status: 400,
      body: {
        error: "Provider does not match model",
        setup: `Model "${normalizedModel}" kräver provider "${resolvedProvider}".`,
      },
    };
  }
  if (!isPromptAssistModelAllowed(normalizedModel)) {
    return {
      status: 400,
      body: {
        error: "Model not allowed for Deep Brief",
        setup: "Välj en modell från listan i buildern (OpenAI eller Anthropic).",
      },
    };
  }
  if (resolvedProvider === "anthropic") {
    if (!isAnthropicAssistModel(normalizedModel) && !normalizedModel.startsWith("anthropic/")) {
      return {
        status: 400,
        body: {
          error: "Invalid model for anthropic provider",
          setup: "Set model to a supported Anthropic Deep Brief model.",
        },
      };
    }
    if (!process.env.ANTHROPIC_API_KEY?.trim()) {
      return {
        status: 401,
        body: {
          error: "Missing Anthropic API key",
          setup: "Set ANTHROPIC_API_KEY to use Anthropic Deep Brief.",
        },
      };
    }
    return null;
  }
  if (!isOpenAIAssistModel(normalizedModel) || normalizedModel.startsWith("anthropic/")) {
    return {
      status: 400,
      body: {
        error: "Invalid model for OpenAI brief",
          setup: "Set model to a supported OpenAI Deep Brief model (e.g. openai/gpt-6.2-sol).",
      },
    };
  }
  if (!process.env.OPENAI_API_KEY?.trim()) {
    return {
      status: 401,
      body: {
        error: "Missing OpenAI API key",
        setup:
          "Set OPENAI_API_KEY. Deep brief calls OpenAI directly via createDirectModel().",
      },
    };
  }
  return null;
}

/**
 * Generate Deep Brief (same shape as `meta.brief` / system prompt expects).
 * Caller must validate model/keys first (HTTP) or use `tryGenerateServerAutoBrief`.
 */
export async function generateSiteBriefObject(
  input: {
    prompt: string;
    normalizedModel: string;
    imageGenerations: boolean;
    temperature?: number;
    maxTokens?: number;
    abortSignal?: AbortSignal;
    source?: string;
    variantHints?: string;
    priorDesignContext?: string;
    auditContext?: string;
    /** Original customer wording when prompt also contains a prepared specification. */
    originalCustomerPrompt?: string;
    /** Extra fields hashed into the brief trace (Byggval cache identity). */
    extraHashFields?: Record<string, unknown>;
    /** false keeps a follow-up brief from being treated as an open first order. */
    allowExpansion?: boolean;
    /**
     * H15: Företagsuppgifter the customer stated (`project_data.meta.business`).
     * Only an owner-checked project's facts may be passed here.
     */
    businessFacts?: BusinessFactsPersisted | null;
    /**
     * PR-7 (plan 2026-12-08 §5.3): ask a first-build brief in Scaffold: Auto
     * for `starter`. Callers pass `shouldRequestBriefStarter()`, so with the
     * starter points on today's path the schema and prompt are unchanged.
     */
    requestStarter?: boolean;
    /**
     * Planning hints for the separate shadow starter call: the Byggval choices
     * without the keyword-ranked design shortlist, as an interpreted brief
     * gets them, so the shortlist cannot anchor the starter it is compared
     * with. Undefined = no hints.
     */
    starterVariantHints?: string;
  },
): Promise<SiteBriefGenerationResult> {
  const {
    prompt,
    imageGenerations,
    temperature,
    maxTokens: requestedMaxTokens,
    abortSignal,
    source,
    variantHints,
    priorDesignContext,
    auditContext,
    extraHashFields,
    originalCustomerPrompt = prompt,
    allowExpansion,
  } = input;
  const businessFactsBlock = formatBusinessFactsForBrief(input.businessFacts);
  const normalizedModel = normalizeAssistModel(input.normalizedModel);
  const resolvedProvider = resolvePromptAssistProvider(normalizedModel);
  const logProvider = resolvedProvider;
  const assessScope = shouldAssessBriefScope({
    prompt, originalCustomerPrompt, priorDesignContext, auditContext, allowExpansion,
  });
  const expansionGuidance = assessScope ? `\n\n${BRIEF_EXPANSION_GUIDANCE}` : "";
  // PR-4: in `interpretation` the brief's customerIntent is the first build's
  // interpreter (plan §5.2): schema v2 and the policy catalog, grounded per claim.
  const interpreting = isCapabilityInterpretationOn();
  const customerIntentGuidance = interpreting
    ? buildCustomerIntentGuidance({ catalog: "policy", schema: "v2" })
    : buildCustomerIntentGuidance();
  const requestStarter = input.requestStarter === true;
  // In shadow the brief call keeps today's prompt and schema, and the starter
  // comes from its own call (`briefStarterPlacement`).
  const starterPlacement = requestStarter ? briefStarterPlacement() : null;
  const starterInBrief = starterPlacement === "brief";
  const starterGuidance = starterInBrief ? `\n\n${formatStarterCatalogForBrief()}` : "";
  const maxTokens = resolveMaxTokens(requestedMaxTokens);
  const orderMessage = (hints: string | undefined) => {
    const fullPrompt = buildBriefUserPrompt(
      prompt,
      imageGenerations,
      hints,
      priorDesignContext,
      auditContext,
      businessFactsBlock,
    );
    const planningContext = originalCustomerPrompt.trim() === prompt.trim()
      ? fullPrompt.slice(prompt.length).trim()
      : fullPrompt;
    return { fullPrompt, text: `ORIGINAL CUSTOMER ORDER:\n${JSON.stringify(originalCustomerPrompt)}\n\nSUPPLEMENTAL PLANNING CONTEXT:\n${planningContext}` };
  };
  const { fullPrompt: briefPrompt, text: userPrompt } = orderMessage(variantHints);
  const promptLength = briefPrompt.length;
  const dynamicMaxTokens =
    promptLength < 200
      ? Math.min(BRIEF_MAX_OUTPUT_TOKENS, 24_000)
      : promptLength < 1_000
        ? Math.min(BRIEF_MAX_OUTPUT_TOKENS, 32_000)
        : BRIEF_MAX_OUTPUT_TOKENS;
  const outputTokenCap = Math.min(maxTokens, dynamicMaxTokens);
  const briefSource = normalizeBriefLogSource(source);
  const trace = buildBriefTrace({
    source: briefSource,
    prompt,
    modelId: normalizedModel,
    imageGenerations,
    temperature,
    maxTokens: requestedMaxTokens,
    extraHashFields: {
      ...extraHashFields,
      ...(originalCustomerPrompt.trim() === prompt.trim() ? {} : { originalCustomerPrompt }),
      auditContext: auditContext ?? null,
      variantHints: variantHints ?? null,
      ...(assessScope ? { briefExpansion: BRIEF_EXPANSION_VERSION } : {}),
      ...briefStarterCacheExtras(requestStarter),
      ...(businessFactsBlock ? { businessFacts: businessFactsBlock } : {}),
      ...(interpreting ? { customerIntentSchema: "v2" } : {}),
    },
  });

  debugLog("AI", "Brief model call started (same request, direct provider)", {
    source: briefSource,
    traceId: trace.traceId,
    promptHash: trace.promptHash,
    provider: logProvider,
    transport: "direct_provider_api",
    sdk: "ai",
    requestStage: "model_call",
    model: normalizedModel,
    promptLength: prompt.length,
    temperature: typeof temperature === "number" ? temperature : null,
    imageGenerations,
    maxTokens,
    dynamicMaxTokens,
    outputTokenCap,
    expansion: assessScope,
  });
  devLogAppend("latest", {
    type: "assist.brief.request",
    source: briefSource,
    traceId: trace.traceId,
    promptHash: trace.promptHash,
    provider: logProvider,
    model: normalizedModel,
    prompt,
    imageGenerations,
    maxTokens,
    dynamicMaxTokens,
    outputTokenCap,
  });

  const modelId = resolvedProvider === "anthropic"
    ? `anthropic/${resolveAnthropicBriefModelId(normalizedModel)}`
    : normalizedModel;
  const directModel = createDirectModel(modelId);
  const common = {
    model: directModel,
    messages: [{ role: "user" as const, content: userPrompt }],
    abortSignal,
    maxRetries: 1,
    ...getTemperatureConfig(normalizedModel, temperature),
  };
  const fullSchema = assessScope ? expandingSiteBriefOutputSchema : siteBriefOutputSchema;
  const simplifiedSchema = assessScope ? expandingSimplifiedBriefSchema : simplifiedBriefSchema;
  const fullBrief = (cap: number) => generateObject({
    ...common,
    schema: interpreting
      ? starterInBrief
        ? fullSchema.extend({ customerIntent: customerIntentV2OutputSchema, starter: briefStarterSchema() })
        : fullSchema.extend({ customerIntent: customerIntentV2OutputSchema })
      : starterInBrief ? fullSchema.extend({ starter: briefStarterSchema() }) : fullSchema,
    system: `${BRIEF_SYSTEM_PROMPT}\n\n${COMPOSITION_OPTIONS_GUIDANCE}${expansionGuidance}\n\nFor customerIntent, apply these rules:\n${customerIntentGuidance}${starterGuidance}`,
    maxOutputTokens: cap,
    ...briefGenerateObjectProviderOptions(resolvedProvider, normalizedModel, false),
  });
  const simplifiedBrief = () => generateObject({
    ...common,
    schema: interpreting
      ? starterInBrief
        ? simplifiedSchema.extend({ customerIntent: customerIntentV2OutputSchema.optional(), starter: briefStarterSchema().optional() })
        : simplifiedSchema.extend({ customerIntent: customerIntentV2OutputSchema.optional() })
      : starterInBrief ? simplifiedSchema.extend({ starter: briefStarterSchema().optional() }) : simplifiedSchema,
    system: `${BRIEF_SIMPLIFIED_SYSTEM_PROMPT}\n\n${COMPOSITION_OPTIONS_GUIDANCE}${expansionGuidance}\n\nFor customerIntent, apply these rules:\n${customerIntentGuidance}${starterGuidance}`,
    maxOutputTokens: Math.min(outputTokenCap, 40_960),
    ...briefGenerateObjectProviderOptions(resolvedProvider, normalizedModel, true),
  });

  // Runs beside the brief on the same order (without the keyword shortlist),
  // so shadow adds no wait and the brief stays exactly what `keyword`
  // delivers. Never fails the brief.
  const separateStarter = starterPlacement === "separate"
    ? generateSeparateStarter({
      model: directModel, userPrompt: orderMessage(input.starterVariantHints).text, abortSignal, modelId,
      provider: resolvedProvider, normalizedModel,
    })
    : null;
  let attemptStartedAt = Date.now();
  let usedSimplified = false;
  let result;
  try {
    result = await fullBrief(outputTokenCap);
  } catch (error) {
    const failure = error as { finishReason?: string; usage?: { outputTokens?: number } } | null;
    const truncated = failure?.finishReason === "length" ||
      (failure?.usage?.outputTokens ?? 0) >= outputTokenCap;
    const expandedCap = Math.min(maxTokens, outputTokenCap * 2);
    const retryFull = truncated && expandedCap > outputTokenCap;
    recordFailedBriefAttempt({
      model: modelId, workload: briefSource, error, durationMs: Date.now() - attemptStartedAt,
      schema: "full",
      outcome: abortSignal?.aborted ? "gave_up" : retryFull ? "retried_full_with_more_tokens" : "retried_with_simplified",
    });
    if (abortSignal?.aborted) throw error;
    attemptStartedAt = Date.now();
    usedSimplified = !retryFull;
    try {
      result = retryFull ? await fullBrief(expandedCap) : await simplifiedBrief();
    } catch (retryError) {
      recordFailedBriefAttempt({
        model: modelId, workload: briefSource, error: retryError, durationMs: Date.now() - attemptStartedAt,
        schema: usedSimplified ? "simplified" : "full", outcome: "gave_up",
      });
      throw retryError;
    }
  }
  recordLlmUsage({
    phase: "brief", workload: briefSource, model: modelId, usage: result.usage,
    providerMetadata: result.providerMetadata,
    durationMs: Date.now() - attemptStartedAt,
    meta: { schema: usedSimplified ? "simplified" : "full" },
  });
  const { customerIntent: ungroundedIntent, expansion: reportedExpansion, ...briefFields } =
    result.object as typeof result.object & { expansion?: unknown };
  const customerIntent = interpreting
    ? readCustomerIntentPerClaim(ungroundedIntent, originalCustomerPrompt)
    : readCustomerIntentForPrompt(ungroundedIntent, originalCustomerPrompt);
  const expansion = readBriefExpansion(reportedExpansion, assessScope);
  const separateStarterValue = separateStarter ? await separateStarter : null;
  const briefObject = {
    ...briefFields,
    ...(customerIntent && { customerIntent }),
    ...(expansion && { expansion }),
    ...(separateStarterValue && { starter: separateStarterValue }),
  };
  const reasoningSummary = extractGenerateObjectReasoning(result);
  const pages = Array.isArray(briefObject.pages) ? briefObject.pages.length : 0;
  devLogAppend("latest", {
    type: "assist.brief.response",
    source: briefSource,
    traceId: trace.traceId,
    promptHash: trace.promptHash,
    provider: resolvedProvider,
    model: normalizedModel,
    schema: usedSimplified ? "simplified" : "full",
    projectTitle: typeof briefObject.projectTitle === "string" ? briefObject.projectTitle : null,
    pages,
    expansionRequested: assessScope,
    expansionAssumptions: expansion?.assumptions.length ?? 0,
    reasoningChars: reasoningSummary?.length ?? 0,
  });
  return {
    brief: attachBriefReasoningSummary(briefObject, reasoningSummary),
    reasoningSummary,
    usedSimplified,
    provider: resolvedProvider,
    normalizedModel,
    trace,
    ...(interpreting && ungroundedIntent != null && { interpretationCandidate: ungroundedIntent }),
  };
}

/** The starter-only shadow call: small output, bounded so the brief never waits long on it. */
const SEPARATE_STARTER_MAX_OUTPUT_TOKENS = 3_000;
const SEPARATE_STARTER_TIMEOUT_MS = 20_000;

/**
 * Shadow only (`briefStarterPlacement` = `separate`): ask the same model for
 * `starter` alone, on the same order and planning context as the brief, while
 * the brief call runs with today's prompt and schema. It never rejects: a
 * failure leaves the brief without a starter, which the shadow log reports as
 * the fallback.
 *
 * Like the capability shadow below, its usage is our own cost: one `llm_usage`
 * row per call that never reaches the customer's charge
 * ({@link recordShadowUsage}), plus the log line.
 */
async function generateSeparateStarter(input: {
  model: ReturnType<typeof createDirectModel>;
  userPrompt: string;
  abortSignal?: AbortSignal;
  modelId: string;
  provider: "openai" | "anthropic";
  normalizedModel: string;
}): Promise<Record<string, unknown> | null> {
  const startedAt = Date.now();
  try {
    const result = await journaledShadowCall("brief_starter_shadow", input.modelId, () => generateObject({
      model: input.model,
      messages: [{ role: "user" as const, content: input.userPrompt }],
      schema: z.object({ starter: briefStarterSchema() }),
      system: formatStarterCatalogForBrief({ standalone: true }),
      maxOutputTokens: SEPARATE_STARTER_MAX_OUTPUT_TOKENS,
      maxRetries: 0,
      ...(input.provider === "openai" && supportsOpenAIReasoningSummary(input.normalizedModel)
        ? { providerOptions: { openai: { reasoningEffort: "low" } } }
        : {}),
      abortSignal: input.abortSignal
        ? AbortSignal.any([input.abortSignal, AbortSignal.timeout(SEPARATE_STARTER_TIMEOUT_MS)])
        : AbortSignal.timeout(SEPARATE_STARTER_TIMEOUT_MS),
      ...getTemperatureConfig(input.normalizedModel, 0),
    }));
    console.info("[brief-starter] shadow usage (not billed)", {
      model: input.modelId,
      ...shadowUsageCounts(result.usage),
      durationMs: Date.now() - startedAt,
    });
    return result.object.starter as Record<string, unknown>;
  } catch (error) {
    if (!input.abortSignal?.aborted) {
      console.warn("[brief-starter] Separate starter unavailable:", error instanceof Error ? error.name : "unknown");
    }
    return null;
  }
}

function resolveRunnableBriefModel(preferred: string): string | null {
  const hasOpenAI = Boolean(process.env.OPENAI_API_KEY?.trim());
  const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  if (!hasOpenAI && !hasAnthropic) return null;

  let m = preferred;
  if (!isPromptAssistModelAllowed(m)) {
    // Säg ifrån i stället för att byta tyst. `briefingModel` i manifestet är
    // operatörsredigerbart och valideras bara som "icke-tom sträng" i både
    // JSON-schemat och Zod-fallbacken, så en felstavning ser grön ut hela
    // vägen och märks först som "briefen använder fel modell".
    console.warn(
      `[server-auto-brief] "${m}" är inte en tillåten Deep Brief-modell — ` +
        `använder ${AUTO_BRIEF_MODEL_OPENAI} i stället. Kontrollera briefingModel i config/ai_models/manifest.json.`,
    );
    m = AUTO_BRIEF_MODEL_OPENAI;
  }
  const provider = resolvePromptAssistProvider(m);
  if (provider === "openai" && !hasOpenAI && hasAnthropic) {
    return AUTO_BRIEF_MODEL_ANTHROPIC;
  }
  if (provider === "anthropic" && !hasAnthropic && hasOpenAI) {
    return AUTO_BRIEF_MODEL_OPENAI;
  }
  if (provider === "openai" && !hasOpenAI) return null;
  if (provider === "anthropic" && !hasAnthropic) return null;
  return m;
}

/**
 * Best-effort brief for create-chat / internal callers: picks a runnable model when keys differ.
 */
export function resolveServerAutoBriefPreferredModel(params: {
  modelTier?: BuildProfileId | null;
  assistModelHint?: string | null;
}): string {
  const explicitModel = params.assistModelHint?.trim();
  const tierModel = params.modelTier
    ? getPerTierBriefingFromManifest()?.[params.modelTier]?.briefingModel.trim()
    : "";
  const tierProvider = tierModel
    ? resolvePromptAssistProvider(normalizeAssistModel(tierModel))
    : null;
  const briefingEnvKeys = getBriefingEnvKeysFromManifest();
  const envModel =
    tierProvider === "anthropic"
      ? process.env[briefingEnvKeys.serverAutoAnthropic]?.trim()
      : tierProvider === "openai"
        ? process.env[briefingEnvKeys.serverAutoOpenAI]?.trim()
        : "";
  return normalizeAssistModel(explicitModel || envModel || tierModel || AUTO_BRIEF_MODEL_OPENAI);
}

export async function tryGenerateServerAutoBrief(params: {
  prompt: string;
  originalCustomerPrompt?: string;
  modelTier?: BuildProfileId | null;
  assistModelHint?: string | null;
  imageGenerations: boolean;
  signal?: AbortSignal;
  /** Scaffold variant hints the orchestrator pre-matched; surfaces palette/
   *  font tokens so the brief-LLM can echo them instead of inventing new ones. */
  variantHints?: string;
  /** H15: the owner-checked project's Företagsuppgifter; see `generateSiteBriefObject`. */
  businessFacts?: BusinessFactsPersisted | null;
  /** Prior design context (compact summary of the previous brief). Used on
   *  clear-redesign follow-ups to preserve brand/structure while allowing
   *  visual changes. */
  priorDesignContext?: string;
  /** Structured audit handoff context (brand, pages, palette, capabilities). */
  auditContext?: string;
  /**
   * Pass false from follow-up callers and when the order has an attached
   * document (H09); see `shouldAssessBriefScope`.
   */
  allowExpansion?: boolean;
  /** First build in Scaffold: Auto only; see `generateSiteBriefObject`. */
  requestStarter?: boolean;
  /** See `generateSiteBriefObject`. */
  starterVariantHints?: string;
  /** Extra fields hashed into the brief's trace (L2 PR C: the confirmed revision's digest). */
  extraHashFields?: Record<string, unknown>;
}): Promise<{
  brief: Record<string, unknown>;
  modelUsed: string;
  trace: BriefTrace;
  /**
   * PR-4: the brief's raw `customerIntent` (schema v2) before grounding, only
   * when matching.capabilityDetection is `interpretation`. The validator in
   * `resolve-base.ts` grounds it claim by claim. Never persisted.
   */
  interpretationCandidate?: unknown;
} | null> {
  const normalized = resolveServerAutoBriefPreferredModel(params);
  const runnable = resolveRunnableBriefModel(normalized);
  if (!runnable) return null;

  try {
    const { brief, normalizedModel, trace, interpretationCandidate } = await generateSiteBriefObject({
      prompt: params.prompt,
      originalCustomerPrompt: params.originalCustomerPrompt,
      normalizedModel: runnable,
      imageGenerations: params.imageGenerations,
      abortSignal: params.signal,
      source: "server_auto_brief",
      variantHints: params.variantHints,
      businessFacts: params.businessFacts,
      priorDesignContext: params.priorDesignContext,
      auditContext: params.auditContext,
      allowExpansion: params.allowExpansion,
      ...(params.requestStarter && { requestStarter: true, starterVariantHints: params.starterVariantHints }),
      ...(params.extraHashFields && { extraHashFields: params.extraHashFields }),
    });
    return {
      brief, modelUsed: normalizedModel, trace,
      ...(interpretationCandidate !== undefined && { interpretationCandidate }),
    };
  } catch (e) {
    console.warn("[server-auto-brief] Generation failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Provider options for the customer interpretation calls (v1, v2 and its
 * shadow): low effort on reasoning models, and the brief's service tier
 * (`brief_structured`, Fast since the owner decision 2026-12-10), since they
 * run in the brief phase before code generation starts.
 */
export function interpretationProviderOptions(
  provider: ReturnType<typeof resolvePromptAssistProvider>,
  normalizedModel: string,
): { providerOptions?: { openai: { reasoningEffort?: "low"; serviceTier?: string } } } {
  if (provider !== "openai") return {};
  const openai = {
    ...(supportsOpenAIReasoningSummary(normalizedModel) ? { reasoningEffort: "low" as const } : {}),
    ...workloadOpenAIServiceTierOption("brief_structured"),
  };
  return Object.keys(openai).length > 0 ? { providerOptions: { openai } } : {};
}

/** Own limits for the shadow call; it never shares the v1 call's budget. */
const SHADOW_INTERPRETATION_TIMEOUT_MS = 8_000;
const SHADOW_INTERPRETATION_MAX_OUTPUT_TOKENS = 3_000;
/**
 * How long the turn waits for the shadow, counted from the shadow's start.
 * Just above its abort timeout, so a call that ignores abort cannot hold the
 * turn; a shadow that misses it gives no candidate.
 */
export const SHADOW_INTERPRETATION_WAIT_MS = SHADOW_INTERPRETATION_TIMEOUT_MS + 500;

function isCapabilityShadowOn(): boolean {
  try {
    return getInterpretationMode("capabilityDetection") === "shadow";
  } catch {
    return false;
  }
}

/** PR-4: the validated v2 interpretation decides (matching.capabilityDetection = `interpretation`). */
function isCapabilityInterpretationOn(): boolean {
  try {
    return getInterpretationMode("capabilityDetection") === "interpretation";
  } catch {
    return false;
  }
}

/**
 * `interpretation` (PR-4): the v2 call is the turn's only interpretation, with
 * the shadow's limits (8 s, 3 000 output tokens) so staging's shadow numbers
 * describe it. It is the customer's interpretation now, so its usage is
 * recorded like the v1 call's. The raw answer goes to `onInterpretation`
 * before this returns; the returned intent is grounded per claim.
 */
async function generateCustomerInterpretation(args: {
  prompt: string;
  normalized: string;
  provider: ReturnType<typeof resolvePromptAssistProvider>;
  modelId: string;
  signal?: AbortSignal;
  previousFilePaths?: readonly string[];
  onInterpretation?: (candidate: unknown) => void;
  onInterpretationFailure?: (failure: InterpretationFailure) => void;
}): Promise<CustomerIntent | null> {
  const startedAt = Date.now();
  try {
    const order = `ORIGINAL CUSTOMER ORDER:\n${JSON.stringify(args.prompt)}`;
    const siteNow = formatSiteCapabilitiesNow(args.previousFilePaths);
    const result = await generateObject({
      model: createDirectModel(args.modelId),
      schema: customerIntentV2OutputSchema,
      system: buildCustomerIntentGuidance({ catalog: "policy", schema: "v2" }),
      prompt: siteNow ? `${order}\n\n${siteNow}` : order,
      maxOutputTokens: SHADOW_INTERPRETATION_MAX_OUTPUT_TOKENS,
      maxRetries: 0,
      ...interpretationProviderOptions(args.provider, args.normalized),
      abortSignal: args.signal
        ? AbortSignal.any([args.signal, AbortSignal.timeout(SHADOW_INTERPRETATION_TIMEOUT_MS)])
        : AbortSignal.timeout(SHADOW_INTERPRETATION_TIMEOUT_MS),
      ...getTemperatureConfig(args.normalized, 0),
    });
    recordLlmUsage({
      phase: "brief",
      workload: "customer_interpretation",
      model: args.modelId,
      usage: result.usage,
      providerMetadata: result.providerMetadata,
      durationMs: Date.now() - startedAt,
    });
    args.onInterpretation?.(result.object);
    const intent = readCustomerIntentPerClaim(result.object, args.prompt);
    if (!intent) debugLog("AI", "Customer interpretation fallback", { reason: "unparsed_output" });
    return intent;
  } catch (error) {
    if (!args.signal?.aborted) {
      console.warn("[customer-intent] Interpretation unavailable:", error instanceof Error ? error.name : "unknown");
      args.onInterpretationFailure?.(classifyInterpretationFailure(error));
    }
    return null;
  }
}

/** AI SDK errors for an answer that did not match the schema. */
const UNREADABLE_ANSWER_ERRORS = new Set(["AI_NoObjectGeneratedError", "AI_TypeValidationError", "AI_JSONParseError"]);

/** Plan 2026-12-08 §5.6: why the interpretation call gave no answer, by error name only. */
export function classifyInterpretationFailure(error: unknown): InterpretationFailure {
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError") return "timeout";
  return UNREADABLE_ANSWER_ERRORS.has(name) ? "unparsed" : "error";
}

/**
 * One shadow model call with its own-cost row (F30): written once, whether the
 * call answers or fails, and never billable to the customer
 * (`customerBillable: false`: no `version_id`, no `meta.claimKey`; see
 * `buildLlmUsageRecord`). A failed call is written with `ok: false` and its
 * usage if the error carries one, otherwise as unknown cost. The call's
 * answer or error passes through unchanged.
 */
async function journaledShadowCall<R extends { usage?: unknown; providerMetadata?: unknown }>(
  workload: string,
  modelId: string,
  call: () => Promise<R>,
): Promise<R> {
  const startedAt = Date.now();
  let result: R;
  try {
    result = await call();
  } catch (error) {
    recordShadowUsage({ workload, modelId, durationMs: Date.now() - startedAt, error });
    throw error;
  }
  recordShadowUsage({ workload, modelId, durationMs: Date.now() - startedAt, result });
  return result;
}

/** Writes a shadow call's row; a failure here never reaches the build. */
function recordShadowUsage(args: {
  workload: string;
  modelId: string;
  durationMs: number;
  result?: { usage?: unknown; providerMetadata?: unknown };
  error?: unknown;
}): void {
  try {
    const failure = args.result
      ? null
      : args.error && typeof args.error === "object"
        ? (args.error as { usage?: unknown; name?: unknown })
        : {};
    recordLlmUsage({
      phase: "shadow",
      workload: args.workload,
      model: args.modelId,
      usage: args.result ? args.result.usage : failure?.usage,
      providerMetadata: args.result?.providerMetadata,
      durationMs: args.durationMs,
      customerBillable: false,
      ...(failure && {
        ok: false,
        errorCode: typeof failure.name === "string" && failure.name ? failure.name : "shadow_call_failed",
      }),
    });
  } catch {
    // The journal is best-effort; the build never waits on or fails for it.
  }
}

/** Token counts of an AI SDK usage object, numbers only. */
function shadowUsageCounts(usage: unknown): Record<string, number> {
  const counts: Record<string, number> = {};
  if (!usage || typeof usage !== "object") return counts;
  for (const key of ["inputTokens", "outputTokens", "reasoningTokens", "totalTokens"] as const) {
    const value = (usage as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isFinite(value)) counts[key] = value;
  }
  return counts;
}

/**
 * The v2 interpretation for matching.capabilityDetection = `shadow`: its own
 * model call (schema v2, policy catalog, SITE NOW) next to today's v1 call.
 * It never rejects and never touches today's result; a failure logs only the
 * error name. The raw answer goes to `onInterpretation` before grounding,
 * unless the turn has stopped waiting (`gate.open` false).
 *
 * The shadow is our measurement, not the customer's order, so its usage is
 * our own cost (F30): one `llm_usage` row per call that never reaches the
 * customer's charge ({@link recordShadowUsage}), plus one log line (model,
 * token counts, time).
 */
async function runCustomerInterpretationShadow(args: {
  prompt: string;
  normalized: string;
  provider: ReturnType<typeof resolvePromptAssistProvider>;
  modelId: string;
  signal?: AbortSignal;
  previousFilePaths?: readonly string[];
  onInterpretation: (candidate: unknown) => void;
  gate: { open: boolean };
}): Promise<void> {
  const startedAt = Date.now();
  try {
    const order = `ORIGINAL CUSTOMER ORDER:\n${JSON.stringify(args.prompt)}`;
    const siteNow = formatSiteCapabilitiesNow(args.previousFilePaths);
    const result = await journaledShadowCall("customer_interpretation_shadow", args.modelId, () => generateObject({
      model: createDirectModel(args.modelId),
      schema: customerIntentV2OutputSchema,
      system: buildCustomerIntentGuidance({ catalog: "policy", schema: "v2" }),
      prompt: siteNow ? `${order}\n\n${siteNow}` : order,
      maxOutputTokens: SHADOW_INTERPRETATION_MAX_OUTPUT_TOKENS,
      maxRetries: 0,
      ...interpretationProviderOptions(args.provider, args.normalized),
      abortSignal: args.signal
        ? AbortSignal.any([args.signal, AbortSignal.timeout(SHADOW_INTERPRETATION_TIMEOUT_MS)])
        : AbortSignal.timeout(SHADOW_INTERPRETATION_TIMEOUT_MS),
      ...getTemperatureConfig(args.normalized, 0),
    }));
    console.info("[customer-intent] shadow usage (not billed)", {
      model: args.modelId,
      ...shadowUsageCounts(result.usage),
      durationMs: Date.now() - startedAt,
    });
    if (args.gate.open) args.onInterpretation(result.object);
  } catch (error) {
    if (!args.signal?.aborted) {
      console.warn("[customer-intent] Shadow interpretation unavailable:", error instanceof Error ? error.name : "unknown");
    }
  }
}

/** Waits for the shadow until SHADOW_INTERPRETATION_WAIT_MS after its start, then closes the gate. */
async function waitForInterpretationShadow(
  shadow: Promise<void>,
  startedAt: number,
  gate: { open: boolean },
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, startedAt + SHADOW_INTERPRETATION_WAIT_MS - Date.now()));
  });
  try {
    await Promise.race([shadow, deadline]);
  } finally {
    clearTimeout(timer);
    gate.open = false;
  }
}

/**
 * Lightweight interpretation for orders that did not generate a current brief.
 *
 * The v1 call below is the same in every mode. With
 * matching.capabilityDetection on `shadow` and an `onInterpretation`
 * callback, a second call (v2) runs in parallel with its own timeout. The
 * function waits for it at most SHADOW_INTERPRETATION_WAIT_MS from its start,
 * so the callback has run before it returns or not at all. A failing or slow
 * v2 call never changes the v1 result. On `interpretation` (PR-4) only the v2
 * call runs ({@link generateCustomerInterpretation}).
 */
export async function tryGenerateCustomerIntent(params: {
  originalCustomerPrompt: string;
  modelTier?: BuildProfileId | null;
  assistModelHint?: string | null;
  signal?: AbortSignal;
  /** Files of the version the order edits; read only by the shadow call. */
  previousFilePaths?: readonly string[];
  /** Raw v2 answer before grounding; called only in `shadow` and `interpretation`. */
  onInterpretation?: (candidate: unknown) => void;
  /** Why the v2 call gave no answer; called only in `interpretation` (safe default, D2). */
  onInterpretationFailure?: (failure: InterpretationFailure) => void;
}): Promise<CustomerIntent | null> {
  const prompt = params.originalCustomerPrompt.trim();
  if (!prompt || prompt.length > MAX_AI_BRIEF_PROMPT_CHARS || params.signal?.aborted) return null;
  const normalized = resolveRunnableBriefModel(resolveServerAutoBriefPreferredModel(params));
  if (!normalized) {
    debugLog("AI", "Customer intent fallback", { reason: "no_runnable_model" });
    return null;
  }

  const provider = resolvePromptAssistProvider(normalized);
  const modelId = provider === "anthropic"
    ? `anthropic/${resolveAnthropicBriefModelId(normalized)}`
    : normalized;
  if (isCapabilityInterpretationOn()) {
    return generateCustomerInterpretation({
      prompt, normalized, provider, modelId,
      signal: params.signal,
      previousFilePaths: params.previousFilePaths,
      onInterpretation: params.onInterpretation,
      onInterpretationFailure: params.onInterpretationFailure,
    });
  }
  const shadowGate = { open: true };
  const shadowStartedAt = Date.now();
  const shadow = params.onInterpretation && isCapabilityShadowOn()
    ? runCustomerInterpretationShadow({
      prompt,
      normalized,
      provider,
      modelId,
      signal: params.signal,
      previousFilePaths: params.previousFilePaths,
      onInterpretation: params.onInterpretation,
      gate: shadowGate,
    })
    : null;
  const startedAt = Date.now();
  try {
    const result = await generateObject({
      model: createDirectModel(modelId),
      schema: customerIntentOutputSchema,
      system: buildCustomerIntentGuidance(),
      prompt: `ORIGINAL CUSTOMER ORDER:\n${JSON.stringify(prompt)}`,
      maxOutputTokens: 2_500,
      maxRetries: 0,
      ...interpretationProviderOptions(provider, normalized),
      abortSignal: params.signal
        ? AbortSignal.any([params.signal, AbortSignal.timeout(8_000)])
        : AbortSignal.timeout(8_000),
      ...getTemperatureConfig(normalized, 0),
    });
    recordLlmUsage({
      phase: "brief",
      workload: "customer_intent",
      model: modelId,
      usage: result.usage,
      providerMetadata: result.providerMetadata,
      durationMs: Date.now() - startedAt,
    });
    const intent = readCustomerIntentForPrompt(result.object, prompt);
    if (!intent) debugLog("AI", "Customer intent fallback", { reason: "ungrounded_output" });
    return intent;
  } catch (error) {
    if (!params.signal?.aborted) {
      console.warn("[customer-intent] Interpretation unavailable:", error instanceof Error ? error.name : "unknown");
    }
    return null;
  } finally {
    if (shadow) await waitForInterpretationShadow(shadow, shadowStartedAt, shadowGate);
  }
}
