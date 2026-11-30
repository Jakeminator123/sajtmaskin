import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DemoSession, useDemoWorkspace } from "./demo-session";
import { RosaGuidance } from "./rosa-guidance";
import { useGuideVideo } from "./use-guide-video";
import { SiteMock } from "./site-mock";
import {
  DEMO_FILM,
  consumeGuideAfterLogin,
  guideOrder,
  guideHeroMediaForAdvice,
  initialGuide,
  playableVideoUrl,
  saveGuideForLogin,
} from "../_lib/rosa-guide";
import { createInitialVersion } from "../_lib/mock-data";

const order = vi.fn();
function WorkspaceExample({ live = false }: { live?: boolean }) {
  const { guideDraft, patchGuide, activeVersion, alinaRun } = useDemoWorkspace();
  const video = useGuideVideo(alinaRun, guideDraft, patchGuide);
  if (!guideDraft || !activeVersion) return null;
  return (
    <>
      <RosaGuidance
        draft={guideDraft}
        onChange={patchGuide}
        prompt={activeVersion.prompt}
        brand={activeVersion.content.brand}
        adviceAccess={live ? "available" : "offline"}
        building={false}
        video={video}
        buildError=""
        onBuild={() => order(guideOrder(activeVersion.prompt, guideDraft))}
      />
      <SiteMock
        version={activeVersion}
        guide={{
          draft: guideDraft,
          onPlacement: (placement) => {
            if (guideDraft.hero.kind !== "none") patchGuide({ placementFrom: "customer", hero: { ...guideDraft.hero, placement } });
          },
        }}
      />
      <button
        onClick={() => {
          const address = saveGuideForLogin(activeVersion.prompt, guideDraft);
          const token = new URL(address, "https://example.se").searchParams.get("resume")!;
          const restored = consumeGuideAfterLogin(token, "https://example.se");
          order(
            restored && guideOrder(restored.prompt, restored.draft),
            consumeGuideAfterLogin(token, "https://example.se"),
          );
        }}
      >
        Prova återgång
      </button>
    </>
  );
}

