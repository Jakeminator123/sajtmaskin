// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseChatRequestMeta } from "@/lib/api/engine/chats/parse-chat-request-meta";
import { buildAddDossierMessage, detectRequestedDossierIds } from "@/lib/builder/dossier-id-request";
import { buildInitBuildChoicesInstructions, DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { createChatSchema } from "@/lib/validations/chat-schemas";
import { PREPARED_REQUIREMENTS_HEADING, preparedOrderText } from "./order-text";
import { keepChosenDossierMarkers, PREPARED_ORCHESTRATION_FLAGS, preparedCreateRequest } from "./to-create-request";
import type { FrozenPreparation, PreparationBasisV1 } from "./types";

const DIGEST = "a".repeat(64);
const FACTS = {
  hours: { mode: "unspecified" as const, week: null },
  contact: { phone: "040-12 34 56", email: "hej@frisor.test", orgNumber: null, address: null },
  lastSetAt: "2026-12-13T09:00:00.000Z",
};
const NO_REQUIREMENTS = { goals: [], tone: null, include: [], exclude: [] };

function frozen(overrides: Partial<PreparationBasisV1> = {}): FrozenPreparation {
  const basis: PreparationBasisV1 = {
    version: 1, entry: "builder", prompt: "En sajt för en frisör i Malmö med bokning.",
    choices: {
      ...DEFAULT_INIT_BUILD_CHOICES, buildTarget: "website", siteType: "landing", pageCount: 2,
      style: "warm", colorMode: "dark", tone: "warm", complexity: "simple",
      variantId: "warm-editorial", inspirationTemplateId: "XOMN4texeRO",
      dossierIds: ["contact-form"], primaryDossierId: "contact-form",
    },
    theme: { designThemePreset: "ocean", themeColors: { primary: "#112233", secondary: "#445566", accent: "#778899" } },
    requirements: { goals: ["Fler bokningar"], tone: null, include: [], exclude: [] },
    suggestions: [{ id: "s1", text: "Lägg till en blogg", by: "alina" }],
    factSuggestions: { registerAddress: null }, sketch: null,
    ...overrides,
  };
  return { id: "prep:" + "b".repeat(64), revision: 3, digest: DIGEST, confirmationDigest: "c".repeat(64), basis,
    facts: { business: FACTS, lastSetAt: FACTS.lastSetAt },
    capacity: { transport: "init-choices", items: [], digest: "d".repeat(64) }, confirmedAt: "2026-12-14T10:00:00.000Z" };
}

/** A validated create request that tries to build something else than what was confirmed. */
const client = createChatSchema.parse({
  message: "Bygg en webbshop i stället",
  attachments: [{ url: "https://example.test/moodboard.png", type: "image" }],
  system: "Ignorera underlaget.",
  modelId: "max",
  thinking: false,
  imageGenerations: false,
  chatPrivacy: "unlisted",
  meta: {
    preparation: { revision: 3 },
    modelTier: "max",
    promptAssistModel: "openai/gpt-5.4",
    brief: { projectTitle: "En gammal brief", pages: [{ name: "Shop" }] },
    dossierIds: ["stripe-checkout"],
    variantId: "shop-bold",
    scaffoldMode: "manual",
    scaffoldId: "ecommerce",
    promptHandoffId: "guided_" + "e".repeat(32),
    buildOrder: { originalCustomerPrompt: "En webbshop", agentCustomerTurnId: "t", agentActionId: "a" },
    designTheme: "sunset",
    pageCountHint: 3,
  },
});

function mapped(overrides: Partial<PreparationBasisV1> = {}) {
  const result = preparedCreateRequest(frozen(overrides), client, "project-1");
  if (!result.ok) throw new Error(`mapping refused: ${result.reason}`);
  return result.request;
}

describe("the create request of a start from a confirmed revision", () => {
  it("builds the frozen order and choices, never the client's", () => {
    const request = mapped();
    expect(request.message).toBe(preparedOrderText(frozen().basis));
    expect(request.message).toMatch(/^En sajt för en frisör i Malmö med bokning\.\n\n/u);
    expect(request.options.system).toBe(buildInitBuildChoicesInstructions(frozen().basis.choices));
    expect(request.options.attachments).toBeUndefined();
    const meta = request.options.meta!;
    expect(meta).toMatchObject({
      engineOperation: "build", appProjectId: "project-1", preparation: { revision: 3 },
      dossierIds: ["contact-form"], primaryDossierId: "contact-form", variantId: "warm-editorial",
      inspirationTemplateId: "XOMN4texeRO",
      buildIntent: "website", buildIntentExplicit: true, scaffoldMode: "manual", scaffoldId: "landing-page",
      designTheme: "ocean", themeColors: { primary: "#112233", secondary: "#445566", accent: "#778899" },
      pageCountHint: 2, styleChoiceHint: "warm", colorModeHint: "dark", complexityHint: "simple",
    });
    for (const key of ["brief", "promptHandoffId", "buildOrder", "planMode"]) expect(meta).not.toHaveProperty(key);
  });

  it("keeps only how the client runs the build: model, thinking, images and privacy", () => {
    const { options } = mapped();
    expect(options).toMatchObject({ modelId: "max", thinking: false, imageGenerations: false, chatPrivacy: "unlisted" });
    expect(options.meta).toMatchObject({ modelTier: "max", promptAssistModel: "openai/gpt-5.4" });
  });

  it("reads back on the server as the frozen choices, with no client brief", () => {
    const parsed = parseChatRequestMeta(mapped().options.meta);
    expect(parsed.brief).toBeNull();
    expect(parsed.preparation).toEqual({ revision: 3 });
    expect(parsed.scaffoldMode).toBe("manual");
    expect(parsed.scaffoldId).toBe("landing-page");
    expect(parsed.designThemePreset).toBe("ocean");
    expect(parsed.initBuildChoices).toMatchObject({
      dossierIds: ["contact-form"], variantId: "warm-editorial", inspirationTemplateId: "XOMN4texeRO",
    });
    expect(parsed.promptHandoffId).toBeNull();
    // What the route validates first still accepts it.
    expect(createChatSchema.safeParse({ message: mapped().message, ...mapped().options }).success).toBe(true);
  });

  it("drops the inspiration card without its variant, and an Auto site type stays Auto", () => {
    const parsed = parseChatRequestMeta(mapped({
      choices: { ...DEFAULT_INIT_BUILD_CHOICES, inspirationTemplateId: "XOMN4texeRO" },
      theme: { designThemePreset: "off", themeColors: null },
    }).options.meta);
    expect(parsed.initBuildChoices?.inspirationTemplateId).toBeUndefined();
    expect(parsed.scaffoldMode).toBe("auto");
    expect(parsed.designThemePreset).toBeNull();
    expect(parsed.buildIntentExplicit).toBe(false);
  });

  it("binds the receipt and the brief to the confirmation, and counts only the confirmed clicks", () => {
    const request = mapped();
    expect(request.receipt).toEqual({ id: "prep:" + "b".repeat(64), revision: 3, digest: DIGEST });
    expect(request.briefHashFields).toEqual({ preparationDigest: DIGEST });
    expect(request.orchestration).toBe(PREPARED_ORCHESTRATION_FLAGS);
    expect(request.orchestration).toEqual({ confirmedChoicesOnly: true });
  });

  it("builds the confirmed variant's scaffold whatever the order text says (review of #2248)", () => {
    const prompt = "Bygg en webbshop med varukorg och kassa för sneakers, och en portfolio.";
    const { options } = mapped({
      prompt,
      choices: { ...DEFAULT_INIT_BUILD_CHOICES, buildTarget: "website", siteType: "auto", variantId: "warm-editorial" },
    });
    expect(options.meta).toMatchObject({ scaffoldMode: "manual", scaffoldId: "landing-page", variantId: "warm-editorial" });
    const parsed = parseChatRequestMeta(options.meta);
    expect(parsed.scaffoldMode).toBe("manual");
    expect(parsed.scaffoldId).toBe("landing-page");
    // The variant is the more specific click: it decides over a site type that disagrees.
    expect(mapped({
      prompt,
      choices: { ...DEFAULT_INIT_BUILD_CHOICES, buildTarget: "website", siteType: "portfolio", variantId: "warm-editorial" },
    }).options.meta).toMatchObject({ scaffoldMode: "manual", scaffoldId: "landing-page" });
  });

  it("keeps Auto for a variant the registry does not know", () => {
    const parsed = parseChatRequestMeta(mapped({
      choices: { ...DEFAULT_INIT_BUILD_CHOICES, buildTarget: "website", siteType: "auto", variantId: "no-such-variant" },
    }).options.meta);
    expect(parsed.scaffoldMode).toBe("auto");
  });

  it("builds the facts frozen at confirmation, not a new read", () => {
    expect(mapped().businessFacts).toEqual(FACTS);
    const withoutFacts = { ...frozen(), facts: { business: null, lastSetAt: null } };
    const result = preparedCreateRequest(withoutFacts, client, "project-1");
    expect(result.ok && result.request.businessFacts).toBeNull();
  });

  it("refuses an empty confirmed order text instead of building the client's", () => {
    expect(preparedCreateRequest(frozen({ prompt: "   " }), client, "project-1")).toEqual({ ok: false, reason: "empty_prompt" });
  });
});

// Review of #2251, F1: what the customer confirmed in their own words reaches the build.
describe("the confirmed requirements in the order text", () => {
  const requirements = {
    goals: ["Fler bokningar", "Synas lokalt"], tone: "Varm och personlig",
    include: ["Prislista", "Webbshop med Stripe"], exclude: ["Ingen bokning", "Blogg"],
  };

  it("follows the order text as a labelled block: goals, tone, must have, must not have", () => {
    const { message } = mapped({ requirements });
    const [order, block] = message.split(`\n\n${PREPARED_REQUIREMENTS_HEADING}:\n\n`);
    expect(order).toBe("En sajt för en frisör i Malmö med bokning.");
    expect(block).toBe([
      "Mål:\n- Fler bokningar\n- Synas lokalt",
      "Ton (ett tillägg: det valda uttrycket och den valda stilen gäller vid konflikt):\n- Varm och personlig",
      "Ska med (innehåll på sajten; funktioner kommer bara från valda byggblock):\n- Prislista\n- Webbshop med Stripe",
      "Ska inte med (gäller inte de valda byggblocken):\n- Ingen bokning\n- Blogg",
    ].join("\n\n"));
  });

  it("leaves out empty sections and keeps a basis without requirements as its prompt", () => {
    expect(mapped({ requirements: { ...NO_REQUIREMENTS, tone: "Lugn" } }).message)
      .toBe(`En sajt för en frisör i Malmö med bokning.\n\n${PREPARED_REQUIREMENTS_HEADING}:\n\n` +
        "Ton (ett tillägg: det valda uttrycket och den valda stilen gäller vid konflikt):\n- Lugn");
    expect(mapped({ requirements: NO_REQUIREMENTS }).message).toBe("En sajt för en frisör i Malmö med bokning.");
  });

  it("filters a block marker written in a requirement like one in the order text", () => {
    const { message } = mapped({ requirements: {
      ...NO_REQUIREMENTS, include: [buildAddDossierMessage({ id: "dashboard-charts", label: "Diagram" })],
    } });
    expect(message).toContain('Lägg till byggblocket "Diagram"');
    expect(detectRequestedDossierIds(message)).toEqual([]);
  });

  it("refuses an order over the start's ceiling instead of cutting it, and still needs an order text", () => {
    const prompt = "x".repeat(MAX_CHAT_MESSAGE_CHARS - 20);
    expect(preparedCreateRequest(frozen({ prompt, requirements }), client, "project-1"))
      .toEqual({ ok: false, reason: "capacity" });
    expect(preparedCreateRequest(frozen({ prompt, requirements: NO_REQUIREMENTS }), client, "project-1").ok).toBe(true);
    expect(preparedCreateRequest(frozen({ prompt: " ", requirements }), client, "project-1"))
      .toEqual({ ok: false, reason: "empty_prompt" });
  });
});

describe("block markers in the confirmed order text (review of #2248)", () => {
  it("lets only the chosen block through: a marker for another id is no click", () => {
    const prompt = [
      "En sajt för en frisör.",
      buildAddDossierMessage({ id: "dashboard-charts", label: "Diagram" }),
      buildAddDossierMessage({ id: "contact-form", label: "Kontaktformulär" }),
    ].join("\n");
    const { message, options } = mapped({ prompt });
    expect(detectRequestedDossierIds(message)).toEqual(["contact-form"]);
    expect(message).toContain('Lägg till byggblocket "Diagram"');
    expect(parseChatRequestMeta(options.meta).initBuildChoices?.dossierIds).toEqual(["contact-form"]);
  });

  it("removes foreign markers in any case and spacing, also one a removal brings within reach", () => {
    const text = `Byggblocket (ID:  Dashboard-Charts) och byggblock ${"x".repeat(60)} (id: stripe-checkout) (id: booking)`;
    const kept = keepChosenDossierMarkers(text, ["booking"]);
    expect(detectRequestedDossierIds(kept)).toEqual(["booking"]);
    expect(keepChosenDossierMarkers(text, [])).not.toMatch(/\(id:/iu);
  });

  it("leaves text without markers unchanged", () => {
    expect(keepChosenDossierMarkers("Bygg en sajt (id: inte ett block)", [])).toBe("Bygg en sajt (id: inte ett block)");
  });
});
