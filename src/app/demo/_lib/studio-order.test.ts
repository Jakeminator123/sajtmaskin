import { afterEach, expect, it } from "vitest";
import { POST } from "@/app/api/demo/studio-plan/route";
import { prepareGuidedChoices } from "@/lib/builder/guided-build-choices";
import { SITE_TYPE_SCAFFOLD_IDS } from "@/lib/builder/init-build-choices";
import { getVariantById } from "@/lib/gen/scaffold-variants/registry";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { applyFollowUp, createInitialVersion } from "./mock-data";
import { deliveryDraftKey, sketchOrder, type StudioProposal } from "./studio-order";
import { readSketch, saveSketch } from "./studio-storage";

afterEach(() => sessionStorage.clear());
const idea = "En sajt som heter Bankkollen där besökare kan jämföra och betygsätta banker.";

it("överlämnar samma typsnitt, rubrik och kontokrav som kunden valde i skissen", async () => {
  const result = await POST(new Request("http://localhost/api/demo/studio-plan", {
    method: "POST", body: JSON.stringify({ prompt: idea, buildIntent: "website" }),
  }));
  expect(result.status).toBe(200);
  const plan: StudioProposal = await result.json();
  const design = plan.designs.find((d) => d.id === plan.alternativeId)!;
  const edited = applyFollowUp(createInitialVersion(idea, "auto"), "Jämför banker på dina villkor", "hero", 2, true);
  const chosen = { ...edited, sketchChoices: { ...edited.sketchChoices!, design, access: "account" as const } };
  const order = sketchOrder(chosen, "site");
  const persisted = prepareGuidedChoices(order);
  expect(persisted).toMatchObject({ buildTarget: "website", variantId: design.id, dossierIds: ["supabase-auth"] });
  expect(SITE_TYPE_SCAFFOLD_IDS[persisted.siteType as keyof typeof SITE_TYPE_SCAFFOLD_IDS]).toBe(design.scaffoldId);
  expect(getVariantById(getScaffoldById(design.scaffoldId)?.id, design.id)?.fontPairings[0]?.heading).toBe(design.headingFont);
  expect(order.prompt).toContain(idea);
  expect(order.prompt).toContain(design.headingFont);
  expect(order.prompt).toContain(edited.content.hero.title);
  saveSketch(deliveryDraftKey("bank", "owner"), chosen, "site");
  expect(readSketch(deliveryDraftKey("bank", "owner"))?.version.sketchChoices).toEqual(chosen.sketchChoices);
  expect(readSketch(deliveryDraftKey("annan", "owner"))).toBeNull();
  const open = sketchOrder(applyFollowUp(chosen, "Jag vill att alla ska kunna lämna omdömen utan konto.", null), "site");
  expect(prepareGuidedChoices(open).excludedDossierIds).toEqual(["clerk-auth", "supabase-auth"]);
  expect(prepareGuidedChoices(open).dossierIds).toBeUndefined();
});

it("överför uttryckliga kontoval även när kunden skriver dem utan att klicka på ett kort", () => {
  const first = createInitialVersion(idea + " Låt besökare lämna omdömen utan konto.", "auto");
  expect(prepareGuidedChoices(sketchOrder(first)).excludedDossierIds).toEqual(["clerk-auth", "supabase-auth"]);
  const account = applyFollowUp(first, "Besökarna ska logga in för att lämna omdömen.", null);
  expect(prepareGuidedChoices(sketchOrder(account)).dossierIds).toContain("supabase-auth");
  const open = applyFollowUp(createInitialVersion(idea, "auto"), "Låt besökarna delta utan konto.", null);
  expect(prepareGuidedChoices(sketchOrder(open)).excludedDossierIds).toContain("clerk-auth");
});
