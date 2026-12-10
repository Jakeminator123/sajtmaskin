import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BRIEF_EXPANSION_GUIDANCE,
  BRIEF_EXPANSION_VERSION,
  briefExpansionCacheExtras,
  briefGenerateObjectProviderOptions,
  briefRequestSchema,
  buildBriefTrace,
  expandingSiteBriefOutputSchema,
  readBriefExpansion,
  resolveServerAutoBriefPreferredModel,
  shouldAssessBriefScope,
  simplifiedBriefSchema,
  siteBriefOutputSchema,
  siteBriefSchema,
} from "./site-brief-generation";
import { SHORT_BRIEF_MAX_WORDS } from "./prompt-strength";
import { readCustomerIntentForPrompt } from "./customer-intent";
import { designRouteSchema } from "./design-plan";
import { getTemperatureConfig } from "./direct-model";
import { getDefaultPromptAssistModel } from "./defaults";

/**
 * Alla objektnycklar i JSON-schemat som INTE ligger i sitt `required` — exakt
 * det OpenAI:s strikta läge avvisar. Går igenom nästlade objekt och arrayer, så
 * `bullets` inne i ett sektionsobjekt hittas också.
 */
function optionalJsonSchemaPaths(schema: z.ZodType): string[] {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  const found: string[] = [];

  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const properties = record.properties as Record<string, unknown> | undefined;
    if (properties) {
      const required = new Set(Array.isArray(record.required) ? (record.required as string[]) : []);
      for (const key of Object.keys(properties)) {
        if (!required.has(key)) found.push(path ? `${path}.${key}` : key);
        walk(properties[key], path ? `${path}.${key}` : key);
      }
    }
    if (record.items) walk(record.items, `${path}[]`);
  };

  walk(json, "");
  return found;
}

