// @vitest-environment node
import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { parseSketch } from "@/lib/alina-library/sketch/schema";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { buildAlinaPlan } from "@/lib/kostnadsfri/alina-plan";
import { buildAlinaQuestions } from "@/lib/kostnadsfri/alina-questions";
import type { AlinaCompanyFacts } from "@/lib/kostnadsfri/alina-start-prompt";
import { alinaPlanSiteFor } from "@/lib/kostnadsfri/draft-floor";
import type { QuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { preparationDigest } from "./digest";
import { basisFromQuickStart, quickStartPrefillSaveId, type QuickStartPrefillInput } from "./prefill-quick-start";
import { preparationBasisSchema } from "./schema";

// Leverans 5 PR O: the mail customer's first draft, from the start stored on
// the proposal page. Pure: no database, no model.

const site = prepareQuickSite({
  companyName: "Provekafé AB",
  industry: "Restaurang/Café",
  businessDescription: "Kafé med kaffe och bakverk.",
})!;
const questions = buildAlinaQuestions(site);
const focus = questions.find((question) => question.id === "focus")!;
const action = questions.find((question) => question.id === "action")!;
const edge = questions.find((question) => question.id === "edge")!;
const plan = buildAlinaPlan(alinaPlanSiteFor(site), []);
const company: AlinaCompanyFacts = { companyName: "Provekafé AB", industryLabel: "Kafé", place: "Göteborg" };
const address = { street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" };

function record(overrides: Partial<QuickStartRecord> = {}): QuickStartRecord {
  return {
    version: 1,
    id: "0b1c2d3e-4f50-4617-8899-aabbccddeeff",
    projectId: "project-1",
    chatId: "chat-1",
    initialVersionId: "version-1",
    answers: [],
    createdAt: 1,
    consumedAt: null,
    ...overrides,
  };
}

const input = (overrides: Partial<QuickStartPrefillInput> = {}): QuickStartPrefillInput => ({
  record: record(),
  site,
  company,
  registerAddress: address,
  ...overrides,
});

const fullRecord = () => record({
  answers: [
    { questionId: "focus", position: 1, kind: "choice", choiceId: focus.choices[0].id, label: focus.choices[0].label },
    { questionId: "action", position: 2, kind: "skipped" },
    { questionId: "edge", position: 3, kind: "text", text: "Vi bakar allt själva" },
  ],
  sections: plan.slice(0, 2).map((section) => section.id),
  style: "warm",
  look: 2,
  onePage: true,
});

describe("basisFromQuickStart", () => {
  it("writes nothing for an empty start: no answer, section, style or page tick", () => {
    expect(basisFromQuickStart(input())).toBeNull();
    // Every question skipped is no answer either, whatever the register says.
    expect(basisFromQuickStart(input({ record: record({
      answers: [
        { questionId: "focus", position: 1, kind: "skipped" },
        { questionId: "action", position: 2, kind: "skipped" },
      ],
    }) }))).toBeNull();
    // A look alone has no field in the basis.
    expect(basisFromQuickStart(input({ record: record({ look: 3 }) }))).toBeNull();
  });

  it("carries a full start: answers under their labels, sections, style, one page and the address as a suggestion", () => {
    const basis = basisFromQuickStart(input({ record: fullRecord() }))!;
    expect(focus.promptLabel).toBe("Lyft fram först");
    expect(basis).toEqual({
      version: 1,
      entry: "mail-quickstart",
      prompt: "Gör en första version av sajten för Provekafé AB (Kafé i Göteborg).",
      choices: { ...DEFAULT_INIT_BUILD_CHOICES, style: "warm", pageCount: 1 },
      // The draft's look is a layout of the mail draft, not a builder theme.
      theme: { designThemePreset: null, themeColors: null },
      requirements: {
        // The skipped question is left out; the others keep the order they were shown in.
        goals: [`Lyft fram först: ${focus.choices[0].label}`, `${edge.promptLabel}: Vi bakar allt själva`],
        tone: null,
        include: plan.slice(0, 2).map((section) => section.label),
        // Pilot 1 fynd 1: the parts the cube preselected and the company unticked, by the labels it saw.
        exclude: ["Hitta hit och öppettider", "Bokning"],
      },
      suggestions: [],
      factSuggestions: { registerAddress: { ...address, source: "register", status: "unconfirmed" } },
      sketch: expect.objectContaining({ name: company.companyName, version: 1 }),
    });
    // It is a basis the route and the service accept as it is.
    expect(preparationBasisSchema.parse(basis)).toEqual(basis);
    expect(action.promptLabel).toBe("Besökaren ska kunna");
  });

  it("is deterministic: the same start gives the same basis and digest (two tabs write one draft)", () => {
    const first = basisFromQuickStart(input({ record: fullRecord() }))!;
    const second = basisFromQuickStart(input({ record: fullRecord() }))!;
    expect(preparationDigest(second)).toBe(preparationDigest(first));
  });

  it("skips unknown values and keeps the known ones", () => {
    const basis = basisFromQuickStart(input({
      record: record({
        answers: [{ questionId: "focus", position: 1, kind: "text", text: "Kanelbullarna" }],
        sections: ["okand-del", plan[1].id],
        style: "neon" as QuickStartRecord["style"],
      }),
      registerAddress: { street: "Kafégatan 1", postalCode: "12", city: "Göteborg" },
    }))!;
    expect(basis.requirements.goals).toEqual(["Lyft fram först: Kanelbullarna"]);
    expect(basis.requirements.include).toEqual([plan[1].label]);
    // A choice the plan does not fully know names no deselection.
    expect(basis.requirements.exclude).toEqual([]);
    expect(basis.choices).toEqual(DEFAULT_INIT_BUILD_CHOICES);
    expect(basis.factSuggestions.registerAddress).toBeNull();
    // Nothing known at all is no prefill.
    expect(basisFromQuickStart(input({
      record: record({ sections: ["okand-del"], style: "neon" as QuickStartRecord["style"] }),
    }))).toBeNull();
  });

  it("strips contact details from a choice's label, as the mail's start prompt does", () => {
    const basis = basisFromQuickStart(input({
      record: record({
        answers: [
          { questionId: "focus", position: 1, kind: "choice", choiceId: "erbjudande", label: "Tårtor, ring 070-123 45 67" },
          { questionId: "edge", position: 3, kind: "text", text: "Vi bakar allt själva" },
        ],
      }),
    }))!;
    expect(basis.requirements.goals.join(" ")).not.toMatch(/070|123 45 67/);
    expect(basis.requirements.goals).toContain(`${edge.promptLabel}: Vi bakar allt själva`);
  });

  it("never puts the register's address, phone or org number in the order text", () => {
    const basis = basisFromQuickStart(input({ record: fullRecord() }))!;
    expect(basis.prompt).not.toContain("Kafégatan");
    expect(basis.prompt).not.toContain("411");
  });

  it("leaves the order text empty without the campaign's facts", () => {
    const basis = basisFromQuickStart(input({ record: fullRecord(), company: null }))!;
    expect(basis.prompt).toBe("");
    expect(basis.requirements.goals.length).toBeGreaterThan(0);
  });

  it("keeps the approved heading and motion on the editable project sketch", () => {
    const edits = { headings: [{ key: "hero-start-1", title: "Bakverk varje dag" }], motion: "minimal" as const };
    const basis = basisFromQuickStart(input({ record: { ...fullRecord(), edits } }))!;
    expect(parseSketch(basis.sketch)).toEqual(basis.sketch);
    expect(basis.sketch?.parts[0]).toMatchObject({
      title: "Bakverk varje dag", effects: [{ id: "scroll-reveal", enabled: true }],
    });
    expect(basis.sketch?.tokens.motion).toBe("minimal");
  });

  it("uses the ordered sections in the mail sketch, without reintroducing deselected sections", () => {
    const basis = basisFromQuickStart(input({ record: fullRecord() }))!;
    expect(parseSketch(basis.sketch)).toEqual(basis.sketch);
    expect(basis.sketch?.parts.map((p) => p.slot)).toEqual(["start", "utbud"]);
    expect(basis.sketch?.parts[0]?.source).toEqual({ registry: "@sajtmaskin", name: "saas-hero" });
    expect(basis.sketch?.parts.some((p) => p.slot === "bokning")).toBe(false);
  });
});

describe("quickStartPrefillSaveId", () => {
  it("is a uuid derived from the start: the same start, the same id; never the start's own id", () => {
    const id = quickStartPrefillSaveId(record().id);
    expect(z.uuid().safeParse(id).success).toBe(true);
    expect(quickStartPrefillSaveId(record().id)).toBe(id);
    expect(id).not.toBe(record().id);
    expect(quickStartPrefillSaveId("11111111-2222-4333-8444-555555555555")).not.toBe(id);
  });
});
