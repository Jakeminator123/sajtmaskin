import { describe, expect, it } from "vitest";
import { adviceCandidates, buildAdviceMessages, readAdviceReply, readAdvice } from "./alina-advice";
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

describe("rosa råd", () => {
  it("använder exakt de tre synliga kortlistorna och följer separat valt hero-medium", async () => {
    const plan = await inspectInit({
      prompt: "En fotoateljé vill visa arbete och boka besök",
      scaffoldId: "base-nextjs",
    });
    expect(
      adviceCandidates(plan, "scaffold", "rosa")
        .map((c) => c.id)
        .sort(),
    ).toEqual(["base-nextjs", "landing-page"]);
    expect(
      adviceCandidates(plan, "dossiers", "rosa")
        .map((c) => c.id)
        .sort(),
    ).toEqual(["calcom-booking", "gallery-lightbox", "resend-contact-form"]);
    const cards = adviceCandidates(plan, "variant", "rosa", "base-nextjs");
    const app = { buildTarget: "app" as const, excludedDossierIds: ["gallery-lightbox" as const] };
    expect(adviceCandidates(plan, "scaffold", "rosa", undefined, app).map((c) => c.id)).toEqual(["app-shell"]);
    expect(adviceCandidates(plan, "variant", "rosa", "app-shell", app).map((c) => c.id).sort()).toEqual(["clean-utility", "soft-workspace"]);
    expect(adviceCandidates(plan, "dossiers", "rosa", undefined, app).map((c) => c.id)).not.toContain("gallery-lightbox");
    expect(cards.map((c) => c.id).sort()).toEqual(["starter-neutral", "studio-soft"]);
    expect(
      adviceCandidates(plan, "variant", "rosa")
        .map((c) => c.id)
        .sort(),
    ).toEqual(["minimalist-mag", "warm-local"]);
    const msgs = buildAdviceMessages(plan, "variant", cards, "Eva", {
      manualScaffold: "base-nextjs",
      guidance: { heroMedia: "video", heroPlacement: "below" },
    });
    expect(JSON.parse(msgs[1].content).locked).toMatchObject({
      scaffold: "base-nextjs",
      heroMedia: "video",
      heroPlacement: "below",
    });
    expect(JSON.parse(msgs[1].content).plannedPages[0].path).toBe("/");
  });
});

it("validerar bildrådet separat och behåller kundens manuella val", () => {
  const candidate = { id: "warm-local", label: "Varm", detail: "", status: "" };
  const heroSuggestion = {
    kind: "image",
    placement: "below",
    reason: "Visa en keramikkopp under introduktionen.",
  };
  const text = JSON.stringify({ choices: [card(candidate.id)], heroSuggestion });
  expect(readAdviceReply(text, [candidate], { allowHero: true })?.heroSuggestion).toEqual(
    heroSuggestion,
  );
  expect(
    readAdviceReply(text, [candidate], { allowHero: true, guidance: { heroMedia: "image" } })
      ?.heroSuggestion,
  ).toEqual(heroSuggestion);
  for (const guidance of [
    { heroPlacement: "above" },
    { heroMedia: "video" },
    { heroMedia: "image", heroPlacement: "below" },
  ] as const) {
    const result = readAdviceReply(text, [candidate], { allowHero: true, guidance });
    expect(result?.choices).toHaveLength(1);
    expect(result?.heroSuggestion).toBeUndefined();
  }
  expect(readAdvice(text, [candidate])).toBeNull();
  const invalid = JSON.stringify({
    choices: [card(candidate.id)],
    heroSuggestion: { ...heroSuggestion, kind: "poster" },
  });
  expect(
    readAdviceReply(invalid, [candidate], { allowHero: true })?.heroSuggestion,
  ).toBeUndefined();
  expect(
    readAdviceReply(JSON.stringify({ choices: [], heroSuggestion }), [candidate], {
      allowHero: true,
    })?.heroSuggestion,
  ).toBeUndefined();
});

it("läser det valfria bildrådet på första stilkortet i Alinas verkliga svarsform", () => {
  const candidates = ["warm-local", "minimalist-mag"].map((id) => ({ id, label: id, detail: "", status: "" }));
  const first = card("warm-local");
  const second = card("minimalist-mag");
  const hero = { kind: "image", placement: "below", reason: "Låt vasens yta synas efter introduktionen." };
  const body = (extra: object, last = second) => JSON.stringify({ choices: [{ ...first, ...extra }, last] });
  const nested = body({ heroSuggestion: hero });
  const parsed = readAdviceReply(nested, candidates, { allowHero: true });
  expect(parsed?.choices.map(({ id }) => id)).toEqual(["warm-local", "minimalist-mag"]);
  expect(parsed?.heroSuggestion).toEqual(hero);
  expect(readAdviceReply(nested, candidates, { allowHero: true, guidance: { heroMedia: "video" } })).toEqual({ choices: parsed!.choices });
  expect(readAdviceReply(body({ heroSuggestion: { kind: "poster" } }), candidates, { allowHero: true })).toEqual({ choices: parsed!.choices });
  const duplicate = JSON.stringify({ ...JSON.parse(nested), heroSuggestion: { ...hero, placement: "above" } });
  expect(readAdviceReply(duplicate, candidates, { allowHero: true })).toEqual({ choices: parsed!.choices });
  expect(readAdviceReply(body({ heroSuggestion: hero, other: true }), candidates, { allowHero: true })).toBeNull();
  expect(readAdviceReply(body({ heroSuggestion: hero }, card("foreign")), candidates, { allowHero: true })).toBeNull();
  expect(readAdvice(nested, candidates)).toBeNull();
});