describe("Rosa guidning på kundens exempelsajt", () => {
  beforeEach(() => {
    order.mockReset();
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value() {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value() {
        this.removeAttribute("open");
      },
    });
  });
  it("visar de tre besluten i samma skiss och skickar deras verkliga ID:n vid ett uttryckligt byggbeslut", () => {
    const { container } = render(
      <DemoSession>
        <WorkspaceExample />
      </DemoSession>,
    );
    const guide = within(screen.getByRole("region", { name: "Rosa guidning" }));
    const nav = within(screen.getByRole("navigation", { name: "Val i skissen" }));
    expect(guide.queryByRole("button", { name: "Bygg kundsajten" })).toBeNull();
    fireEvent.click(guide.getByRole("button", { name: /Tre sidor med meny/ }));
    expect(container.querySelector('[data-sid="offer"]')).toBeNull();
    const siteMenu = within(screen.getByRole("navigation", { name: "Kundsajtens meny" }));
    fireEvent.click(siteMenu.getByRole("button", { name: "Från disken" }));
    expect(container.querySelector('[data-sid="offer"]')).toBeTruthy();
    fireEvent.click(siteMenu.getByRole("button", { name: "Kaffekoppen" }));
    fireEvent.click(nav.getByRole("button", { name: "Besökarfunktion" }));
    fireEvent.click(guide.getByRole("button", { name: /Bläddra bland bilder/ }));
    fireEvent.click(screen.getByRole("button", { name: "Öppna miljön" }));
    const lightbox = within(screen.getByRole("dialog", { name: "Bildvisare" }));
    fireEvent.click(lightbox.getByRole("button", { name: "Nästa bild" }));
    expect(lightbox.getByRole("img", { name: "Detaljen" })).toBeTruthy();
    fireEvent.click(lightbox.getByRole("button", { name: "Stäng bildvisaren" }));
    fireEvent.click(nav.getByRole("button", { name: "Utseende" }));
    fireEvent.click(guide.getByRole("button", { name: /Ljus och avskalad/ }));
    fireEvent.click(guide.getByRole("button", { name: "Video" }));
    const video = () => screen.getByLabelText("Startsidans video");
    const title = screen.getByRole("heading", { level: 1 });
    expect(video().getAttribute("src")).toBe(DEMO_FILM);
    expect(video().compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Flytta video/ }));
    expect(title.compareDocumentPosition(video()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const data = new Map<string, string>();
    const transfer = {
      setData: (key: string, value: string) => data.set(key, value),
      getData: (key: string) => data.get(key),
    };
    fireEvent.dragStart(screen.getByRole("button", { name: /Flytta video/ }), {
      dataTransfer: transfer,
    });
    fireEvent.drop(screen.getByText("Släpp före rubriken"), { dataTransfer: transfer });
    expect(video().compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(guide.getByRole("button", { name: "Tillbaka" }));
    expect(
      guide.getByRole("button", { name: /Bläddra bland bilder/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(nav.getByRole("button", { name: "Utseende" }));
    expect(order).not.toHaveBeenCalled();
    const summary = within(guide.getByRole("region", { name: "Din beställning" }));
    expect(summary.getByText("Tre sidor med meny")).toBeTruthy();
    expect(summary.getByText("Bläddra bland bilder")).toBeTruthy();
    expect(summary.getByText("Ljus och avskalad")).toBeTruthy();
    expect(summary.getByText("Video före rubriken")).toBeTruthy();
    fireEvent.click(guide.getByRole("button", { name: "Bygg kundsajten" }));
    const expected = expect.objectContaining({
      prompt: expect.stringContaining("Kaffekoppen"),
      dossierIds: ["gallery-lightbox"],
      variantId: "starter-neutral",
      choices: expect.objectContaining({
        pageCount: 3,
        siteType: "starter",
        style: "minimal",
        hero: { kind: "video", url: DEMO_FILM, placement: "before-title" },
      }),
    });
    expect(order).toHaveBeenCalledWith(expected);
    fireEvent.click(screen.getByRole("button", { name: "Prova återgång" }));
    expect(order).toHaveBeenLastCalledWith(expected, null);
  });

  it("tar med både galleri och formulär till skissen och ordern när kunden byter huvudfunktion", () => {
    render(<DemoSession><WorkspaceExample /></DemoSession>);
    const guide = within(screen.getByRole("region", { name: "Rosa guidning" }));
    const nav = within(guide.getByRole("navigation", { name: "Val i skissen" }));
    fireEvent.click(nav.getByRole("button", { name: "Besökarfunktion" }));
    fireEvent.click(guide.getByRole("button", { name: /Bläddra bland bilder/ }));
    fireEvent.click(guide.getByRole("checkbox", { name: "Skicka en förfrågan" }));
    expect(screen.getByRole("region", { name: "Skicka en förfrågan" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Bläddra bland bilder" })).toBeTruthy();
    fireEvent.click(guide.getByRole("button", { name: /Skicka en förfrågan/ }));
    expect(guide.getByRole<HTMLInputElement>("checkbox", { name: "Bläddra bland bilder" }).checked).toBe(true);
    const booking = guide.getByRole("checkbox", { name: "Boka en tid" });
    fireEvent.click(booking);
    expect(screen.getByRole("region", { name: "Boka en tid" })).toBeTruthy();
    fireEvent.click(booking);
    expect(screen.queryByRole("region", { name: "Boka en tid" })).toBeNull();
    fireEvent.click(nav.getByRole("button", { name: "Utseende" }));
    const summary = within(guide.getByRole("region", { name: "Din beställning" }));
    expect(summary.getByText("Bläddra bland bilder")).toBeTruthy();
    expect(summary.getByText(/mottagaradress/)).toBeTruthy();
    expect(summary.queryByText(/Cal.com/)).toBeNull();
    const expected = expect.objectContaining({
      choices: expect.objectContaining({ primaryDossierId: "resend-contact-form" }),
      dossierIds: ["resend-contact-form", "gallery-lightbox"],
    });
    fireEvent.click(guide.getByRole("button", { name: "Bygg kundsajten" }));
    expect(order).toHaveBeenCalledWith(expected);
    fireEvent.click(screen.getByRole("button", { name: "Prova återgång" }));
    expect(order).toHaveBeenLastCalledWith(expected, null);
  });

  it("återläser äldre skisser med en funktion och avvisar okända tillval", () => {
    const draft = initialGuide(createInitialVersion("En sida med galleri", "auto"));
    for (const extraFeatures of [undefined, ["okänd-funktion"], [draft.feature]]) {
      const address = saveGuideForLogin("En sida med galleri", draft);
      const token = new URL(address, "https://example.se").searchParams.get("resume")!;
      const key = "rosa-login:" + token;
      const saved = JSON.parse(sessionStorage.getItem(key)!);
      sessionStorage.setItem(key, JSON.stringify({ ...saved, draft: { ...saved.draft, extraFeatures } }));
      const restored = consumeGuideAfterLogin(token, "https://example.se");
      if (extraFeatures === undefined) expect(restored?.draft.extraFeatures).toEqual([]);
      else expect(restored).toBeNull();
    }
  });

  it("håller katalog, kundlås och uttryckligen accepterat Alinaråd åtskilda", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
      choices: [{ id: "warm-local", title: "Ett varmt kafé", reason: "Passar beställningen", effect: "Mjukare start", label: "Varm" }],
      heroSuggestion: { kind: "image", placement: "below", reason: "Låt kaféets rubrik hälsa välkommen först." },
    }));
    try {
      render(<DemoSession><WorkspaceExample live /></DemoSession>);
      fireEvent.click(within(screen.getByRole("navigation", { name: "Val i skissen" })).getByRole("button", { name: "Utseende" }));
      expect(screen.getByText(/Skissen visar en exempelbild/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Video" }));
      fireEvent.click(screen.getByRole("button", { name: "Fråga Alina om mitt val" }));
      const apply = await screen.findByRole("button", { name: "Använd rådet i skissen" });
      expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).guidance).toMatchObject({ heroMedia: "video", buildTarget: "auto" });
      fireEvent.click(apply);
      expect(screen.getByLabelText("Startsidans video")).toBeTruthy();
      expect(screen.getByText(/Placeringen följer Alinas råd/)).toBeTruthy();
      expect(screen.getByRole("heading", { level: 1 }).compareDocumentPosition(screen.getByLabelText("Startsidans video")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally { fetchMock.mockRestore(); }
  });
  it("tar en följdfråga i samma steg och ändrar skissen först när kunden provar rådet", async () => {
    const reply = { id: "base-nextjs", title: "Egen kurssida", label: "Base Next.js",
      reason: "Kurserna har olika datum.", effect: "Varje kurs kan få en egen länk." };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ choices: [reply] }));
    try {
      render(<DemoSession><WorkspaceExample live /></DemoSession>);
      const question = screen.getByRole("textbox", { name: /Din fråga till Alina/ });
      const currentStructure = () => screen.getByRole("group", { name: "Sidstruktur" }).querySelector('[aria-pressed="true"]')?.textContent;
      const initial = currentStructure();
      expect(fetchMock).not.toHaveBeenCalled();
      fireEvent.change(question, { target: { value: "Behöver kurserna var sin sida?" } });
      fireEvent.click(screen.getByRole("button", { name: "Fråga Alina om mitt val" }));
      await screen.findByText(reply.effect);
      expect(currentStructure()).toBe(initial);
      fireEvent.change(question, { target: { value: "  Hur hittar besökaren nästa kurs? " } });
      fireEvent.click(screen.getByRole("button", { name: "Fråga Alina igen" }));
      await screen.findByText("Din fråga · Hur hittar besökaren nästa kurs?");
      const requests = fetchMock.mock.calls.map(([url, init]) => ({ url, body: JSON.parse(init!.body as string) }));
      expect(requests.map(({ url }) => url)).toEqual(["/api/demo/alina/advice", "/api/demo/alina/advice"]);
      expect(requests.map(({ body }) => body.question)).toEqual(["Behöver kurserna var sin sida?", "Hur hittar besökaren nästa kurs?"]);
      fireEvent.click(screen.getByRole("button", { name: /Prova Tre sidor/ }));
      expect(currentStructure()).toContain("Tre sidor");
      fireEvent.click(screen.getByRole("button", { name: "Fråga Alina om mitt val" }));
      await screen.findByText(reply.effect);
      const afterChoice = JSON.parse(fetchMock.mock.lastCall![1]!.body as string);
      expect(afterChoice.selectedInSketch).toEqual(["base-nextjs"]);
      expect(afterChoice.input.scaffoldId).toBeUndefined();
      fireEvent.click(within(screen.getByRole("navigation", { name: "Val i skissen" })).getByRole("button", { name: "Utseende" }));
      expect((screen.getByRole("textbox", { name: /Din fråga till Alina/ }) as HTMLTextAreaElement).value).toBe("");
      expect(order).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Bygg kundsajten" }));
      expect(JSON.stringify(order.mock.calls[0])).not.toContain("Hur hittar besökaren");
    } finally { fetchMock.mockRestore(); }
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
      const restored = consumeGuideAfterLogin(token, "https://demo.se")!;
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
    const draft = consumeGuideAfterLogin(token, "https://demo.se")!.draft;
    expect(draft.feature).toBe(expected);
    expect(draft.excludedFeatures).toEqual(excluded);
  });

  it("återställer ett nutida uttryckligt återval även när ursprungsprompten avböjde det", () => {
    const prompt = "Ingen bokning. Besökaren ska skicka en förfrågan.";
    const draft = initialGuide(createInitialVersion(prompt, "auto"), "site");
    const token = crypto.randomUUID();
    saveGuideForLogin(prompt, { ...draft, feature: "calcom-booking", excludedFeatures: ["resend-contact-form"] }, token);
    const restored = consumeGuideAfterLogin(token, "https://demo.se")!.draft;
    expect(guideOrder(prompt, restored)).toMatchObject({ dossierIds: ["calcom-booking"], choices: {
      primaryDossierId: "calcom-booking", excludedDossierIds: ["resend-contact-form"],
    } });
  });
});