describe("siteBriefSchema", () => {
  it("keeps Unicode route validation local to the brief parser", () => {
    const schema = z.toJSONSchema(siteBriefOutputSchema, { io: "input" });
    expect(JSON.stringify(schema)).not.toContain(String.raw`\\p{L}`);
    expect(designRouteSchema.parse("/redaktion/årets-nummer")).toBe("/redaktion/årets-nummer");
    expect(designRouteSchema.safeParse("/redaktion?nummer=1").success).toBe(false);
  });

  it("requires structural edits, design decisions and compositions together at the provider boundary", () => {
    const fields = { customerIntent: true, designCompositions: true } as const;
    const provider = siteBriefOutputSchema.pick(fields);
    const baseIntent = { subject: null, requested: [], excluded: [], preserve: [], references: [] };
    const remove = "Ta bort videon från startsidans öppning.";
    const font = "Använd Garamond för rubriker.";
    const structuralEdits = [{ action: "remove", kind: "video", route: "startsidan", instance: "öppning",
      destination: null, evidence: remove, contactLinks: null }];
    const designDecisions = [{ action: "change", aspect: "typography", route: "/", section: null, description: font, evidence: font, direction: null }];
    const designCompositions = [{ direction: "type-led", opening: "Meny", primaryAction: "Se menyn", visualRole: "Rubrik",
      mobile: "En kolumn", sectionOrder: ["Meny"], rhythm: "Luftigt", signature: null,
      motif: "En tryckt menyrad", typographicContrast: "Serifrubrik och rak lästext", paletteRoles: null,
      sectionNeeds: [{ section: "Meny", visitorTask: "Hitta dagens rätt", route: "/", query: "tryckt meny i rader",
        material: "type", media: "none", density: "compact", textSpace: "long", mobile: "single-column", interaction: null, contactForm: null }],
    }];
    const customerIntent = { ...baseIntent, structuralEdits, designDecisions };
    const brief = provider.parse({ customerIntent, designCompositions });
    expect(brief.designCompositions).toEqual(designCompositions);
    expect(optionalJsonSchemaPaths(siteBriefOutputSchema)).toEqual([]);
    expect(readCustomerIntentForPrompt(brief.customerIntent, remove + " " + font)).toMatchObject({ structuralEdits, designDecisions });
    expect(readCustomerIntentForPrompt(brief.customerIntent, "Ändra öppettiden.")).toMatchObject({ structuralEdits: [], designDecisions: [] });
    for (const payload of [
      { customerIntent }, { designCompositions, customerIntent: { ...baseIntent, designDecisions } },
      { designCompositions, customerIntent: { ...baseIntent, structuralEdits } },
    ]) expect(provider.safeParse(payload).success).toBe(false);
    expect(simplifiedBriefSchema.pick(fields).parse({ customerIntent: baseIntent })).toEqual({ customerIntent: baseIntent });
  });

  it("asks the provider for the opening's English photo search and accepts briefs without it", () => {
    const imagery = { needsImages: true, styleKeywords: ["kaffe", "lokal"], suggestedSubjects: ["Kaffe på ett bord", "innergård"],
      altTextRules: ["Beskriv mat och miljö", "Undvik generisk alt-text"] };
    const provider = siteBriefOutputSchema.shape.imagery;
    expect(provider.safeParse(imagery).success).toBe(false);
    expect(provider.parse({ ...imagery, openingPhotoQuery: "" })).toMatchObject({ openingPhotoQuery: "" });
    const schema = JSON.stringify(z.toJSONSchema(provider, { io: "input" }));
    expect(schema).toContain("cup of coffee on wooden table");
    expect(siteBriefSchema.shape.imagery.parse(imagery)).toEqual(imagery);
    expect(siteBriefSchema.shape.imagery.parse({ ...imagery, openingPhotoQuery: "cup of coffee" }))
      .toMatchObject({ openingPhotoQuery: "cup of coffee" });
    expect(simplifiedBriefSchema.parse({ projectTitle: "Kafé", oneSentencePitch: "Kaffe" }).imagery)
      .not.toHaveProperty("openingPhotoQuery");
  });

  it("accepts canonical init signals consumed by orchestration", () => {
    const parsed = siteBriefSchema.parse({
      projectTitle: "Kafé Sol",
      brandName: "Kafé Sol",
      oneSentencePitch: "Ett varmt kafé med bokningar och lokala råvaror.",
      targetAudience: "Malmöbor som vill fika nära jobbet",
      primaryCallToAction: "Boka bord",
      toneAndVoice: ["varm", "lokal"],
      domainProfile: "restaurant",
      motionLevel: "moderate",
      qualityBar: "premium",
      seasonalHints: ["vår"],
      requestedCapabilities: ["booking", "map-display"],
      pages: [
        {
          name: "Hem",
          path: "/",
          purpose: "Presentera kaféet",
          sections: [
            {
              type: "hero",
              heading: "Välkommen till Kafé Sol",
              bullets: ["Lokalt kaffe", "Boka bord online"],
            },
          ],
        },
      ],
      visualDirection: {
        styleKeywords: ["varm", "editorial"],
        colorPalette: {
          primary: "#8B4513",
          secondary: "#F4A460",
          accent: "#FFD700",
          background: "#FFF8F0",
          text: "#2B1B10",
        },
        typography: {
          headings: "Fraunces",
          body: "Source Sans 3",
        },
      },
      imagery: {
        needsImages: true,
        styleKeywords: ["kaffe", "lokal"],
        suggestedSubjects: ["espresso", "innergård"],
        altTextRules: ["Beskriv mat och miljö", "Undvik generisk alt-text"],
      },
      uiNotes: {
        components: ["hero", "booking CTA", "menu cards"],
        interactions: ["hover states", "smooth scroll"],
        accessibility: ["kontrast", "tangentbord", "labels"],
      },
      seo: {
        titleTemplate: "{page} | Kafé Sol",
        metaDescription: "Kafé Sol i Malmö med lokalt kaffe och bokning.",
        keywords: ["kafé", "malmö", "kaffe"],
      },
    });

    expect(parsed.domainProfile).toBe("restaurant");
    expect(parsed.motionLevel).toBe("moderate");
    expect(parsed.qualityBar).toBe("premium");
    expect(parsed.seasonalHints).toEqual(["vår"]);
    expect(parsed.requestedCapabilities).toEqual(["booking", "map-display"]);
  });

  it("defaults canonical init signals in simplified fallback schema", () => {
    const parsed = simplifiedBriefSchema.parse({
      projectTitle: "Enkel sajt",
      oneSentencePitch: "En enkel sajt för ett lokalt företag.",
    });
    expect(parsed.domainProfile).toBe("general");
    expect(parsed.motionLevel).toBe("minimal");
    expect(parsed.qualityBar).toBe("clean");
    expect(parsed.seasonalHints).toEqual([]);
    expect(parsed.requestedCapabilities).toEqual([]);
  });

  // Prod 2026-07-27: /api/ai/brief svarade 422 "Missing 'bullets'" när
  // fallbacken användes. OpenAI:s strikta structured outputs kräver att
  // `required` listar varje nyckel i `properties`, och `.default()` gör fältet
  // optional — så fallbacken kunde aldrig lyckas mot OpenAI.
  it("dokumenterar att toleransen gör schemat oförenligt med strikt läge", () => {
    const optional = optionalJsonSchemaPaths(simplifiedBriefSchema);

    expect(optional).toContain("pages[].sections[].bullets");
    expect(optional).toContain("requestedCapabilities");
  });

  it("håller fallbacken användbar: antingen alla fält required, eller icke-strikt läge", () => {
    // Invarianten överlever båda framtida riktningar — gör man schemat
    // helt-required får flaggan tas bort, och tar man bort flaggan måste
    // schemat först göras strict-safe. Ett enda villkor, alltid utvärderat.
    const strictSafe = optionalJsonSchemaPaths(simplifiedBriefSchema).length === 0;
    // Vakta vägen som faktiskt anropar generateObject, inte konstanten vid
    // sidan om: en inlinead flagga i helpern skulle annars göra testet ihåligt.
    const sentNonStrict = (
      [
        ["openai", "gpt-5.6-sol"],
        ["openai", "gpt-4o"],
        ["anthropic", "claude-sonnet-4-5"],
      ] as const
    ).every(
      ([provider, modelId]) =>
        briefGenerateObjectProviderOptions(provider, modelId, true).providerOptions?.openai
          .strictJsonSchema === false,
    );

    expect(strictSafe || sentNonStrict).toBe(true);
  });

  it("keeps request defaults for the HTTP brief entrypoint", () => {
    const parsed = briefRequestSchema.parse({ prompt: "Bygg en sajt" });
    expect(parsed.imageGenerations).toBe(true);
  });
});

