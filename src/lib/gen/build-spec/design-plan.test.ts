import { describe, expect, it } from "vitest";
import {
  buildVersionDesignPlanPart,
  readVersionDesignPlan,
  type CustomerDesignDecision,
  type DesignComposition,
} from "@/lib/builder/design-plan";
import { readCustomerIntentForPrompt } from "@/lib/builder/customer-intent";
import { formatVersionDesignPlan, resolveBuildDesignPlan } from "./design-plan";

const imageLed: DesignComposition = {
  direction: "image-led",
  opening: "Matsalen i kvällsljus",
  primaryAction: "Se menyn",
  visualRole: "Miljöfotot ger en känsla för lokalen",
  mobile: "Rubrik, knapp och sedan miljöfoto",
  sectionOrder: ["Matsalen", "Meny", "Öppettider"],
  rhythm: "Lugn öppning och snabbare meny",
  signature: "Ljusbordet återkommer som detalj i menyn",
};
const typeLed: DesignComposition = {
  ...imageLed,
  direction: "type-led",
  opening: "Kvällens råvaror i stor typografi",
  visualRole: "Rubriken bär hela öppningen",
  mobile: "En typografisk stapel följd av kvällens meny",
  sectionOrder: ["Kvällens råvaror", "Meny", "Öppettider"],
  signature: "Veckodagen fungerar som typografisk avdelare",
};
const basic = {
  brief: {
    brandName: "Kajkrogen",
    primaryCallToAction: "Se menyn",
    designCompositions: [imageLed, typeLed],
  },
  decisions: [],
  excludedCapabilities: ["booking"],
  assets: [{ kind: "image", label: "matsal.jpg" }] as const,
  routes: ["/"],
  mode: "init",
  considerCompositions: true,
} as const;
const initial = { ...basic, assets: [...basic.assets], routes: ["/"], excludedCapabilities: ["booking"] };

describe("version design plans", () => {
  it("uses the chosen composition with one revision and keeps the same customer action and assets", () => {
    const choice: CustomerDesignDecision = {
      action: "change",
      aspect: "composition",
      route: "/",
      section: "Öppningen",
      description: "Öppna med typografi",
      evidence: "Välj en typografisk öppning",
      direction: "type-led",
    };
    const recommended = resolveBuildDesignPlan(initial);
    const selection = resolveBuildDesignPlan({ ...initial, decisions: [choice] });
    expect(recommended).toMatchObject({ origin: "model", composition: imageLed });
    expect(selection).toMatchObject({ origin: "customer", composition: typeLed, site: "Kajkrogen", assets: basic.assets });
    expect(recommended?.revision).not.toEqual(selection?.revision);
    if (!selection) throw new Error("Missing design plan");
    const prompt = formatVersionDesignPlan(selection, { inherit: false, currentDecisions: [choice] });
    expect(prompt).toContain(selection.revision);
    expect(prompt).toContain(typeLed.opening);
    expect(prompt).not.toContain(imageLed.opening);
    const parts = [buildVersionDesignPlanPart("v2", selection)];
    expect(readVersionDesignPlan(parts, "v2")).toEqual(selection);
    expect(readVersionDesignPlan(parts, "v1")).toBeNull();
    expect(readVersionDesignPlan([...parts, ...parts], "v2")).toBeNull();
  });

  it("uses the exact base design revision during a fact edit and retains prior exclusions", () => {
    const priorPlan = resolveBuildDesignPlan(initial);
    const retained = resolveBuildDesignPlan({
      ...initial, priorPlan, mode: "followUp", considerCompositions: false,
    });
    expect(retained).toBe(priorPlan);
    const prompt = formatVersionDesignPlan(retained, { inherit: true, currentDecisions: [] });
    expect(prompt).toContain("Keep their typography, palette, media, composition and section order");
    expect(prompt).toContain('"booking"');
  });

  it("keeps a requested booking action and preserves independent choices when booking is removed", () => {
    const option = { ...typeLed, primaryAction: "Boka bord", signature: "En Boka bord-knapp",
      sectionOrder: ["Meny", "Boka bord", "Öppettider"] };
    const brief = { ...initial.brief, primaryCallToAction: "Boka bord", designCompositions: [option] };
    const booked = resolveBuildDesignPlan({ ...initial, brief, excludedCapabilities: [] });
    expect(booked?.composition).toEqual(option);
    const noBooking = resolveBuildDesignPlan({ ...initial, brief, priorPlan: booked, mode: "followUp",
      considerCompositions: false });
    expect(noBooking?.composition).toMatchObject({ direction: "type-led", opening: typeLed.opening,
      sectionOrder: ["Meny", "Öppettider"], mobile: typeLed.mobile });
    expect(noBooking?.composition?.signature).not.toContain("Boka bord");
    expect(noBooking?.primaryAction).toBeNull();
    expect(noBooking?.revision).not.toBe(booked?.revision);
    const withMenu = resolveBuildDesignPlan({ ...initial, brief: { ...brief,
      designCompositions: [{ ...option, primaryAction: "Se menyn" }] } });
    expect(withMenu?.primaryAction).toBe("Se menyn");
    expect(withMenu?.composition?.primaryAction).toBe("Se menyn");
  });

  it("uses saved files as the source for legacy versions with no recorded choices", () => {
    const legacy = resolveBuildDesignPlan({
      ...initial, mode: "followUp", considerCompositions: false,
    });
    expect(legacy).toMatchObject({ origin: "version", composition: null, excludedCapabilities: ["booking"] });
    expect(formatVersionDesignPlan(legacy, { inherit: true, currentDecisions: [] }))
      .toContain("Use the existing page and stylesheet");
  });

  it("only attributes a design decision to the customer when the evidence is in the order", () => {
    const source = "Ändra fredagens öppettid till 20.00.";
    const result = readCustomerIntentForPrompt({
      subject: null,
      requested: [],
      excluded: [],
      preserve: [],
      references: [],
      designDecisions: [{
        action: "change", aspect: "typography", route: "/", section: null,
        description: "Sätt allt i Inter", evidence: "Sätt Inter", direction: null,
      }],
    }, source);
    expect(result?.designDecisions).toEqual([]);
  });
});
