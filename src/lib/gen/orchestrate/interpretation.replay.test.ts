/**
 * Replay of recorded interpretations F1–F14 (plan
 * docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §7) through the
 * validator, plus per-claim grounding against today's all-or-nothing reader.
 */
import { describe, expect, it } from "vitest";
import { customerIntentV2OutputSchema, readCustomerIntentForPrompt } from "@/lib/builder/customer-intent";
import fixtures from "./interpretation-replay.fixtures.json";
import { selectedInterpretationIds, validateInterpretation } from "./interpretation";

type Expectation = {
  add?: string[]; modify?: string[]; keep?: string[]; remove?: string[]; suggestions?: string[]; dropped?: string[];
  providers?: Record<string, string>; turnKind?: string; addsUi?: boolean; forbidsChanges?: boolean;
  acceptsProposalId?: string; dataMode?: string | null; source?: string;
};
type ReplayCase = { id: string; prompt: string; present: string[]; candidate: unknown; expect: Expectation };

const cases = fixtures.cases as ReplayCase[];

describe("interpretation replay F1–F14", () => {
  it("covers every follow-up case in the plan", () => {
    expect(cases.map(({ id }) => id)).toEqual(Array.from({ length: 14 }, (_, index) => `F${index + 1}`));
  });

  it.each(cases.filter(({ candidate }) => candidate !== null).map((replay) => [replay.id, replay] as const))(
    "%s: the recorded answer fits the v2 output schema",
    (_id, { candidate }) => {
      expect(customerIntentV2OutputSchema.safeParse(candidate).success).toBe(true);
    },
  );

  it.each(cases.map((replay) => [replay.id, replay] as const))("%s", (_id, { prompt, present, candidate, expect: want }) => {
    const result = validateInterpretation({ candidate, originalCustomerPrompt: prompt, presentCapabilities: present, source: "intent" });
    expect(result).toMatchObject({
      source: want.source ?? "intent",
      add: want.add ?? [],
      modify: want.modify ?? [],
      keep: want.keep ?? [],
      remove: want.remove ?? [],
      suggestions: want.suggestions ?? [],
      dropped: want.dropped ?? [],
      providers: want.providers ?? {},
      dataMode: want.dataMode ?? null,
    });
    if (want.turnKind) expect(result.turn?.kind).toBe(want.turnKind);
    if (want.addsUi !== undefined) expect(result.turn?.addsUi).toBe(want.addsUi);
    if (want.forbidsChanges !== undefined) expect(result.turn?.forbidsChanges).toBe(want.forbidsChanges);
    if (want.acceptsProposalId) expect(result.turn?.acceptsProposalId).toBe(want.acceptsProposalId);
  });

  it("F1 without file evidence: modify becomes add with the same quote", () => {
    const f1 = cases.find(({ id }) => id === "F1")!;
    const result = validateInterpretation({ candidate: f1.candidate, originalCustomerPrompt: f1.prompt, presentCapabilities: [], source: "intent" });
    expect(result).toMatchObject({ add: ["booking"], modify: [] });
  });

  it("F2: keep selects no new carousel", () => {
    const f2 = cases.find(({ id }) => id === "F2")!;
    const result = validateInterpretation({ candidate: f2.candidate, originalCustomerPrompt: f2.prompt, presentCapabilities: f2.present, source: "intent" });
    expect(selectedInterpretationIds(result)).toEqual([]);
  });

  it("F14: a timeout adds nothing, removes nothing and keeps clicks", () => {
    const f14 = cases.find(({ id }) => id === "F14")!;
    expect(validateInterpretation({ candidate: null, originalCustomerPrompt: f14.prompt, presentCapabilities: f14.present, source: "intent" }))
      .toMatchObject({ source: "fallback", add: [], modify: [], keep: [], remove: [], suggestions: [], dropped: [] });
    expect(validateInterpretation({ candidate: null, originalCustomerPrompt: f14.prompt, clickedCapabilities: ["maplibre-map"], source: "intent" }))
      .toMatchObject({ source: "fallback", add: ["map-display"] });
  });
});