describe("brief expansion for short orders", () => {
  const assumptions = [{ area: "sections", text: "Vi lade till en del om vanliga rörjobb." }];

  it("asks the model to decide the scope of short initial orders in the same brief call", () => {
    expect(shouldAssessBriefScope({ prompt: "Rörmokare Lasse" })).toBe(true);
    expect(shouldAssessBriefScope({ prompt: "Rörmokare Lasse, bara namn och telefon" })).toBe(true);
    expect(shouldAssessBriefScope({ prompt: "Bygg en ensidesportfolio med exakt två sektioner: presentation och kontakt." })).toBe(true);
    // Omdesign och sajtanalys bär redan sajtens innehåll.
    expect(shouldAssessBriefScope({ prompt: "Gör den mörkare", priorDesignContext: "Prior brief: …" })).toBe(false);
    expect(shouldAssessBriefScope({ prompt: "Rörmokare Lasse", auditContext: "Pages: Tjänster, Om oss" })).toBe(false);
    // En uppföljning utan sparad sammanfattning är fortfarande ingen första order.
    expect(shouldAssessBriefScope({ prompt: "Gör om designen helt", allowExpansion: false })).toBe(false);
    // En detaljerad order bakom en kort förberedd prompt (eller tvärtom) är inte öppen.
    const detailed = Array.from({ length: SHORT_BRIEF_MAX_WORDS + 10 }, (_, i) => `detalj${i}`).join(" ");
    expect(shouldAssessBriefScope({ prompt: "Rörmokare Lasse", originalCustomerPrompt: detailed })).toBe(false);
    expect(shouldAssessBriefScope({ prompt: detailed, originalCustomerPrompt: "Rörmokare Lasse" })).toBe(false);
    expect(shouldAssessBriefScope({ prompt: "Rörmokare Lasse", originalCustomerPrompt: " Rörmokare Lasse " })).toBe(true);
  });

  it.each([
    "Rörmokare Lasse med tjänster och kontakt",
    "Rörmokare Lasse, två sektioner",
    "Frisör i Malmö med bokning",
  ])("lets the brief model assess named sections in the original order: %s", (prompt) => {
    expect(shouldAssessBriefScope({ prompt })).toBe(true);
    expect(BRIEF_EXPANSION_GUIDANCE).toContain("exact number of sections");
    expect(BRIEF_EXPANSION_GUIDANCE).toContain("Preserve each section and feature the customer named");
  });

  it("H09: assesses a realistic two-sentence trade order above the old 30-word limit", () => {
    const order = "Hej! Jag heter Erik och driver Eriks Bygg, en liten snickerifirma i Uppsala sedan några år. " +
      "Jag vill ha en enkel och snygg hemsida där folk kan se vad jag gör och höra av sig om de behöver hjälp med renovering, altaner eller kök.";
    expect(order.split(/\s+/).length).toBeGreaterThan(30);
    expect(shouldAssessBriefScope({ prompt: order })).toBe(true);
    expect(BRIEF_EXPANSION_VERSION).toBe("v4");
  });

  it("keys cached briefs on the expansion version only when it applies", () => {
    expect(briefExpansionCacheExtras({ prompt: "bageri" })).toEqual({ briefExpansion: BRIEF_EXPANSION_VERSION });
    expect(briefExpansionCacheExtras({ prompt: "bageri, bara öppettider" })).toEqual({ briefExpansion: BRIEF_EXPANSION_VERSION });
  });

  it("keeps the ordinary provider contract unchanged and the expanding one strict-safe", () => {
    expect(Object.keys(siteBriefOutputSchema.shape)).not.toContain("expansion");
    expect(Object.keys(expandingSiteBriefOutputSchema.shape)).toContain("expansion");
    expect(optionalJsonSchemaPaths(expandingSiteBriefOutputSchema)).toEqual([]);
  });

  it("reads stored briefs with and without the report", () => {
    const shape = { expansion: true } as const;
    expect(siteBriefSchema.pick(shape).parse({})).toEqual({});
    expect(siteBriefSchema.pick(shape).parse({ expansion: { applied: true, assumptions } }))
      .toEqual({ expansion: { applied: true, assumptions } });
    expect(siteBriefSchema.pick(shape).safeParse({
      expansion: { applied: true, assumptions: [{ area: "capabilities", text: "Bokning" }] },
    }).success).toBe(false);
  });

  it("drops a report that was not asked for, not applied or malformed", () => {
    expect(readBriefExpansion({ applied: true, assumptions }, true)).toEqual({ applied: true, assumptions });
    expect(readBriefExpansion({ applied: true, assumptions }, false)).toBeNull();
    expect(readBriefExpansion({ applied: false, assumptions: [] }, true)).toBeNull();
    expect(readBriefExpansion({ applied: true, assumptions: "sektioner" }, true)).toBeNull();
    expect(readBriefExpansion(undefined, true)).toBeNull();
  });
});

