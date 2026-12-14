import { describe, expect, it } from "vitest";
import { DEFAULT_INIT_BUILD_CHOICES, type InitBuildChoices } from "@/lib/builder/init-build-choices";
import { parseChatRequestMeta } from "./parse-chat-request-meta";
import { restoreGuidedInit } from "./restore-guided-init";

/** The guided order as saved: a landing page in «warm» with a card under its variant. */
const order: InitBuildChoices = {
  ...DEFAULT_INIT_BUILD_CHOICES,
  siteType: "landing",
  style: "warm",
  variantId: "landing-warm",
  inspirationTemplateId: "XOMN4texeRO",
};

function restore(raw: Record<string, unknown>) {
  return restoreGuidedInit(order, raw, parseChatRequestMeta(raw), undefined).parsedMeta.initBuildChoices;
}

describe("restoreGuidedInit: the order's card follows its variant (krav från #2247)", () => {
  it("keeps the order's variant and card when the start click leaves them alone", () => {
    expect(restore({})).toMatchObject({ variantId: "landing-warm", inspirationTemplateId: "XOMN4texeRO" });
    expect(restore({ variantId: "landing-warm" })).toMatchObject({ variantId: "landing-warm", inspirationTemplateId: "XOMN4texeRO" });
  });

  it("drops the order's card when the click picks another variant", () => {
    const merged = restore({ variantId: "landing-bold" });
    expect(merged?.variantId).toBe("landing-bold");
    expect(merged).not.toHaveProperty("inspirationTemplateId");
  });

  it("takes the click's own card with the click's variant", () => {
    expect(restore({ variantId: "landing-bold", inspirationTemplateId: "Abc123" }))
      .toMatchObject({ variantId: "landing-bold", inspirationTemplateId: "Abc123" });
  });

  it.each([
    ["another style", { styleChoiceHint: "bold" }],
    ["another site type", { scaffoldMode: "manual", scaffoldId: "portfolio" }],
  ])("drops the order's card when the click picks %s", (_label, raw) => {
    expect(restore(raw)).not.toHaveProperty("inspirationTemplateId");
  });
});