describe("validator rules (§5.5)", () => {
  const prompt = "Lägg till ett kontaktformulär. Inga betalningar.";
  const claim = (capability: string, evidence: string, extra: Record<string, unknown> = {}) =>
    ({ capability, description: capability, evidence, ...extra });
  const intent = (requested: unknown[], excluded: unknown[] = [], extra: Record<string, unknown> = {}) =>
    ({ subject: null, requested, excluded, preserve: [], references: [], ...extra });

  it("grades each claim: one ungrounded line no longer drops the grounded ones", () => {
    const candidate = intent([
      claim("contact-form", "Lägg till ett kontaktformulär"),
      claim("map-display", "Hitta hit-karta"),
      claim("visual-3d", "en 3D-scen"),
    ]);
    // Today's reader rejects the whole interpretation.
    expect(readCustomerIntentForPrompt(candidate, prompt)).toBeNull();
    expect(validateInterpretation({ candidate, originalCustomerPrompt: prompt, source: "intent" })).toMatchObject({
      add: ["contact-form"],
      suggestions: ["map-display", "visual-3d"],
      dropped: ["map-display:ungrounded", "visual-3d:ungrounded"],
    });
  });

  it("drops unknown ids and providers outside the capability", () => {
    const candidate = intent([
      claim("teleportation", "Lägg till ett kontaktformulär"),
      claim("contact-form", "Lägg till ett kontaktformulär", { provider: "stripe-checkout" }),
    ]);
    expect(validateInterpretation({ candidate, originalCustomerPrompt: prompt, source: "intent" })).toMatchObject({
      add: [], dropped: ["contact-form:provider_mismatch", "unknown:unknown_id"],
    });
  });

  it("keeps an ungrounded exclusion as a veto that removes nothing present", () => {
    const candidate = intent([claim("payments", "Lägg till ett kontaktformulär")], [claim("payments", "utan kassa")]);
    expect(validateInterpretation({ candidate, originalCustomerPrompt: prompt, presentCapabilities: ["payments"], source: "intent" }))
      .toMatchObject({ add: [], remove: [], vetoed: ["payments"], dropped: ["payments:ungrounded_exclusion"] });
    const grounded = intent([], [claim("payments", "Inga betalningar")]);
    expect(validateInterpretation({ candidate: grounded, originalCustomerPrompt: prompt, presentCapabilities: ["payments"], source: "intent" }))
      .toMatchObject({ remove: ["payments"], vetoed: [] });
  });

  it("lets a click win over an exclusion and accepts only suggestable suggestions", () => {
    const candidate = intent([], [claim("map-display", "Inga betalningar")], {
      suggestions: [{ capability: "theme-toggle", reason: "x" }, { capability: "gallery-lightbox", reason: "y" }],
    });
    expect(validateInterpretation({
      candidate, originalCustomerPrompt: prompt, clickedCapabilities: ["maplibre-map"], source: "intent",
    })).toMatchObject({ add: ["map-display"], remove: [], suggestions: ["gallery-lightbox"], dropped: ["theme-toggle:not_suggestable"] });
  });

  it("follows today's couplings: physics-3d brings visual-3d, no shop removes payments", () => {
    const order = "Bygg en 3D-scen där bollar studsar med fysik. Ingen webbshop.";
    const candidate = intent(
      [claim("physics-3d", "bollar studsar med fysik")],
      [claim("ecommerce", "Ingen webbshop")],
    );
    expect(validateInterpretation({ candidate, originalCustomerPrompt: order, source: "brief" }))
      .toMatchObject({ source: "brief", add: ["physics-3d", "visual-3d"], remove: ["ecommerce", "payments"] });
  });

  it("does not let an excluded physics-3d pull in visual-3d (review S2)", () => {
    const order = "Bollar som studsar med fysik. Nej, ingen fysik ändå.";
    const grounded = intent(
      [claim("physics-3d", "Bollar som studsar med fysik")],
      [claim("physics-3d", "ingen fysik ändå")],
    );
    expect(validateInterpretation({ candidate: grounded, originalCustomerPrompt: order, source: "intent" }))
      .toMatchObject({ add: [], remove: ["physics-3d"] });
    const ungroundedNo = intent(
      [claim("physics-3d", "Bollar som studsar med fysik")],
      [claim("physics-3d", "kunden ville inte ha fysik")],
    );
    expect(validateInterpretation({ candidate: ungroundedNo, originalCustomerPrompt: order, source: "intent" }))
      .toMatchObject({ add: [], vetoed: ["physics-3d"] });
  });

  it("reads a v1 interpretation (no v2 fields) as adds", () => {
    const candidate = intent([claim("contact-form", "Lägg till ett kontaktformulär")]);
    expect(validateInterpretation({ candidate, originalCustomerPrompt: prompt, source: "brief" }))
      .toMatchObject({ add: ["contact-form"], turn: null, dataMode: null, suggestions: [] });
  });
});