describe("buildBriefTrace", () => {
  it("creates stable trace ids for equivalent brief inputs", () => {
    const a = buildBriefTrace({
      source: "dynamic_instructions",
      prompt: "  En sajt för pizzaälskare  ",
      modelId: "openai/gpt-5.4",
      imageGenerations: true,
      temperature: 0.2,
      maxTokens: 8000,
    });
    const b = buildBriefTrace({
      source: "dynamic_instructions",
      prompt: "En sajt för pizzaälskare",
      modelId: "openai/gpt-5.4",
      imageGenerations: true,
      temperature: 0.2,
      maxTokens: 8000,
    });

    expect(a).toEqual(b);
    expect(a.promptHash).toHaveLength(24);
    expect(a.traceId).toBe(`brief:dynamic_instructions:openai/gpt-5.4:${a.promptHash}`);
  });

  it("separates client and server auto brief sources for GPT-log correlation", () => {
    const base = {
      prompt: "En sajt för pizzaälskare",
      modelId: "openai/gpt-5.4",
      imageGenerations: true,
      temperature: 0.2,
      maxTokens: 8000,
    };

    const client = buildBriefTrace({ ...base, source: "dynamic_instructions" });
    const server = buildBriefTrace({ ...base, source: "server_auto_brief" });

    expect(client.promptHash).toBe(server.promptHash);
    expect(client.traceId).not.toBe(server.traceId);
    expect(client.source).toBe("dynamic_instructions");
    expect(server.source).toBe("server_auto_brief");
  });
});

