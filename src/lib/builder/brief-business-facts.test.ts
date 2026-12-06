import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUSINESS_FACTS_DEFAULTS,
  type BusinessFactsPersisted,
} from "@/lib/projects/business-facts-schema";
import {
  BRIEF_BUSINESS_FACTS_HEADING,
  briefBusinessFactsCacheExtras,
  formatBusinessFactsForBrief,
} from "./brief-business-facts";

const generateObjectMock = vi.hoisted(() => vi.fn());

const PHONE_ONLY: BusinessFactsPersisted = {
  ...structuredClone(BUSINESS_FACTS_DEFAULTS),
  contact: { phone: "070-123 45 67", email: null, orgNumber: null, address: null },
};

const FULL: BusinessFactsPersisted = {
  hours: {
    mode: "regular",
    week: {
      mon: { closed: false, open: "07:00", close: "16:00" },
      tue: { closed: false, open: "07:00", close: "16:00" },
      wed: { closed: false, open: "07:00", close: "16:00" },
      thu: { closed: false, open: "07:00", close: "16:00" },
      fri: { closed: false, open: "07:00", close: "16:00" },
      sat: { closed: true },
      sun: { closed: true },
    },
  },
  contact: {
    phone: "070-123 45 67",
    email: "info@eriksbygg.se",
    orgNumber: null,
    address: { street: "Verkstadsgatan 4", postalCode: "753 20", city: "Uppsala" },
  },
  lastSetAt: "2026-12-06T10:00:00.000Z",
};

describe("formatBusinessFactsForBrief (H15)", () => {
  it("adds nothing when the customer stated no facts", () => {
    expect(formatBusinessFactsForBrief(null)).toBeNull();
    expect(formatBusinessFactsForBrief(structuredClone(BUSINESS_FACTS_DEFAULTS))).toBeNull();
    expect(briefBusinessFactsCacheExtras(null)).toEqual({});
  });

  it("lists only the fields the customer filled in, labelled as confirmed", () => {
    const block = formatBusinessFactsForBrief(PHONE_ONLY)!;
    expect(block.startsWith(BRIEF_BUSINESS_FACTS_HEADING)).toBe(true);
    expect(block).toContain("- Phone: 070-123 45 67");
    expect(block).not.toMatch(/- (E-mail|Address|Opening hours|Org\.nr):/);
    expect(block).toContain("never invent or complete it");
  });

  it("writes every stated fact verbatim, with hours in the portal's own wording", () => {
    const block = formatBusinessFactsForBrief(FULL)!;
    expect(block).toContain("- Phone: 070-123 45 67");
    expect(block).toContain("- E-mail: info@eriksbygg.se");
    expect(block).toContain("- Address: Verkstadsgatan 4, 753 20 Uppsala");
    expect(block).toContain("- Opening hours: Måndag–Fredag 07:00–16:00; Lördag–Söndag Stängt");
    expect(block).not.toContain("Org.nr");
  });

  it("gives two projects with different facts different cache identities", () => {
    expect(briefBusinessFactsCacheExtras(PHONE_ONLY)).not.toEqual(briefBusinessFactsCacheExtras(FULL));
  });
});

describe("generateSiteBriefObject reads Företagsuppgifter (H15)", () => {
  afterEach(() => {
    vi.resetModules();
  });

  async function loadModule() {
    vi.resetModules();
    generateObjectMock.mockReset();
    vi.doMock("ai", () => ({ generateObject: generateObjectMock }));
    vi.doMock("./direct-model", () => ({
      createDirectModel: () => ({ provider: "mock-model" }),
      getTemperatureConfig: () => ({}),
    }));
    vi.doMock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: vi.fn() }));
    vi.doMock("@/lib/utils/debug", () => ({ debugLog: () => undefined, errorLog: () => undefined }));
    vi.doMock("@/lib/logging/dev-log", () => ({ devLogAppend: () => undefined }));
    return import("./site-brief-generation");
  }

  it("puts the confirmed facts in the brief's planning context and its trace identity", async () => {
    const mod = await loadModule();
    generateObjectMock.mockResolvedValue({ object: { projectTitle: "Eriks Bygg", pages: [] }, usage: {} });
    const base = { prompt: "Eriks Bygg, snickare i Uppsala", normalizedModel: "openai/gpt-6.2-sol", imageGenerations: false };

    const withFacts = await mod.generateSiteBriefObject({ ...base, businessFacts: FULL });
    const withoutFacts = await mod.generateSiteBriefObject(base);

    const [factsCall, plainCall] = generateObjectMock.mock.calls.map(([call]) => String(call.messages[0].content));
    expect(factsCall).toContain(formatBusinessFactsForBrief(FULL)!);
    expect(factsCall.indexOf("ORIGINAL CUSTOMER ORDER")).toBeLessThan(factsCall.indexOf(BRIEF_BUSINESS_FACTS_HEADING));
    expect(plainCall).not.toContain(BRIEF_BUSINESS_FACTS_HEADING);
    expect(withFacts.trace.promptHash).not.toBe(withoutFacts.trace.promptHash);
  });
});
