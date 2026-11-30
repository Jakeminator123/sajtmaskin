import { describe, expect, it } from "vitest";
import {
  readSavedGuide,
  guideOrder,
  guideHeroMediaForAdvice,
  initialGuide,
  playableVideoUrl,
  saveGuideForLogin,
} from "../_lib/rosa-guide";
import { createInitialVersion } from "../_lib/mock-data";

describe("Sparade beställningar från den tidigare rosa guiden", () => {
  it("återläser äldre skisser med en funktion och avvisar okända tillval", () => {
    const draft = initialGuide(createInitialVersion("En sida med galleri", "auto"));
    for (const extraFeatures of [undefined, ["okänd-funktion"], [draft.feature]]) {
      const address = saveGuideForLogin("En sida med galleri", draft);
      const token = new URL(address, "https://example.se").searchParams.get("resume")!;
      const key = "rosa-login:" + token;
      const saved = JSON.parse(sessionStorage.getItem(key)!);
      sessionStorage.setItem(key, JSON.stringify({ ...saved, draft: { ...saved.draft, extraFeatures } }));
      const restored = readSavedGuide(token, "https://example.se");
      if (extraFeatures === undefined) expect(restored?.draft.extraFeatures).toEqual([]);
      else expect(restored).toBeNull();
    }
  });

  it("avvisar privata eller tillfälliga filmadresser", () => {
    for (const bad of [
      "blob:https://demo.test/x",
      "http://demo.test/film.mp4",
      "https://localhost/film.mp4",
      "https://127.0.0.1/film.mp4",
      "https://x.public.blob.vercel-storage.com.evil.test/film.mp4",
    ])
      expect(playableVideoUrl(bad, "https://demo.test")).toBeNull();
  });

  it("håller orört Auto öppet och respekterar uttryckligen avböjda funktioner", () => {
    const prompt = "En textsida utan funktioner eller bilder.";
    const draft = initialGuide(createInitialVersion(prompt, "auto"));
    const order = guideOrder(prompt, draft);
    expect(order.choices).toMatchObject({ buildTarget: "auto", siteType: "auto", pageCount: 0, style: "auto", tone: "auto", hero: { kind: "none" } });
    expect(order.choices.primaryDossierId).toBeUndefined();
    expect(order.choices).toHaveProperty("excludedDossierIds", expect.arrayContaining(["gallery-lightbox", "resend-contact-form", "calcom-booking"]));
    expect(order.dossierIds).toEqual([]);
    expect(order.variantId).toBeUndefined();
  });

  it("skiljer sidhuvudets motiv från ett galleri längre ned och respekterar bildval på en textsida", () => {
    function orderFor(prompt: string) {
      return guideOrder(prompt, initialGuide(createInitialVersion(prompt, "auto")));
    }
    const gallery = orderFor("Ingen bild i sidhuvudet. Visa ett galleri med klickbara bilder längre ned.");
    expect(gallery.choices.hero).toEqual({ kind: "none" });
    expect(gallery.dossierIds).toEqual(["gallery-lightbox"]);
    expect(gallery.choices).not.toHaveProperty("excludedDossierIds");
    const image = orderFor("En textsida med en stor bild före rubriken.");
    expect(image.choices.hero).toMatchObject({ kind: "image", placement: "before-title" });
    expect(image.dossierIds).toEqual([]);
    expect(image.choices).not.toHaveProperty("excludedDossierIds");
    const neutral = orderFor("En sida med våra öppettider.");
    expect(neutral.dossierIds).toEqual([]);
    expect(neutral.choices.hero).toBeUndefined();
    expect(neutral.choices).not.toHaveProperty("excludedDossierIds");
    const footer = orderFor("Inga bilder i sidfoten. En startsida med öppettider.");
    expect(footer.choices.hero).toBeUndefined();
    expect(footer.choices).not.toHaveProperty("excludedDossierIds");
  });

  it("tar med katalogbilden när kunden bekräftar den eller flyttar den", () => {
    const prompt = "Visa programmet för vår konferens.";
    const draft = initialGuide(createInitialVersion(prompt, "auto"));
    expect(draft.hero.kind).toBe("image");
    expect(guideOrder(prompt, draft).choices.hero).toBeUndefined();
    const withoutFilm = "Visa programmet för vår konferens utan video.";
    const imageSuggestion = initialGuide(createInitialVersion(withoutFilm, "auto"));
    expect(guideHeroMediaForAdvice(withoutFilm, imageSuggestion)).toBe("image");
    expect(guideOrder(withoutFilm, imageSuggestion).choices.hero).toBeUndefined();
    expect(guideOrder(prompt, { ...draft, mediaFrom: "customer" }).choices.hero).toEqual(draft.hero);
    if (draft.hero.kind !== "image") throw new Error("Skissen ska innehålla en exempelbild");
    const moved = { ...draft.hero, placement: "after-title" as const };
    expect(guideOrder(prompt, { ...draft, placementFrom: "customer", hero: moved }).choices.hero).toEqual(moved);
  });

  it("återställer äldre kataloggissningar efter negation och bevarar uttryckliga medieval", () => {
    const prompt = "En textsida utan bilder eller galleri. Besökaren ska boka en tid.";
    for (const mediaFrom of ["catalog", "customer"] as const) {
      const draft = initialGuide(createInitialVersion("Varm hemsida med galleri", "auto"), "site");
      const token = crypto.randomUUID();
      saveGuideForLogin(prompt, draft, token);
      const key = "rosa-login:" + token;
      const previous = JSON.parse(sessionStorage.getItem(key)!);
      delete previous.draft.target;
      delete previous.draft.excludedFeatures;
      previous.draft.mediaFrom = mediaFrom;
      sessionStorage.setItem(key, JSON.stringify(previous));
      const restored = readSavedGuide(token, "https://demo.se")!;
      expect(restored.draft.feature).toBe("calcom-booking");
      expect(restored.draft.hero.kind).toBe(mediaFrom === "customer" ? "image" : "none");
    }
  });

  it.each([
    { prompt: "Ingen bokning. Besökaren ska skicka en förfrågan.", saved: "calcom-booking", expected: "resend-contact-form", excluded: ["calcom-booking"] },
    { prompt: "Inget kontaktformulär. Visa öppettider.", saved: "resend-contact-form", expected: "none", excluded: ["resend-contact-form"] },
    { prompt: "Galleri, utan bokning.", saved: "calcom-booking", expected: "calcom-booking", excluded: [] },
  ])("rättar enbart ett negerat förval från äldre guider: $prompt", ({ prompt, saved, expected, excluded }) => {
    const token = crypto.randomUUID();
    saveGuideForLogin(prompt, initialGuide(createInitialVersion(prompt, "auto"), "site"), token);
    const key = "rosa-login:" + token;
    const record = JSON.parse(sessionStorage.getItem(key)!);
    delete record.draft.target;
    delete record.draft.excludedFeatures;
    record.draft.feature = saved;
    sessionStorage.setItem(key, JSON.stringify(record));
    const draft = readSavedGuide(token, "https://demo.se")!.draft;
    expect(draft.feature).toBe(expected);
    expect(draft.excludedFeatures).toEqual(excluded);
  });

  it("återställer ett nutida uttryckligt återval även när ursprungsprompten avböjde det", () => {
    const prompt = "Ingen bokning. Besökaren ska skicka en förfrågan.";
    const draft = initialGuide(createInitialVersion(prompt, "auto"), "site");
    const token = crypto.randomUUID();
    saveGuideForLogin(prompt, { ...draft, feature: "calcom-booking", excludedFeatures: ["resend-contact-form"] }, token);
    const restored = readSavedGuide(token, "https://demo.se")!.draft;
    expect(guideOrder(prompt, restored)).toMatchObject({ dossierIds: ["calcom-booking"], choices: {
      primaryDossierId: "calcom-booking", excludedDossierIds: ["resend-contact-form"],
    } });
  });
});