describe("resolveServerAutoBriefPreferredModel", () => {
  it("uses the active build tier when no explicit or env model overrides it", () => {
    const previousOpenAI = process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
    const previousAnthropic = process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_ANTHROPIC;
    delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
    delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_ANTHROPIC;
    try {
      expect(resolveServerAutoBriefPreferredModel({ modelTier: "premium" })).toBe(
        "openai/gpt-6.2-sol",
      );
      expect(resolveServerAutoBriefPreferredModel({ modelTier: "max" })).toBe(
        "openai/gpt-6.2-sol",
      );
      expect(resolveServerAutoBriefPreferredModel({ modelTier: "anthropic" })).toBe(
        "anthropic/claude-opus-5.5",
      );
      // Alla OpenAI-profiler, även Låg, använder samma briefmodell.
      expect(resolveServerAutoBriefPreferredModel({ modelTier: "pro" })).toBe(
        "openai/gpt-6.2-sol",
      );
      expect(resolveServerAutoBriefPreferredModel({ modelTier: "codex" })).toBe(
        "openai/gpt-6.2-sol",
      );
    } finally {
      if (previousOpenAI === undefined) delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
      else process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI = previousOpenAI;
      if (previousAnthropic === undefined) {
        delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_ANTHROPIC;
      } else {
        process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_ANTHROPIC = previousAnthropic;
      }
    }
  });

  it("keeps explicit request selection above env and per-tier defaults", () => {
    const previous = process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
    process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI = "openai/gpt-5.5";
    try {
      expect(
        resolveServerAutoBriefPreferredModel({
          modelTier: "premium",
          assistModelHint: "openai/gpt-5.6-terra",
        }),
      ).toBe("openai/gpt-5.6-terra");
    } finally {
      if (previous === undefined) delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
      else process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI = previous;
    }
  });

  // Karaktäriseringstest, inte en önskad ordning: buildern skickar ALLTID
  // `meta.promptAssistModel` (`useBuilderState` initierar det från
  // `getDefaultPromptAssistModel()`), så hint-grenen vinner för all UI-trafik
  // och `perTierBriefing` blir aldrig avgörande där. Raden finns för att den
  // dagen någon vill att nivån ska styra måste den här förväntan ändras
  // medvetet — inte upptäckas i produktion.
  it("lets a default-valued assist hint bypass per-tier briefing (today's behaviour)", () => {
    const previousOpenAI = process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
    delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
    try {
      expect(
        resolveServerAutoBriefPreferredModel({
          modelTier: "pro",
          assistModelHint: getDefaultPromptAssistModel(),
        }),
      ).toBe(getDefaultPromptAssistModel());
      expect(
        resolveServerAutoBriefPreferredModel({
          modelTier: "pro",
          assistModelHint: getDefaultPromptAssistModel(),
        }),
      ).not.toBe("openai/gpt-5.6-terra");
    } finally {
      if (previousOpenAI === undefined) delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
      else process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI = previousOpenAI;
    }
  });

  it.each([
    ["openai/gpt-6.1-sol", "openai/gpt-6.2-sol"],
    ["openai/gpt-5.6-luna", "openai/gpt-6.2-sol"],
  ])("resolves the selected provider override %s before auto-brief", (requested, resolved) => {
    const previous = process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
    process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI = requested;
    try {
      expect(resolveServerAutoBriefPreferredModel({ modelTier: "premium" })).toBe(
        resolved,
      );
    } finally {
      if (previous === undefined) delete process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI;
      else process.env.SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI = previous;
    }
  });
});

describe("getTemperatureConfig (brief sampling, MB-2)", () => {
  it("strips temperature for Claude Opus across every id form", () => {
    // The brief path posts temperature: 0.2 (useInitBrief) and forwards it into
    // generateSiteBriefObject → getTemperatureConfig. Opus rejects custom
    // sampling, so every Opus id variant must yield no temperature.
    expect(getTemperatureConfig("anthropic/claude-opus-4.8", 0.2)).toEqual({});
    expect(getTemperatureConfig("anthropic-direct/claude-opus-4-8", 0.2)).toEqual({});
    expect(getTemperatureConfig("claude-opus-4-8", 0.2)).toEqual({});
    // Back-compat Opus id retained for MB-1 is also stripped.
    expect(getTemperatureConfig("anthropic/claude-opus-4.6", 0.7)).toEqual({});
    // Opus 5.5 and Fable 5.2 reject sampling parameters as well.
    expect(getTemperatureConfig("anthropic/claude-opus-5.5", 0.2)).toEqual({});
    expect(getTemperatureConfig("anthropic-direct/claude-fable-5-2", 0.2)).toEqual({});
    expect(getTemperatureConfig("anthropic/claude-fable-5.2", 0.2)).toEqual({});
  });

  it("still strips temperature for OpenAI reasoning models", () => {
    expect(getTemperatureConfig("openai/gpt-5.5", 0.2)).toEqual({});
    expect(getTemperatureConfig("openai/gpt-5.4", 0.2)).toEqual({});
    expect(getTemperatureConfig("openai/gpt-6.2-sol", 0.2)).toEqual({});
    expect(getTemperatureConfig("openai/gpt-6-luna", 0.2)).toEqual({});
  });

  it("keeps temperature for non-reasoning, non-Opus models (e.g. Haiku)", () => {
    expect(getTemperatureConfig("anthropic-direct/claude-haiku-4-5-20251001", 0.2)).toEqual({
      temperature: 0.2,
    });
    expect(getTemperatureConfig("anthropic-direct/claude-haiku-4-5-20251001", 0.5)).toEqual({
      temperature: 0.5,
    });
  });

  it("omits temperature when the caller provided none", () => {
    expect(getTemperatureConfig("anthropic/claude-opus-4.8")).toEqual({});
    expect(getTemperatureConfig("anthropic-direct/claude-haiku-4-5-20251001")).toEqual({});
  });
});
