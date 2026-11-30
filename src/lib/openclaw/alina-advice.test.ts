import { describe, expect, it } from "vitest";
import { adviceCandidates, readAdvice } from "./alina-advice";
import { inspectInit } from "@/app/demo/builder/canvas/inspect-init";

const card = (id: string) => ({
  id,
  title: "Bild först",
  reason: "Kunden vill visa tavlor.",
  effect: "Besökaren ser ett verk direkt.",
});
describe("canvas advice against the actual planning catalog", () => {
  it("accepts two offered IDs or abstention; rejects foreign, repeated and incomplete choices", async () => {
    const plan = await inspectInit({ prompt: "En sida för en konstnär", scaffoldId: "portfolio" });
    const candidates = adviceCandidates(plan, "variant");
    expect(candidates.map((c) => c.id)).toEqual(plan.variantOptions.map((c) => c.id));
    const [first, next] = candidates;
    const parse = (...ids: string[]) =>
      readAdvice(JSON.stringify({ choices: ids.map(card) }), candidates);
    expect(parse(first.id, next.id)?.[0]).toMatchObject({
      id: first.id,
      label: first.label,
      status: first.status,
    });
    expect(parse()).toEqual([]);
    expect(parse(first.id, "foreign")).toBeNull();
    expect(parse(first.id, first.id)).toBeNull();
    expect(parse(first.id)).toBeNull();
  });
  it("keeps a chosen provider's capability locked and exposes the real demo integration boundary", async () => {
    const plan = await inspectInit({
      prompt: "Min ateljé behöver ett kontaktformulär",
      dossierIds: ["resend-contact-form"],
    });
    const candidates = adviceCandidates(plan, "dossiers");
    expect(candidates.some((c) => c.id === "resend-contact-form")).toBe(false);
    expect(candidates.some((c) => c.status.includes("Ingen tjänst är ansluten"))).toBe(true);
  });
});
