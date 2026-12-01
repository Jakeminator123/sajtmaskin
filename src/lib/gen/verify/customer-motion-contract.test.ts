import { describe, expect, it } from "vitest";
import { assessCustomerRender, createCustomerRenderPlan } from "./customer-render-evidence";
import { createCustomerMotionPlan, type CustomerMotionEvidence } from "./customer-motion-contract";

describe("explicit customer motion orders", () => {
  it("binds the Lyktrutan order to the price link and distinguishes visible focus from animation", () => {
    const prompt = "Förfina bara huvudlänken Se priser. När pekaren förs över den ska en diskret mässingsfärgad ljusreflex svepa över länken en gång på ungefär en halv sekund. Den ska kunna spela igen när pekaren lämnar och kommer tillbaka. Behåll en synlig fokusmarkering, låt länken fortsätta gå till prislistan och ge en stilla reflex vid reducerad rörelse.";
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true });
    expect(plan).toMatchObject({
      checks: [], unsupported: false,
      motion: { target: "price_anchor", route: "/", repeat: true, sweep: true,
        focus: "visible", preserveAnchor: true, reducedMotion: true },
    });
    const base = { plan, observations: [], startRoute: "/" };
    const motion: CustomerMotionEvidence = { target: "price_anchor", route: "/", hover: "observed",
      repeat: "observed", focus: "observed", reducedMotion: "observed", anchor: "observed" };
    expect(assessCustomerRender({ ...base, motion }).status).toBe("passed");
    expect(assessCustomerRender(base).status).toBe("unverified");
    expect(assessCustomerRender({ ...base, motion: { ...motion, hover: "contradicted" } }).status).toBe("mismatch");
  });

  it("limits the probe to a named brand or price link and observes keyboard motion only if requested", () => {
    expect(createCustomerMotionPlan("Ge headerloggan skimmer vid hover och skimmer vid fokus på /om."))
      .toMatchObject({ target: "brand", focus: "animated" });
    expect(createCustomerMotionPlan("Ta bort skimmer på loggan vid hover.")).toBeUndefined();
    expect(createCustomerMotionPlan("Gör loggan i ett modernt snitt så den glimmrar till när man drar musen över den."))
      .toMatchObject({ target: "brand" });
    expect(createCustomerMotionPlan("Loggan ska inte glimra när jag drar musen över den.")).toBeUndefined();
    expect(createCustomerMotionPlan("Lägg till skimmer när man hovrar.")).toBeUndefined();
  });
});
