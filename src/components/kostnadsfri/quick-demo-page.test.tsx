// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAlinaAvatarConfigForTests } from "@/lib/avatar/use-alina-config";
import { ALINA_CLOSING_LINES, alinaQuestionCountText, buildAlinaStart } from "@/lib/kostnadsfri/alina-questions";
import { alinaOpeningLine } from "@/lib/kostnadsfri/alina-voice-lines";
import { draftPlanParts, draftSectionRefs } from "@/lib/kostnadsfri/draft-floor";
import { draftLookOptions } from "@/lib/kostnadsfri/draft-look";
import { renderThemedQuickSiteHtml, type ThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { preparePhotoQuickSite, quickSketchPhotos, renderQuickSiteHtml } from "@/lib/kostnadsfri/quick-site";
import { QUICK_THEMES } from "@/lib/kostnadsfri/quick-site-themes";
import { LANYARD_CONSENT_KEY } from "@/components/landing-v2/lanyard-consent";
import { ALINA_BLUEPRINT_LINE, ALINA_OPEN_LINE } from "./alina-cube";
import { ALINA_SCENE_MIN_AREA_PX, QuickDemoPage } from "./quick-demo-page";
// Compile the lazy component with the fixture, outside the DOM query timeout.
import "./MailSketch";

const consent = vi.hoisted(() => ({ accepted: false, listeners: [] as Array<() => void> }));
vi.mock("@/lib/ads/fire-google-ads-conversion", () => ({
  hasAcceptedCookieConsent: () => consent.accepted,
  subscribeCookieConsent: (listener: () => void) => {
    consent.listeners.push(listener);
    return () => {
      consent.listeners = consent.listeners.filter((item) => item !== listener);
    };
  },
}));

const props = {
  slug: "jalles-taxi-ab",
  companyName: "Jalles Taxi AB",
  viewKey: "v".repeat(43),
  initialHtml: "<!doctype html><title>Förslag</title>",
  initialRemaining: 3,
};

function answerState(state: object) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(state), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  window.location.hash = "";
  consent.accepted = false;
  consent.listeners = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("QuickDemoPage", () => {
  it("låter Alina presentera förslaget och erbjuda byggaren för ägarlänken", async () => {
    window.location.hash = "#demo=" + "e".repeat(43);
    const fetchMock = answerState({ remaining: 3, canStart: true });
    render(<QuickDemoPage {...props} />);
    const alina = await screen.findByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    await waitFor(() => expect(alina.textContent).toContain("Tre ändringar ingår utan kostnad"));
    expect(alina.textContent).toContain("Jalles Taxi AB");
    expect(screen.getByRole("button", { name: "Gör den till er egen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Öppna i byggaren" })).toBeTruthy();
    expect(screen.getByText("3 fria ändringar kvar")).toBeTruthy();
    // The classic path is counted exactly as before: no consent, so a plain state call.
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      kind: "state",
      editKey: "e".repeat(43),
    });

    fireEvent.click(screen.getByRole("button", { name: "Titta först" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("button", { name: "Gör den till er egen" })).toBeNull();
    expect(screen.getByRole("button", { name: "Öppna i byggaren" })).toBeTruthy();
  });

  it.each([
    [2, "Två ändringar ingår utan kostnad.", "2 fria ändringar kvar"],
    [1, "En ändring ingår utan kostnad.", "1 fri ändring kvar"],
    [0, "De fria ändringarna är använda.", "0 fria ändringar kvar"],
  ])("lovar aldrig fler fria ändringar än räknaren visar (%i kvar)", async (remaining, promise, counter) => {
    window.location.hash = "#demo=" + "e".repeat(43);
    answerState({ remaining, canStart: true });
    render(<QuickDemoPage {...props} />);
    const alina = await screen.findByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    await waitFor(() => expect(alina.textContent).toContain(promise));
    expect(alina.textContent).not.toContain("Tre ändringar ingår utan kostnad");
    expect(screen.getByText(counter)).toBeTruthy();
  });

  it("räknar den klassiska vägens visning som förut: «view» först efter cookie-samtycke, en gång", async () => {
    window.location.hash = "#demo=" + "e".repeat(43);
    const fetchMock = answerState({ remaining: 3, canStart: true });
    render(<QuickDemoPage {...props} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const kinds = () => fetchMock.mock.calls.map((call) => JSON.parse(String((call as unknown as [string, RequestInit])[1].body)));
    expect(kinds()).toEqual([{ kind: "state", editKey: "e".repeat(43) }]);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    consent.accepted = true;
    for (const listener of consent.listeners) listener();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(kinds()[1]).toEqual({ kind: "view", editKey: "e".repeat(43) });
    for (const listener of consent.listeners) listener();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(kinds().some((body) => "firstLoad" in body)).toBe(false);
  });

  it("skickar «view» direkt när samtycket redan finns", async () => {
    consent.accepted = true;
    const fetchMock = answerState({ remaining: 3 });
    render(<QuickDemoPage {...props} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ kind: "view" });
  });

  it("visar bara förslaget för en länk utan ägarnyckel", async () => {
    const fetchMock = answerState({ remaining: 3 });
    render(<QuickDemoPage {...props} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Öppna i byggaren" })).toBeNull();
    expect(screen.getByRole("complementary").textContent).toContain("Öppna länken från mejlet");
    expect(screen.getByRole("button", { name: "Ladda ned" })).toBeTruthy();
  });

  it("håller rubrikraden och Alinas kort små på mobil så att förslaget syns", async () => {
    window.location.hash = "#demo=" + "e".repeat(43);
    answerState({ remaining: 1, canStart: true });
    render(<QuickDemoPage {...props} />);
    const alina = await screen.findByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    await waitFor(() => expect(alina.textContent).toContain("En ändring ingår utan kostnad."));
    const hiddenOnMobile = (element: Element | null) => Boolean(element?.closest(".max-sm\\:hidden"));

    // Kortet är ogenomskinligt, så förslagets text lyser inte igenom.
    expect(alina.className).toMatch(/(?:^|\s)bg-zinc-950(?:\s|$)/);
    expect(alina.className).not.toMatch(/bg-zinc-950\//);
    // Alina presenterar sig och lovar det räknaren visar även på mobil; bara detaljerna faller bort.
    expect(hiddenOnMobile(within(alina).getByText("Hej, jag är Alina."))).toBe(false);
    expect(hiddenOnMobile(within(alina).getByText(/En ändring ingår utan kostnad\./))).toBe(false);
    expect(hiddenOnMobile(within(alina).getByText(/färger, text eller kontaktuppgifter/))).toBe(true);
    // Rubrikradens knapp gör samma sak som Alinas och väntar på mobil tills hon stängs.
    const header = document.querySelector("header")!;
    expect(hiddenOnMobile(within(header).getByRole("button", { name: "Öppna i byggaren" }))).toBe(true);
    expect(within(header).getByText("Privat skiss från Sajtmaskin").className).toContain("max-sm:sr-only");

    // Varje knapp som syns på mobil har minst 44 px tryckyta.
    const toggles = screen.getByRole("group", { name: "Visa skissen som" });
    for (const button of screen.getAllByRole("button")) {
      if (toggles.contains(button)) continue;
      expect(button.className, button.textContent ?? "").toMatch(/(?:^|\s)max-sm:min-h-11(?:\s|$)/);
    }
    expect(toggles.className).toMatch(/(?:^|\s)hidden(?:\s|$)/);

    fireEvent.click(within(alina).getByRole("button", { name: "Titta först" }));
    expect(hiddenOnMobile(within(header).getByRole("button", { name: "Öppna i byggaren" }))).toBe(false);
  });

  it("växlar mellan dator- och mobilvisning utan att ladda om förslaget", async () => {
    answerState({ remaining: 3 });
    render(<QuickDemoPage {...props} />);
    const frame = screen.getByTitle("Skiss för Jalles Taxi AB");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.className).toContain("w-full");
    fireEvent.click(screen.getByRole("button", { name: "Mobil" }));
    expect(screen.getByRole("button", { name: "Mobil" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTitle("Skiss för Jalles Taxi AB")).toBe(frame);
    expect(frame.className).toContain("w-[390px]");
  });
});

const site: ThemedQuickSite = {
  version: 1,
  template: "transport",
  companyName: "Jalles Taxi AB",
  heading: "Framme i tid.",
  introduction: "Jalles Taxi i Kiruna kör taxi.",
  offerings: [
    { title: "Taxiresor", description: "" },
    { title: "Flygtaxi", description: "" },
  ],
  isDemo: false,
  category: "Taxi",
  look: 1,
  about: "Jalles Taxi AB kör taxi.",
  place: "Kiruna",
  orgNumber: "556677-8899",
};
const alina = buildAlinaStart(site);
const mailProps = { ...props, viewKey: "m".repeat(27), alina };

type Call = [string, RequestInit];
const bodyOf = (call: unknown) => JSON.parse(String((call as Call)[1].body));
// The delayed funnel batch can arrive on either side of pageshow. Check every
// demo request, excluding only telemetry and the separately tested voice config.
const demoActions = (calls: unknown[]) => calls
  .filter((call) => !["/api/kostnadsfri/jalles-taxi-ab/steg", "/api/alina/config"].includes((call as Call)[0]))
  .map((call) => bodyOf(call).kind);

/** Svarar på tillståndsanropet med `state` och på byggaranropet med `builder`. */
function answerFlow(state: object, builder?: () => Promise<Response>) {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.kind === "builder" && builder) return builder();
    return new Response(JSON.stringify(state), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function frame() {
  return screen.getByTitle("Skiss för Jalles Taxi AB");
}

/** En av kubens sidor: «alina», en frågas id, «style» eller «blueprint». */
function sideOf(panel: HTMLElement, name: string) {
  const side = panel.querySelector<HTMLElement>(`[data-side="${name}"]`);
  if (!side) throw new Error(`Kuben har ingen sida «${name}»`);
  return side;
}
const skip = (panel: HTMLElement, questionId: string) =>
  fireEvent.click(within(sideOf(panel, questionId)).getByRole("button", { name: "Hoppa över" }));
const skipAll = (panel: HTMLElement) => alina.questions.forEach((question) => skip(panel, question.id));
/** Testmiljöns `matchMedia` svarar nej på allt, alltså en telefon. Det här är en skärm från 640 px. */
const wideScreen = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(min-width: 40rem)", media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));

describe("QuickDemoPage med Alinas frågor (mejlets korta länk)", () => {
  it("visar den grå grundsidan med skannerlinje och «Alina skriver» innan tillståndet kommer", async () => {
    let release: (value: Response) => void = () => {};
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)));
    vi.stubGlobal("fetch", fetchMock);
    render(<QuickDemoPage {...mailProps} />);
    expect(screen.getByText("Alina skriver …").className).toContain("fx-shimmer-text");
    expect(frame().className).toContain("grayscale opacity-40");
    const fx = screen.getByTestId("alina-fx");
    expect(fx.getAttribute("aria-hidden")).toBe("true");
    expect(fx.querySelector(".fx-scan")).toBeTruthy();
    expect(fx.querySelector(".fx-edge-pulse")).toBeTruthy();
    expect(screen.queryByText(/Öppna länken från mejlet/)).toBeNull();
    expect(bodyOf(fetchMock.mock.calls[0])).toEqual({ kind: "state", firstLoad: true });
    release(new Response(JSON.stringify({ remaining: 3, canStart: true, inBuilder: false }), { status: 200 }));
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
  });

  it("viker ut kubens sex sidor, tar svaren i valfri ordning och skickar dem i frågornas ordning när bygget startas", async () => {
    let releaseBuild: (value: Response) => void = () => {};
    const fetchMock = answerFlow(
      { remaining: 3, canStart: true, inBuilder: false },
      () => new Promise<Response>((resolve) => (releaseBuild = resolve)),
    );
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    const net = within(panel).getByTestId("alina-cube");
    // Kuben ligger hopvikt en bildruta och viks sedan ut.
    await waitFor(() => expect(net.getAttribute("data-cube")).toBe("open"));
    expect(panel.textContent).toContain("Hej Jalles Taxi, jag är Alina.");
    expect(panel.textContent).toContain("Taxi i Kiruna");
    expect(within(panel).getByRole("log").getAttribute("aria-live")).toBe("polite");

    // Sex sidor i byggarkubens ordning: Alina överst, frågorna och stilen runt om, ritningen underst.
    const [focusQ, actionQ, edgeQ] = alina.questions;
    expect([...net.children].map((side) => side.getAttribute("data-side")))
      .toEqual(["alina", "focus", "action", "edge", "style", "blueprint"]);
    for (const prompt of [focusQ.prompt, actionQ.prompt, edgeQ.prompt, "Vilken stil ska sajten ha?", "Så byggs sajten"]) {
      expect(within(panel).getByRole("region", { name: prompt })).toBeTruthy();
    }
    expect(within(sideOf(panel, "alina")).getByRole("heading", { name: "Alina" })).toBeTruthy();
    // Alina väntar på första frågan, men bygget går att starta redan nu.
    expect(sideOf(panel, "focus").hasAttribute("data-current")).toBe(true);
    expect(sideOf(panel, "action").hasAttribute("data-current")).toBe(false);
    const build = within(panel).getByRole("button", { name: "Bygg vår sajt" }) as HTMLButtonElement;
    expect(build.disabled).toBe(false);
    expect(panel.textContent).toContain(ALINA_OPEN_LINE);
    // Skissen kallas en ritning, inte den färdiga sajten.
    expect(sideOf(panel, "blueprint").textContent).toContain(ALINA_BLUEPRINT_LINE);
    expect(screen.queryByRole("button", { name: "Öppna i byggaren" })).toBeNull();
    expect(frame().className).toContain("grayscale opacity-40");
    // Varje fråga har Alinas eget förslag bland snabbvalen där temat ger ett.
    expect(actionQ.suggestedChoiceId).toBeTruthy();
    expect(within(sideOf(panel, "action")).getByRole("button", { name: /Alinas förslag/ }).textContent)
      .toContain(actionQ.choices.find((choice) => choice.id === actionQ.suggestedChoiceId)!.label);

    // Sista frågan först, med egna ord: fältet öppnas på begäran och får markören.
    expect(within(sideOf(panel, "edge")).queryByLabelText(edgeQ.freeTextLabel)).toBeNull();
    fireEvent.click(within(sideOf(panel, "edge")).getByRole("button", { name: "Eget svar" }));
    const input = within(sideOf(panel, "edge")).getByLabelText(edgeQ.freeTextLabel) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.maxLength).toBe(200);
    fireEvent.change(input, { target: { value: "  Vi kör   dygnet runt  " } });
    fireEvent.click(within(sideOf(panel, "edge")).getByRole("button", { name: "Skicka" }));
    await waitFor(() => expect(sideOf(panel, "edge").textContent).toContain("Vi kör dygnet runt"));
    // Fokus går till den första frågan som är öppen.
    expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: focusQ.prompt }));
    expect(frame().className).toContain("grayscale-[66%]");

    // Första frågan: företagets egna verksamheter som snabbval.
    fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Taxiresor" }));
    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: actionQ.prompt })));
    expect(sideOf(panel, "action").hasAttribute("data-current")).toBe(true);
    expect(frame().className).toContain("grayscale-[33%]");
    skip(panel, "action");
    await waitFor(() => expect(document.activeElement).toBe(build));
    expect(sideOf(panel, "action").textContent).toContain("Hoppade över. Jag väljer åt er.");
    expect(frame().className).toContain("grayscale-0 opacity-100");
    expect(panel.textContent).not.toContain(ALINA_OPEN_LINE);
    expect(panel.textContent).toContain(ALINA_CLOSING_LINES.answered);

    // Ett svar går att ändra: valen kommer tillbaka på samma sida.
    fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Ändra svaret" }));
    expect(frame().className).toContain("grayscale-[33%]");
    fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Flygtaxi" }));
    await waitFor(() => expect(sideOf(panel, "focus").textContent).toContain("Klart"));
    expect(sideOf(panel, "focus").textContent).not.toContain("Taxiresor");

    // Ritningen: delarna är förvalda efter branschtemat, och kunden ändrar med ett tryck.
    const plan = within(panel).getByRole("group", { name: "Sajtens delar" });
    const part = (name: string) => within(plan).getByRole("button", { name }) as HTMLButtonElement;
    expect(within(plan).getAllByRole("button").filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent)).toEqual(["Startsida", "Tjänster", "Boka tid eller transport", "Var vi arbetar", "Kontakt"]);
    expect(part("Startsida").disabled).toBe(true);
    expect(part("Kontakt").disabled).toBe(true);
    fireEvent.click(part("Om oss"));
    fireEvent.click(part("Var vi arbetar"));
    expect(part("Om oss").getAttribute("aria-pressed")).toBe("true");
    expect(part("Var vi arbetar").getAttribute("aria-pressed")).toBe("false");

    // Stilen: skissens egen är förvald, och ett tryck väljer ett av byggarens egna stilval.
    const styles = sideOf(panel, "style");
    const styleButton = (name: RegExp) => within(styles).getByRole("button", { name }) as HTMLButtonElement;
    expect(styleButton(/Som skissen/).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(styleButton(/Redaktionell/));
    expect(styleButton(/Redaktionell/).getAttribute("aria-pressed")).toBe("true");
    expect(styleButton(/Som skissen/).getAttribute("aria-pressed")).toBe("false");

    // En sida är standard (ägarbeslut 2026-12-10), så kortet har ingen ruta för den:
    // planen säger vad första bygget gör med delarna.
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(sideOf(panel, "blueprint").textContent).toContain("Första bygget gör startsidan. Övriga delar blir avsnitt på den och sparas som förslag på egna sidor");

    expect(screen.queryByTestId("alina-handoff")).toBeNull();
    fireEvent.click(build);

    await waitFor(() => expect(within(panel).getByText("Jag startar bygget nu …").className).toContain("fx-shimmer-text"));
    // Sidorna viks ihop till kuben, som visas i överlämningen medan byggaren öppnas.
    expect(net.getAttribute("data-cube")).toBe("folded");
    const handoff = screen.getByTestId("alina-handoff");
    expect(within(handoff).getByTestId("alina-cube-mark")).toBeTruthy();
    expect(handoff.textContent).toContain("Alina lämnar över till byggaren");
    expect(handoff.textContent).toContain("Era två svar följer med till byggaren");
    expect(handoff.textContent).toContain("Sajten får Startsida, Tjänster, Boka tid eller transport, Om oss och Kontakt");
    expect(handoff.textContent).toContain("Stilen blir redaktionell");
    expect(handoff.textContent).toContain("Första versionen är en ren startpunkt");
    expect(part("Om oss").disabled).toBe(true);
    const builderCall = fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder");
    expect(bodyOf(builderCall)).toEqual({
      kind: "builder",
      start: {
        answers: [
          { questionId: "focus", choiceId: "offering-1" },
          { questionId: "action", skipped: true },
          { questionId: "edge", text: "Vi kör dygnet runt" },
        ],
        sections: ["start", "tjanster", "bokning", "om-oss", "kontakt"],
        style: "editorial",
      },
    });
    expect(within(panel).getByRole("button", { name: "Startar bygget …" })).toHaveProperty("disabled", true);
    // Varje knapp i panelen har minst 44 px tryckyta på mobil.
    for (const button of within(panel).getAllByRole("button")) {
      expect(button.className, button.textContent ?? "").toMatch(/(?:^|\s)max-sm:min-h-11(?:\s|$)/);
    }
    releaseBuild(new Response(JSON.stringify({ error: "Byggaren kunde inte öppnas. Försök igen." }), { status: 503 }));
    expect((await within(panel).findByRole("alert")).textContent).toBe("Byggaren kunde inte öppnas. Försök igen.");
    expect(within(panel).getByRole("button", { name: "Bygg vår sajt" })).toBeTruthy();
    // Ett misslyckat försök viker ut kuben igen och behåller svaren, ritningen och stilen.
    expect(screen.queryByTestId("alina-handoff")).toBeNull();
    expect(net.getAttribute("data-cube")).toBe("open");
    expect(part("Om oss").getAttribute("aria-pressed")).toBe("true");
    expect(part("Var vi arbetar").getAttribute("aria-pressed")).toBe("false");
    expect(styleButton(/Redaktionell/).getAttribute("aria-pressed")).toBe("true");
    expect(sideOf(panel, "edge").textContent).toContain("Vi kör dygnet runt");
  });

  it("startar bygget utan ett enda svar: det som är tomt väljer Alina", async () => {
    let releaseBuild: (value: Response) => void = () => {};
    const fetchMock = answerFlow(
      { remaining: 3, canStart: true, inBuilder: false },
      () => new Promise<Response>((resolve) => (releaseBuild = resolve)),
    );
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    fireEvent.click(within(panel).getByRole("button", { name: "Bygg vår sajt" }));
    const handoff = await screen.findByTestId("alina-handoff");
    expect(handoff.textContent).toContain("Uppgifterna ur registret följer med till byggaren");
    expect(handoff.textContent).not.toContain("Stilen blir");
    const builderCall = fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder");
    expect(bodyOf(builderCall)).toEqual({
      kind: "builder",
      start: { answers: [], sections: ["start", "tjanster", "bokning", "omrade", "kontakt"] },
    });
    releaseBuild(new Response(JSON.stringify({ error: "Försök igen." }), { status: 503 }));
    await within(panel).findByRole("alert");
  });

  it("visar båda byggbilderna även när kunden väljer bort utbudet", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    const cafe = preparePhotoQuickSite({ companyName: "Fika AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;
    const photos = quickSketchPhotos(cafe)!;
    const html = renderQuickSiteHtml(cafe);
    render(<QuickDemoPage {...mailProps} companyName={cafe.companyName} initialHtml={html}
      alina={{ ...buildAlinaStart(cafe), planSections: draftSectionRefs(cafe), planPhotos: photos }} />);
    const visual = within(await screen.findByRole("group", { name: "Visuell skiss" }));
    for (const photo of [photos.hero, photos.detail]) {
      expect(html.includes(photo.src)).toBe(true);
      expect(visual.getByRole("img", { name: photo.alt }).style.backgroundImage.includes(photo.src)).toBe(true);
    }
    const heroPhoto = () => visual.getByRole("img", { name: photos.hero.alt });
    expect(heroPhoto().classList.contains("absolute")).toBe(true);
    expect(heroPhoto().closest<HTMLElement>('[style*="--font-heading"]')?.style.getPropertyValue("--font-heading")).toContain("Georgia");
    fireEvent.click(visual.getAllByRole("button", { name: /^Redigera / })[0]);
    fireEvent.change(screen.getByLabelText("Rubrik"), { target: { value: "Priser och öppettider" } });
    fireEvent.click(screen.getByRole("button", { name: "Spara rubrik" }));
    expect(visual.getByRole("heading", { name: "Priser och öppettider", level: 1 })).toBeTruthy();
    expect(heroPhoto().style.backgroundImage.includes(photos.hero.src)).toBe(true);
    const detail = () => visual.getByRole("img", { name: photos.detail.alt }).parentElement!;
    expect(detail().textContent).toContain("För fikat");
    fireEvent.click(screen.getByRole("button", { name: "Meny och utbud" }));
    expect(detail().textContent).toContain("Kontakt");
    expect(visual.queryByText(/För fikat/)).toBeNull();
  });

  it("visar mejlets skiss direkt och skickar ändringar, rörelse och valda delar ihop", async () => {
    const fetchMock = answerFlow({ remaining: 3, canStart: true, inBuilder: false }, async () => new Response(JSON.stringify({ error: "Försök igen." }), { status: 503 }));
    // Transport förväljer inte «Om oss», men skissen har en om-sektion: kuben visar den ikryssad.
    expect(draftPlanParts(site)).toContain("om-oss");
    render(<QuickDemoPage {...mailProps} alina={{ ...alina, planSections: draftSectionRefs(site) }}
      draftLooks={{ site, options: draftLookOptions(QUICK_THEMES.transport.palettes) }} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    const visual = await screen.findByRole("group", { name: "Visuell skiss" });
    expect(screen.queryByTitle("Skiss för Jalles Taxi AB")).toBeNull();
    expect(within(visual).getByTitle("Illustration").getAttribute("sandbox")).toBe("");
    expect(within(visual).getByTitle("Illustration").getAttribute("srcdoc")).toContain('class="art"');
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(visual).getAllByText("Taxi · Kiruna").length).toBeGreaterThan(0);
    const headingStyle = () => visual.querySelector<HTMLElement>('[style*="--font-heading"]')?.style;
    const original = headingStyle()?.getPropertyValue("--font-heading");
    fireEvent.click(within(sideOf(panel, "style")).getByRole("button", { name: /Redaktionell/ }));
    expect(headingStyle()?.getPropertyValue("--font-heading")).toContain("Georgia");
    expect(headingStyle()?.getPropertyValue("--radius")).toBe("0px");
    fireEvent.click(within(sideOf(panel, "style")).getByRole("button", { name: /Som skissen/ }));
    expect(headingStyle()?.getPropertyValue("--font-heading")).toBe(original);
    fireEvent.click(within(panel).getByRole("button", { name: "Flygtaxi" }));
    expect(within(visual).getAllByText("Flygtaxi").length).toBeGreaterThan(1);
    fireEvent.click(within(visual).getAllByRole("button", { name: /^Redigera / })[0]);
    const dialog = within(await screen.findByRole("dialog", { name: "Ändra rubrik" }));
    fireEvent.change(dialog.getByLabelText("Rubrik"), { target: { value: "Taxi från Kiruna" } });
    fireEvent.click(dialog.getByRole("button", { name: "Spara rubrik" }));
    expect(await within(visual).findByText("Taxi från Kiruna")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Rörelse"), { target: { value: "minimal" } });
    const toggle = within(panel).getByRole("button", { name: "Om oss" });
    const count = visual.querySelectorAll("section").length;
    fireEvent.click(toggle);
    expect(visual.querySelectorAll("section")).toHaveLength(count - 1);
    fireEvent.click(toggle);
    fireEvent.click(within(panel).getByRole("button", { name: "Bygg vår sajt" }));
    await screen.findByTestId("alina-handoff");
    const builderCall = fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder");
    expect(bodyOf(builderCall).start.edits).toEqual({ headings: [{ key: "hero-start-1", title: "Taxi från Kiruna" }], motion: "minimal" });
    expect(bodyOf(builderCall).start.sections).toEqual(["start", "tjanster", "bokning", "omrade", "om-oss", "kontakt"]);
    await within(panel).findByRole("alert");
  });

  it("låter planens rad följa kundens val av delar, inte bara förvalen", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    const actionQ = alina.questions[1];
    const boka = actionQ.choices.find((choice) => choice.id === "boka")!;
    fireEvent.click(within(sideOf(panel, "action")).getByRole("button", { name: new RegExp(boka.label) }));
    const blueprint = () => sideOf(panel, "blueprint").textContent ?? "";
    await waitFor(() => expect(blueprint()).toContain("«Boka tid eller transport» är med eftersom ni vill att besökarna ska kunna det."));
    const plan = within(panel).getByRole("group", { name: "Sajtens delar" });
    fireEvent.click(within(plan).getByRole("button", { name: "Boka tid eller transport" }));
    expect(blueprint()).not.toContain("är med eftersom");
  });

  it("visar en sida i taget på mobil, med en väg till nästa", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    const pager = within(panel).getByRole("navigation", { name: "Kubens sidor" });
    // Bara på mobil: från 640 px syns alla sidor på en gång.
    expect(pager.className).toMatch(/(?:^|\s)sm:hidden(?:\s|$)/);
    expect(pager.textContent).toContain("Sida 1 av 6");
    expect(within(pager).getByRole("button", { name: "Förra" })).toHaveProperty("disabled", true);
    fireEvent.click(within(pager).getByRole("button", { name: "Nästa" }));
    expect(pager.textContent).toContain("Sida 2 av 6");
    // Ett svar tar arket vidare till nästa öppna fråga.
    fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Taxiresor" }));
    await waitFor(() => expect(pager.textContent).toContain("Sida 3 av 6"));
    // Arket täcker aldrig hela utkastet.
    expect(panel.className).toContain("h-[min(34rem,80dvh,100%)]");
  });

  it("låter kunden titta på utkastet i färg och komma tillbaka till samma samtal", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    fireEvent.click(within(panel).getByRole("button", { name: "Flygtaxi" }));
    await waitFor(() => expect(sideOf(panel, "action").hasAttribute("data-current")).toBe(true));

    fireEvent.click(within(panel).getByRole("button", { name: "Titta på skissen först" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByTestId("alina-fx")).toBeNull();
    expect(frame().className).not.toMatch(/(?:^|\s)grayscale(?:\s|$)/);
    expect(frame().className).toContain("grayscale-0");
    expect(screen.getByRole("button", { name: "Ladda ned" })).toBeTruthy();
    // The pressed button is gone, so focus moves to the way back, not to <body>.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Tillbaka till Alina" }));

    fireEvent.click(screen.getByRole("button", { name: "Tillbaka till Alina" }));
    const back = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    // Back again the log is filled at once (not re-announced) and focus is on the current question.
    const heading = within(back).getByRole("heading", { name: alina.questions[1].prompt });
    expect(document.activeElement).toBe(heading);
    expect(back.textContent).toContain("Flygtaxi");
    expect(screen.getByTestId("alina-fx")).toBeTruthy();
  });

  it("ger byggknappen fokus när kunden kommer tillbaka efter sista frågan", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    skipAll(panel);
    fireEvent.click(await within(panel).findByRole("button", { name: "Titta på skissen först" }));
    fireEvent.click(screen.getByRole("button", { name: "Tillbaka till Alina" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Bygg vår sajt" }));
  });

  it("visar omladdningskortet, inte frågorna, när tillståndet inte kan hämtas efter bakåtknappen", async () => {
    let fail = false;
    const fetchMock = vi.fn(async () => {
      if (fail) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ remaining: 3, canStart: true, inBuilder: false }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });

    fail = true;
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(await screen.findByRole("button", { name: "Ladda om sidan" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: alina.questions[0].prompt })).toBeNull();
    expect(screen.queryByRole("log")).toBeNull();
    expect(demoActions(fetchMock.mock.calls)).toEqual(["state", "state"]);
  });

  it("visar kortet för en länk som inte får starta när kontot har sparats under tiden (403 efter bakåtknappen)", async () => {
    let claimed = false;
    vi.stubGlobal("fetch", vi.fn(async () => claimed
      ? new Response(JSON.stringify({ error: "Skissen är inte tillgänglig." }), { status: 403 })
      : new Response(JSON.stringify({ remaining: 3, canStart: true, inBuilder: false }), { status: 200 })));
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });

    claimed = true;
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(await screen.findByRole("link", { name: "Gå till Projekt" })).toBeTruthy();
    expect(screen.queryByRole("log")).toBeNull();
  });

  // Kund direkt (ägarbeslut 2026-12-08): inget kontobyte att bekräfta före byggaren.
  it("går direkt till byggaren utan något steg att godkänna, även för den som är inloggad med ett annat konto", async () => {
    const fetchMock = answerFlow(
      { remaining: 3, canStart: true, inBuilder: false },
      async () => new Response(JSON.stringify({ url: "/builder?project=p&chatId=c" }), { status: 200 }),
    );
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, hash: "", origin: original.origin, assign } });
    try {
      render(<QuickDemoPage {...mailProps} />);
      await screen.findByRole("heading", { name: alina.questions[0].prompt });
      const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
      skipAll(panel);
      fireEvent.click(await within(panel).findByRole("button", { name: "Bygg vår sajt" }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith(expect.stringContaining("/builder?project=p&chatId=c")));
      const builderCalls = fetchMock.mock.calls.map(bodyOf).filter((body) => body.kind === "builder");
      expect(builderCalls).toHaveLength(1);
      expect(builderCalls[0]).not.toHaveProperty("switchAccount");
      for (const label of [/Byt konto/, /Stanna här/, /Senare/, /Jag är kund/i]) {
        expect(screen.queryByRole("button", { name: label })).toBeNull();
      }
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  // Jakob 2026-12-09: the builder marker belongs to the page. A first visit from the
  // mail link, after someone else opened the builder, must not hear «Välkommen tillbaka».
  it("säger inte «Välkommen tillbaka» vid första besöket när sajten redan ligger i byggaren", async () => {
    const fetchMock = answerFlow(
      { remaining: 2, canStart: true, canEdit: false, inBuilder: true },
      async () => new Response(JSON.stringify({ error: "Fortsätt redigera i byggaren." }), { status: 409 }),
    );
    render(<QuickDemoPage {...mailProps} />);
    const proceed = await screen.findByRole("button", { name: "Öppna sajten i byggaren" });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(panel.textContent).toContain(`Sajten för ${mailProps.companyName} är byggd och väntar på er i byggaren.`);
    expect(panel.textContent).not.toMatch(/tillbaka/i);
    expect(within(panel).queryByRole("button", { name: "Fortsätt där ni slutade" })).toBeNull();
    expect(within(panel).queryByRole("heading")).toBeNull();
    expect(screen.queryByTestId("alina-fx")).toBeNull();
    expect(frame().className).not.toMatch(/(?:^|\s)grayscale(?:\s|$)/);
    fireEvent.click(proceed);
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => bodyOf(call).kind === "builder")).toBe(true));
    const builderCall = fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder");
    expect(bodyOf(builderCall)).toEqual({ kind: "builder" });
    expect((await within(panel).findByRole("alert")).textContent).toBe("Fortsätt redigera i byggaren.");
  });

  it("välkomnar tillbaka den webbläsare som själv har öppnat byggaren", async () => {
    const fetchMock = answerFlow({ remaining: 2, canStart: true, canEdit: true, inBuilder: true });
    render(<QuickDemoPage {...mailProps} />);
    const proceed = await screen.findByRole("button", { name: "Fortsätt där ni slutade" });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(panel.textContent).toContain(
      `Välkommen tillbaka. Sajten för ${mailProps.companyName} ligger i byggaren och väntar på er.`,
    );
    expect(within(panel).queryByRole("button", { name: "Öppna sajten i byggaren" })).toBeNull();
    fireEvent.click(proceed);
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => bodyOf(call).kind === "builder")).toBe(true));
    expect(bodyOf(fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder"))).toEqual({ kind: "builder" });
  });

  // Återbesök (ägarbeslut 2026-12-10): när bygget har börjat eller är klart går
  // mejllänken direkt till byggaren med den byggda sajten.
  describe("återbesök när bygget finns", () => {
    const builderCalls = (fetchMock: ReturnType<typeof answerFlow>) =>
      fetchMock.mock.calls.map(bodyOf).filter((body) => body.kind === "builder");
    let original: Location;
    let assign: ReturnType<typeof vi.fn>;
    let replace: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      original = window.location;
      assign = vi.fn();
      replace = vi.fn();
      Object.defineProperty(window, "location", { configurable: true, value: { ...original, hash: "", origin: original.origin, assign, replace } });
    });
    afterEach(() => {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    });

    it("går direkt till byggaren utan skissens frågor och utan en ny start, och lämnar inte sidan i historiken", async () => {
      const fetchMock = answerFlow(
        { remaining: 2, canStart: true, canEdit: false, inBuilder: true, built: true },
        async () => new Response(JSON.stringify({ url: "/builder?project=p&chatId=c" }), { status: 200 }),
      );
      render(<QuickDemoPage {...mailProps} />);
      await waitFor(() => expect(replace).toHaveBeenCalledWith(expect.stringContaining("/builder?project=p&chatId=c")));
      expect(assign).not.toHaveBeenCalled();
      // Samma anrop som «Fortsätt där ni slutade», utan Alinas start: inget nytt bygge.
      expect(builderCalls(fetchMock)).toEqual([{ kind: "builder" }]);
      expect(screen.getByTestId("alina-start-panel").textContent).toContain("Öppnar byggaren …");
      expect(screen.queryByRole("heading", { name: alina.questions[0].prompt })).toBeNull();
      expect(screen.queryByRole("button", { name: /Fortsätt där ni slutade|Öppna sajten i byggaren|Titta på skissen/ })).toBeNull();
    });

    it("visar skissen och «Fortsätt där ni slutade» som förut när inget bygge har börjat", async () => {
      const fetchMock = answerFlow({ remaining: 2, canStart: true, canEdit: true, inBuilder: true, built: false });
      render(<QuickDemoPage {...mailProps} />);
      expect(await screen.findByRole("button", { name: "Fortsätt där ni slutade" })).toBeTruthy();
      await act(async () => {});
      expect(builderCalls(fetchMock)).toEqual([]);
      expect(replace).not.toHaveBeenCalled();
    });

    it("visar sidan som förut med skälet när byggaren inte öppnas, och går inte vidare igen efter bakåtknappen", async () => {
      const fetchMock = answerFlow(
        { remaining: 2, canStart: true, canEdit: true, inBuilder: true, built: true },
        async () => new Response(JSON.stringify({ error: "Byggaren kunde inte öppnas. Försök igen." }), { status: 503 }),
      );
      render(<QuickDemoPage {...mailProps} />);
      // Väntearket byts mot Alinas vanliga ark när anropet har nekats.
      await screen.findByRole("button", { name: "Fortsätt där ni slutade" });
      const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
      expect(within(panel).getByRole("alert").textContent).toBe("Byggaren kunde inte öppnas. Försök igen.");
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
      expect(await screen.findByRole("button", { name: "Fortsätt där ni slutade" })).toBeTruthy();
      await act(async () => {});
      expect(builderCalls(fetchMock)).toHaveLength(1);
      expect(replace).not.toHaveBeenCalled();
    });

    it("säger samma sak som förut när servern nekar länken", async () => {
      answerFlow(
        { remaining: 2, canStart: true, canEdit: false, inBuilder: true, built: true },
        async () => new Response(JSON.stringify({ error: "Den privata länken är inte tillgänglig." }), { status: 403 }),
      );
      render(<QuickDemoPage {...mailProps} />);
      await waitFor(() => expect(screen.getByRole("complementary").textContent).toContain("länken kan inte längre starta ett bygge"));
      expect(screen.getByText("Den privata länken är inte tillgänglig.")).toBeTruthy();
      expect(replace).not.toHaveBeenCalled();
    });

    it("går inte vidare av sig själv från den långa nyckeln, bara från mejlets korta länk", async () => {
      Object.defineProperty(window, "location", { configurable: true,
        value: { ...original, hash: "#demo=" + "e".repeat(43), origin: original.origin, assign, replace } });
      const fetchMock = answerFlow({ remaining: 2, canStart: true, canEdit: true, inBuilder: true, built: true });
      render(<QuickDemoPage {...props} />);
      expect((await screen.findAllByRole("button", { name: "Fortsätt i byggaren" })).length).toBeGreaterThan(0);
      await act(async () => {});
      expect(builderCalls(fetchMock)).toEqual([]);
      expect(replace).not.toHaveBeenCalled();
    });
  });

  // Återinträde (ägarbeslut 2026-12-07): past the proposal's time limit the server
  // refuses the download, so the page does not offer it.
  it("erbjuder ingen nedladdning efter förslagets tidsgräns, bara byggaren", async () => {
    answerFlow({ remaining: 0, canStart: true, inBuilder: true, live: true });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("button", { name: "Öppna sajten i byggaren" });
    expect(screen.getByRole("button", { name: "Ladda ned skissen" })).toBeTruthy();
    cleanup();

    answerFlow({ remaining: 0, canStart: true, inBuilder: true, live: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("button", { name: "Öppna sajten i byggaren" });
    expect(screen.queryByRole("button", { name: /Ladda ned/ })).toBeNull();
  });

  it("säger sanningen när mejllänken inte får starta och pekar på Projekt", async () => {
    const fetchMock = answerFlow({ remaining: 3, canStart: false });
    render(<QuickDemoPage {...mailProps} />);
    await waitFor(() => expect(screen.getByRole("complementary").textContent).toContain("länken kan inte längre starta ett bygge"));
    const card = screen.getByRole("complementary");
    expect(card.textContent).not.toContain("Öppna länken från mejlet");
    expect(within(card).getByRole("link", { name: "Gå till Projekt" }).getAttribute("href")).toBe("/projects");
    expect(screen.queryByRole("button", { name: "Ladda om sidan" })).toBeNull();
    expect(screen.queryByTestId("alina-fx")).toBeNull();
    expect(screen.queryByRole("log")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["ett nätverksfel", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["429", async () => new Response(JSON.stringify({ error: "För många försök." }), { status: 429 })],
    ["503", async () => new Response("{}", { status: 503 })],
  ])("erbjuder att ladda om sidan när tillståndet inte kunde hämtas (%s)", async (_label, reply) => {
    vi.stubGlobal("fetch", vi.fn(reply));
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, hash: "", reload } });
    try {
      render(<QuickDemoPage {...mailProps} />);
      await waitFor(() => expect(screen.getByRole("complementary").textContent).toContain("Jag kunde inte hämta allt som behövs för att fortsätta just nu"));
      const card = screen.getByRole("complementary");
      expect(card.textContent).not.toContain("Öppna länken från mejlet");
      expect(screen.queryByRole("link", { name: "Gå till Projekt" })).toBeNull();
      fireEvent.click(within(card).getByRole("button", { name: "Ladda om sidan" }));
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it("låter Tab nå Alina före den grå grundsidan, och sidan först när den går att läsa", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    // Källordningen styr Tab: panelen före iframen.
    expect(panel.compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(frame().getAttribute("tabindex")).toBe("-1");

    fireEvent.click(within(panel).getByRole("button", { name: "Titta på skissen först" }));
    expect(frame().hasAttribute("tabindex")).toBe(false);
    const back = screen.getByRole("button", { name: "Tillbaka till Alina" });
    expect(back.compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("lämnar plats för cookie-remsan på mobil så att Alinas knappar syns vid första besöket", async () => {
    answerFlow({ remaining: 2, canStart: true, inBuilder: true });
    const { container } = render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("button", { name: "Öppna sajten i byggaren" });
    const main = container.querySelector("main")!;
    expect(main.className).toContain("var(--cookie-banner-h,0px)");
    expect(main.className).not.toMatch(/(?:^|\s)h-dvh(?:\s|$)/);
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(panel.compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("säger direkt att den grå sidan är en första skiss till sajten och att det inte kostar något", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    // The log is filled on the tick after it mounts, so a screen reader reads it.
    const log = screen.getByRole("log");
    await waitFor(() => expect(log.textContent).toContain("första skiss till er sajt"));
    expect(log.textContent).toContain("Bygget kostar inget");
  });

  it("rapporterar trattsteg med mejlets token: sidvisning, visade och besvarade frågor med tid, sidtid", async () => {
    wideScreen();
    const fetchMock = answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    // Utvikt ligger kubens sidor bredvid varandra: alla frågor syns på en gång.
    await waitFor(() => expect(within(panel).getByTestId("alina-cube").dataset.cube).toBe("open"));
    fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Taxiresor" }));
    skip(panel, "action");
    fireEvent.click(within(panel).getByRole("button", { name: "Titta på skissen först" }));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    const funnelCalls = fetchMock.mock.calls.filter((call) => String(call[0]) === "/api/kostnadsfri/jalles-taxi-ab/steg");
    expect(funnelCalls.length).toBeGreaterThan(0);
    for (const call of funnelCalls) {
      const init = (call as unknown as Call)[1];
      expect((init.headers as Record<string, string>)["x-quick-view"]).toBe("m".repeat(27));
      expect(init.credentials).toBe("same-origin");
      expect(init.referrerPolicy).toBe("no-referrer");
    }
    expect(((funnelCalls.at(-1) as unknown as Call)[1]).keepalive).toBe(true);
    const bodies = funnelCalls.map(bodyOf);
    expect(new Set(bodies.map((body) => body.visitId)).size).toBe(1);
    expect(bodies[0].visitId).toMatch(/^[a-f0-9]{32}$/);
    const events = bodies.flatMap((body) => body.events) as Array<{ event: string; value?: number }>;
    expect(events.map((item) => item.event)).toEqual([
      "sidvisning", "fraga1-visad", "fraga2-visad", "fraga3-visad", "fraga1-svar", "fraga2-hopp", "alina-titta", "sidtid",
    ]);
    for (const timed of events.filter((item) => /svar|hopp|sidtid/.test(item.event))) {
      expect(typeof timed.value).toBe("number");
      expect(timed.value).toBeGreaterThanOrEqual(0);
    }
    // Inget om svaren själva och inget mejl-id från sidan: servern tar mejl-id:t ur token.
    expect(JSON.stringify(bodies)).not.toContain("Taxiresor");
    expect(JSON.stringify(bodies)).not.toMatch(/mail|messageId/i);
  });

  it("räknar på mobil en fråga som visad först när dess sida bläddras fram, och bara det första utfallet", async () => {
    // Arket på en telefon (under 640 px, som testmiljöns `matchMedia` svarar):
    // sidorna ligger på rad och en i taget är i bild.
    try {
      const fetchMock = answerFlow({ remaining: 3, canStart: true, inBuilder: false });
      render(<QuickDemoPage {...mailProps} />);
      await screen.findByRole("heading", { name: alina.questions[0].prompt });
      const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
      await waitFor(() => expect(within(panel).getByTestId("alina-cube").dataset.cube).toBe("open"));
      const pager = within(panel).getByRole("navigation", { name: "Kubens sidor" });
      fireEvent.click(within(pager).getByRole("button", { name: "Nästa" }));
      // Svaret tar arket till nästa öppna fråga; den tredje bläddras aldrig fram.
      fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Taxiresor" }));
      await waitFor(() => expect(pager.textContent).toContain("Sida 3 av 6"));
      // Ett ändrat svar skriver inget nytt utfall.
      fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Ändra svaret" }));
      skip(panel, "focus");
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      const events = fetchMock.mock.calls
        .filter((call) => String(call[0]) === "/api/kostnadsfri/jalles-taxi-ab/steg")
        .flatMap((call) => bodyOf(call).events) as Array<{ event: string }>;
      expect(events.map((item) => item.event)).toEqual([
        "sidvisning", "fraga1-visad", "fraga1-svar", "fraga2-visad", "sidtid",
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  // Granskningsfynd: under utvikningen sticker sidorna ut ur nätet, så nätets
  // mätta bredd fick en surfplatta att se ut som det bläddrade arket.
  it("räknar alla frågor som visade från 640 px även när nätet mäts bredare än sin ruta", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(815);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(736);
    wideScreen();
    try {
      const fetchMock = answerFlow({ remaining: 3, canStart: true, inBuilder: false });
      render(<QuickDemoPage {...mailProps} />);
      await screen.findByRole("heading", { name: alina.questions[0].prompt });
      const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
      await waitFor(() => expect(within(panel).getByTestId("alina-cube").dataset.cube).toBe("open"));
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      const events = fetchMock.mock.calls
        .filter((call) => String(call[0]) === "/api/kostnadsfri/jalles-taxi-ab/steg")
        .flatMap((call) => bodyOf(call).events) as Array<{ event: string }>;
      expect(events.map((item) => item.event)).toEqual([
        "sidvisning", "fraga1-visad", "fraga2-visad", "fraga3-visad", "sidtid",
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("flyttar fokus till frågan när ett svar tas tillbaka med «Ändra svaret»", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    fireEvent.click(within(sideOf(panel, "action")).getByRole("button", { name: "Hoppa över" }));
    const change = await within(sideOf(panel, "action")).findByRole("button", { name: "Ändra svaret" });
    change.focus();
    fireEvent.click(change);
    const question = within(sideOf(panel, "action")).getByRole("heading", { name: alina.questions[1].prompt });
    await waitFor(() => expect(document.activeElement).toBe(question));
  });

  // Granskningsfynd på #2021: loggen behåller största värdet per besök, så ett
  // nytt tryck efter `bygg-fel` fick tiden att gälla sista trycket.
  it("rapporterar tiden till första trycket på byggknappen, även när bygget försöks igen", async () => {
    const fetchMock = answerFlow(
      { remaining: 3, canStart: true, inBuilder: false },
      async () => new Response(JSON.stringify({ error: "Byggaren kunde inte öppnas." }), { status: 500 }),
    );
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    skipAll(panel);
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      fireEvent.click(await within(panel).findByRole("button", { name: "Bygg vår sajt" }));
      await waitFor(() =>
        expect(fetchMock.mock.calls.filter((call) => bodyOf(call).kind === "builder")).toHaveLength(attempt),
      );
      // `bygg-fel` is tracked before the button is released.
      await within(panel).findByRole("alert");
      await within(panel).findByRole("button", { name: "Bygg vår sajt" });
    }
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    const events = fetchMock.mock.calls
      .filter((call) => String(call[0]) === "/api/kostnadsfri/jalles-taxi-ab/steg")
      .flatMap((call) => bodyOf(call).events) as Array<{ event: string }>;
    expect(events.filter((item) => item.event === "bygg-klick")).toHaveLength(1);
    expect(events.filter((item) => item.event === "bygg-fel")).toHaveLength(2);
  });

  it("rapporterar ingenting till trattloggen från den klassiska vägen", async () => {
    window.location.hash = "#demo=" + "e".repeat(43);
    const fetchMock = answerState({ remaining: 3, canStart: true });
    render(<QuickDemoPage {...props} />);
    await screen.findByRole("button", { name: "Gör den till er egen" });
    fireEvent.click(screen.getByRole("button", { name: "Titta först" }));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(fetchMock.mock.calls.some((call) => String((call as unknown as Call)[0]).endsWith("/steg"))).toBe(false);
  });

  it("skickar tillståndsanropet en gång per sidvisning, även när fliken byts", async () => {
    const fetchMock = answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    document.dispatchEvent(new Event("visibilitychange"));
    // The mail token page never waits for consent and never sends «view».
    consent.accepted = true;
    for (const listener of consent.listeners) listener();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.every((call) => bodyOf(call).kind !== "view")).toBe(true);
  });

  it("döljer räknaren medan Alina frågar och säger vid byggknappen vad det första bygget använder", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    expect(screen.queryByText(/fria? ändring(ar)? kvar/, { selector: "header span" })).toBeNull();
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    // Byggknappen och dess rad finns från första vyn, inte först efter sista frågan.
    expect(within(panel).getByRole("button", { name: "Bygg vår sajt" })).toBeTruthy();
    expect(sideOf(panel, "blueprint").textContent)
      .toContain("Det första bygget ingår utan kostnad. Efter det har ni två fria ändringar kvar.");
    skipAll(panel);
    await waitFor(() => expect(panel.textContent).toContain(ALINA_CLOSING_LINES.asIs));
    expect(panel.textContent).toContain("Det första bygget ingår utan kostnad. Efter det har ni två fria ändringar kvar.");
    expect(document.querySelector("header")!.textContent).not.toMatch(/ändring/);
  });

  it.each([
    [2, "Efter det har ni en fri ändring kvar."],
    [1, "använder den sista fria ändringen."],
    [0, "De fria ändringarna är redan använda"],
    [-1, "De fria ändringarna är redan använda"],
  ])("lovar aldrig fler ändringar efter det första bygget än som finns (%i kvar)", async (remaining, text) => {
    answerFlow({ remaining, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    // With no free change left the build does not start by itself: no build promise anywhere.
    const free = remaining >= 1;
    const check = () => {
      expect(within(panel).getByRole("button", { name: free ? "Bygg vår sajt" : "Öppna i byggaren" })).toBeTruthy();
      expect(panel.textContent).toContain(text);
      expect(panel.textContent).not.toMatch(/-\d|två fria ändringar kvar/);
      if (free) return;
      expect(panel.textContent).not.toContain("kostar inget");
      expect(panel.textContent).not.toContain("sedan bygger jag");
      expect(panel.textContent).not.toContain(ALINA_OPEN_LINE);
      expect(panel.textContent).not.toContain(ALINA_BLUEPRINT_LINE);
      expect(within(panel).queryByRole("button", { name: "Bygg vår sajt" })).toBeNull();
      // Nothing is built, so there is no plan and no style to choose: the cube has five sides.
      expect(within(panel).queryByRole("group", { name: "Sajtens delar" })).toBeNull();
      expect(panel.querySelector('[data-side="style"]')).toBeNull();
      expect(within(panel).getByRole("navigation", { name: "Kubens sidor" }).textContent).toContain("av 5");
    };
    check();
    await waitFor(() => expect(panel.textContent).toContain(alinaQuestionCountText(alina.questions.length, free)));
    if (!free) {
      expect(panel.textContent).toContain("Jag har tre korta frågor om vad sajten ska lyfta fram. Ni kan hoppa över det som inte passar.");
    }
    skipAll(panel);
    await waitFor(() => expect(panel.textContent).toContain(free ? ALINA_CLOSING_LINES.asIs : ALINA_CLOSING_LINES.open));
    check();
  });

  it("läser in tillståndet igen och glömmer de gamla svaren när bakåtknappen visar sidan ur cachen", async () => {
    const state = { remaining: 3, canStart: true, canEdit: false, inBuilder: false };
    const fetchMock = answerFlow(state, async () => new Response(JSON.stringify({ url: "/builder?project=p&chatId=c" }), { status: 200 }));
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, hash: "", origin: original.origin, assign } });
    try {
      render(<QuickDemoPage {...mailProps} />);
      await screen.findByRole("heading", { name: alina.questions[0].prompt });
      const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
      skipAll(panel);
      fireEvent.click(await within(panel).findByRole("button", { name: "Bygg vår sajt" }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith(expect.stringContaining("/builder?project=p&chatId=c")));

      // The builder now exists, and the builder call gave this browser its session
      // key (`canEdit`). The browser restores the page from its cache.
      state.inBuilder = true;
      state.canEdit = true;
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
      expect(await screen.findByRole("button", { name: "Fortsätt där ni slutade" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Bygg vår sajt" })).toBeNull();
      const stateCalls = fetchMock.mock.calls.map(bodyOf).filter((body) => body.kind === "state");
      // The second state call carries no firstLoad, so nothing is counted twice.
      expect(stateCalls).toEqual([{ kind: "state", firstLoad: true }, { kind: "state" }]);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it("visar frågorna från början igen om bygget ännu inte finns efter bakåtknappen", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    skip(panel, "focus");
    fireEvent.click(within(sideOf(panel, "style")).getByRole("button", { name: /Redaktionell/ }));
    await waitFor(() => expect(panel.textContent).toContain("Hoppade över"));
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await waitFor(() => expect(screen.getByRole("complementary").textContent).not.toContain("Hoppade över"));
    const again = await screen.findByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(within(again).getByRole("heading", { name: alina.questions[0].prompt })).toBeTruthy();
    expect(sideOf(again, "focus").hasAttribute("data-current")).toBe(true);
    // The style goes back to the draft's own as well.
    expect(within(sideOf(again, "style")).getByRole("button", { name: /Som skissen/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("monterar samtalsloggen tom och fyller den efteråt, så att skärmläsaren läser hälsningen", async () => {
    let release: (value: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (release = resolve))));
    render(<QuickDemoPage {...mailProps} />);
    let emptyAtMount: boolean | null = null;
    const observer = new MutationObserver(() => {
      const log = document.querySelector('[role="log"]');
      if (log && emptyAtMount === null) emptyAtMount = log.childElementCount === 0;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    release(new Response(JSON.stringify({ remaining: 3, canStart: true, inBuilder: false }), { status: 200 }));
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    observer.disconnect();
    expect(emptyAtMount).toBe(true);
    const log = screen.getByRole("log");
    expect(log.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(log.textContent).toContain("Hej Jalles Taxi, jag är Alina."));
    expect(log.textContent).toContain(alinaQuestionCountText(alina.questions.length, true));
  });
});

// Arbetslistans rad 11, steg 1: utkastets sex utseenden på Alinas kub.
describe("QuickDemoPage med utkastets utseenden", () => {
  const initialHtml = renderThemedQuickSiteHtml(site);
  const lookProps = { ...mailProps, initialHtml, draftLooks: { site, options: draftLookOptions(QUICK_THEMES.transport.palettes) } };
  const bodyClass = () => /<body class="([^"]+)"/.exec(frame().getAttribute("srcdoc") ?? "")?.[1] ?? "";
  const looksIn = (root: HTMLElement) => within(root).getByRole("group", { name: "Skissens utseende" });
  const lookButton = (root: HTMLElement, name: RegExp) => within(looksIn(root)).getByRole("button", { name }) as HTMLButtonElement;

  it("ritar om utkastet i utseendet kunden väljer och skickar valet med bygget", async () => {
    let releaseBuild: (value: Response) => void = () => {};
    const fetchMock = answerFlow(
      { remaining: 3, canStart: true, inBuilder: false },
      () => new Promise<Response>((resolve) => (releaseBuild = resolve)),
    );
    render(<QuickDemoPage {...lookProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    const style = sideOf(panel, "style");
    expect(within(looksIn(style)).getAllByRole("button")).toHaveLength(6);
    // The draft's own look (1: dark hero, first colours) is pressed from the start.
    expect(lookButton(style, /^Mörk, färger 1, skissens eget$/).getAttribute("aria-pressed")).toBe("true");
    expect(bodyClass()).toContain("l1 p0");
    for (const button of within(looksIn(style)).getAllByRole("button")) {
      expect(button.className, button.textContent ?? "").toMatch(/(?:^|\s)max-sm:min-h-11(?:\s|$)/);
    }

    fireEvent.click(lookButton(style, /^Bred, färger 2$/));
    await waitFor(() => expect(lookButton(style, /^Bred, färger 2$/).getAttribute("aria-pressed")).toBe("true"));
    expect(lookButton(style, /skissens eget/).getAttribute("aria-pressed")).toBe("false");
    expect(bodyClass()).toContain("l2 p1");
    expect(frame().getAttribute("srcdoc")).toContain(`--paper:${QUICK_THEMES.transport.palettes[1][0]}`);

    fireEvent.click(within(panel).getByRole("button", { name: "Bygg vår sajt" }));
    const handoff = await screen.findByTestId("alina-handoff");
    // Only the look's colours and top follow, as a reference (felsyftning 7, 2026-12-10).
    expect(handoff.textContent).toContain("Färgerna och toppen i utseendet bred, färger 2 följer med som förlaga");
    const builderCall = fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder");
    expect(bodyOf(builderCall).start).toMatchObject({ answers: [], look: 5 });
    releaseBuild(new Response(JSON.stringify({ error: "Försök igen." }), { status: 503 }));
    await within(panel).findByRole("alert");
    // A failed start keeps the look, as it keeps the answers and the style.
    expect(lookButton(style, /^Bred, färger 2$/).getAttribute("aria-pressed")).toBe("true");
  });

  it("skickar inget utseende när kunden går tillbaka till utkastets eget, och glömmer valet efter bakåtknappen", async () => {
    const fetchMock = answerFlow(
      { remaining: 3, canStart: true, inBuilder: false },
      async () => new Response(JSON.stringify({ error: "Försök igen." }), { status: 503 }),
    );
    render(<QuickDemoPage {...lookProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = () => screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    const style = () => sideOf(panel(), "style");
    fireEvent.click(lookButton(style(), /^Ljus, färger 2$/));
    await waitFor(() => expect(bodyClass()).toContain("l0 p1"));
    fireEvent.click(lookButton(style(), /skissens eget/));
    await waitFor(() => expect(lookButton(style(), /skissens eget/).getAttribute("aria-pressed")).toBe("true"));
    expect(frame().getAttribute("srcdoc")).toBe(initialHtml);
    fireEvent.click(within(panel()).getByRole("button", { name: "Bygg vår sajt" }));
    await within(panel()).findByRole("alert");
    expect(bodyOf(fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder")).start).not.toHaveProperty("look");

    fireEvent.click(lookButton(style(), /^Bred, färger 1$/));
    await waitFor(() => expect(bodyClass()).toContain("l2 p0"));
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await waitFor(() => expect(frame().getAttribute("srcdoc")).toBe(initialHtml));
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    expect(lookButton(style(), /skissens eget/).getAttribute("aria-pressed")).toBe("true");
  });

  it("visar utseendena bredvid utkastet i färg när kunden tittar på det, och valet står kvar på kuben", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...lookProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    fireEvent.click(within(screen.getByRole("complementary")).getByRole("button", { name: "Titta på skissen först" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(frame().className).toContain("grayscale-0");
    const beside = document.body;
    fireEvent.click(lookButton(beside, /^Mörk, färger 2$/));
    await waitFor(() => expect(bodyClass()).toContain("l1 p1"));
    expect(lookButton(beside, /^Mörk, färger 2$/).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Tillbaka till Alina" }));
    const back = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(lookButton(sideOf(back, "style"), /^Mörk, färger 2$/).getAttribute("aria-pressed")).toBe("true");
    // Only the cube offers them now, not a second picker beside it.
    expect(screen.getAllByRole("group", { name: "Skissens utseende" })).toHaveLength(1);
  });

  it("erbjuder inga utseenden när inget bygge startar, och inga för ett utkast utan dem", async () => {
    answerFlow({ remaining: 0, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...lookProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    expect(screen.queryByRole("group", { name: "Skissens utseende" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Titta på skissen först" }));
    expect(screen.queryByRole("group", { name: "Skissens utseende" })).toBeNull();
    cleanup();

    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    expect(sideOf(screen.getByRole("complementary"), "style")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Skissens utseende" })).toBeNull();
  });
});

// H30 PR B: Alina says her lines aloud on the mail link's page when the state
// call offers voice (the page's pass) and /api/alina/config answers on.
describe("QuickDemoPage med Alinas röst", () => {
  const personal = buildAlinaStart(site, { personal: true, contactFirstName: "Jakob" });
  const voiceProps = { ...mailProps, alina: personal };

  function answerVoice(state: object, config: object | (() => Promise<Response>) = { enabled: true, method: "visemes" }) {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/alina/config") {
        return typeof config === "function" ? config() : new Response(JSON.stringify(config), { status: 200 });
      }
      if (url === "/api/kostnadsfri/jalles-taxi-ab/steg") return new Response(null, { status: 204 });
      expect(JSON.parse(String(init?.body)).kind).toBe("state");
      return new Response(JSON.stringify(state), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const configCalls = (fetchMock: ReturnType<typeof answerVoice>) =>
    fetchMock.mock.calls.filter(([url]) => url === "/api/alina/config").length;
  /**
   * Waits until every answer has been read and rendered, not only until the call
   * was made: a scene that an answer would mount is there when this returns.
   */
  async function settled(fetchMock: { mock: { calls: unknown[]; results: Array<{ value: unknown }> } }) {
    let seen = -1;
    while (seen !== fetchMock.mock.calls.length) {
      seen = fetchMock.mock.calls.length;
      await act(async () => {
        await Promise.allSettled(fetchMock.mock.results.map((result) => result.value));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  }

  function readyScene() {
    const frame = screen.getByTitle("Alina i studion") as HTMLIFrameElement;
    const target = frame.contentWindow!;
    const post = vi.spyOn(target, "postMessage");
    fireEvent(window, new MessageEvent("message", { origin: location.origin, source: target, data: { type: "alina:ready" } }));
    return { frame, target, post };
  }
  const replies = (post: ReturnType<typeof readyScene>["post"]) =>
    post.mock.calls.map(([message]) => message).filter((message) => message.type === "alina:reply").map((message) => message.text);

  beforeEach(() => resetAlinaAvatarConfigForTests());

  it("monterar scenen i panelen och säger öppningen, varje ny fråga och avslutet", async () => {
    const fetchMock = answerVoice({ remaining: 3, canStart: true, inBuilder: false, voice: true });
    render(<QuickDemoPage {...voiceProps} />);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    const frame = await within(panel).findByTitle("Alina i studion");
    expect(frame.getAttribute("src")).toContain("greet=0");
    // The scene sits on Alina's own side, between her name and the log, and stays small.
    expect(sideOf(panel, "alina").contains(frame)).toBe(true);
    expect(frame.compareDocumentPosition(within(panel).getByRole("log")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(frame.closest(".shrink-0")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Stäng av rösten" })).toBeTruthy();
    expect(configCalls(fetchMock)).toBe(1);
    // The config is asked only after the state call, which set the pass.
    expect(fetchMock.mock.calls[0][0]).toBe("/api/kostnadsfri/jalles-taxi-ab/demo");

    const { post } = readyScene();
    expect(replies(post)).toEqual([alinaOpeningLine(personal, true)]);
    expect(replies(post)[0]).toBe(
      "Hej Jakob, jag är Alina. Först har jag bara tre korta frågor, så att anpassningen blir så bra som möjligt. Vad ska besökarna se först?");
    // The text log shows what she says, and more.
    expect(within(panel).getByRole("log").textContent).toContain("Hej Jakob, jag är Alina.");
    expect(within(panel).getByRole("log").textContent).toContain("Först har jag bara tre korta frågor");

    fireEvent.click(within(panel).getByRole("button", { name: "Taxiresor" }));
    await waitFor(() => expect(replies(post).at(-1)).toBe(personal.questions[1].prompt));
    // A later question answered first says nothing new: she still waits on the second.
    skip(panel, "edge");
    await waitFor(() => expect(sideOf(panel, "edge").textContent).toContain("Hoppade över"));
    expect(replies(post)).toEqual([alinaOpeningLine(personal, true), personal.questions[1].prompt]);
    skip(panel, "action");
    await waitFor(() => expect(replies(post).at(-1)).toBe(ALINA_CLOSING_LINES.answered));
    expect(replies(post)).toEqual([
      alinaOpeningLine(personal, true), personal.questions[1].prompt, ALINA_CLOSING_LINES.answered,
    ]);
    // The first question opened again is asked again, without a second greeting.
    fireEvent.click(within(sideOf(panel, "focus")).getByRole("button", { name: "Ändra svaret" }));
    await waitFor(() => expect(replies(post).at(-1)).toBe(personal.questions[0].prompt));
    expect(post.mock.calls.every(([, origin]) => origin === location.origin)).toBe(true);
  });

  it("tar bort scenen och fortsätter i text när scenen inte kan tala", async () => {
    answerVoice({ remaining: 3, canStart: true, inBuilder: false, voice: true });
    render(<QuickDemoPage {...voiceProps} />);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    // The scene comes after the config's answer, later than the heading.
    await screen.findByTitle("Alina i studion");
    const { target } = readyScene();
    act(() => {
      fireEvent(window, new MessageEvent("message", { origin: location.origin, source: target, data: { type: "alina:unavailable" } }));
    });
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(within(panel).queryByRole("alert")).toBeNull();
    skip(panel, "focus");
    await waitFor(() => expect(sideOf(panel, "action").hasAttribute("data-current")).toBe(true));
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
  });

  it("«Stäng av rösten» tar bort scenen för resten av besöket, även efter bakåtknappen", async () => {
    const fetchMock = answerVoice({ remaining: 3, canStart: true, inBuilder: false, voice: true });
    render(<QuickDemoPage {...voiceProps} />);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    await within(panel).findByTitle("Alina i studion");
    fireEvent.click(within(panel).getByRole("button", { name: "Stäng av rösten" }));
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    // Without the scene: no button, and the conversation goes on in text.
    expect(within(panel).queryByRole("button", { name: "Stäng av rösten" })).toBeNull();
    // The button went away with the scene: focus is on the current question.
    expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: personal.questions[0].prompt }));
    expect(within(panel).queryByRole("alert")).toBeNull();
    skip(panel, "focus");
    await waitFor(() => expect(sideOf(panel, "action").hasAttribute("data-current")).toBe(true));
    // The back button's new state call offers the voice again: the choice stands.
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await waitFor(() => expect(demoActions(fetchMock.mock.calls)).toEqual(["state", "state"]));
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    await settled(fetchMock);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(configCalls(fetchMock)).toBe(1);
  });

  it("visar scenen först när ytan under rubrikraden och cookie-remsan är hög nog", async () => {
    // The real observer reports the area's height; here the test does.
    const observers: Array<(height: number) => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        // Only the area the sheet stands in, not the panel's log.
        if (target.className.includes("bg-zinc-900"))
          observers.push((height) => this.callback([{ contentRect: { height } } as ResizeObserverEntry], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    });
    const resize = (height: number) => act(() => observers.forEach((report) => report(height)));
    // A phone on its first visit: no stored cookie choice, so the strip is on its way.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 767px)", media: query,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    localStorage.removeItem(LANYARD_CONSENT_KEY);
    const fetchMock = answerVoice({ remaining: 3, canStart: true, inBuilder: false, voice: true });
    render(<QuickDemoPage {...voiceProps} />);
    // Before the strip is there the area looks tall enough, but will not stay so.
    resize(ALINA_SCENE_MIN_AREA_PX + 7);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    await waitFor(() => expect(configCalls(fetchMock)).toBe(1));
    await settled(fetchMock);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    // The strip is there. A 360×640 phone has 443 px left: the scene would hide the question.
    document.documentElement.style.setProperty("--cookie-banner-h", "104px");
    resize(ALINA_SCENE_MIN_AREA_PX - 97);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    await waitFor(() => expect(configCalls(fetchMock)).toBe(1));
    await settled(fetchMock);
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Stäng av rösten" })).toBeNull();
    // The visitor chose: the strip is gone, and the scene comes and says the line that applies now.
    localStorage.setItem(LANYARD_CONSENT_KEY, "declined");
    document.documentElement.style.removeProperty("--cookie-banner-h");
    resize(ALINA_SCENE_MIN_AREA_PX);
    await within(panel).findByTitle("Alina i studion");
    const { post } = readyScene();
    expect(replies(post)).toEqual([alinaOpeningLine(personal, true)]);
    // Too little room again (the window was made smaller): back to text.
    resize(ALINA_SCENE_MIN_AREA_PX - 1);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(within(panel).getByRole("heading", { name: personal.questions[0].prompt })).toBeTruthy();
    localStorage.removeItem(LANYARD_CONSENT_KEY);
  });

  it("är tyst efter «Titta på skissen först» tills nästa rad kommer", async () => {
    answerVoice({ remaining: 3, canStart: true, inBuilder: false, voice: true });
    render(<QuickDemoPage {...voiceProps} />);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    // The scene comes after the config's answer, later than the heading.
    await screen.findByTitle("Alina i studion");
    readyScene();
    fireEvent.click(screen.getByRole("button", { name: "Titta på skissen först" }));
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tillbaka till Alina" }));
    const { post } = readyScene();
    expect(post).not.toHaveBeenCalled();
    skip(screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" }), "focus");
    await waitFor(() => expect(replies(post)).toEqual([personal.questions[1].prompt]));
  });

  it.each([
    ["state erbjuder ingen röst", { remaining: 3, canStart: true, inBuilder: false }, { enabled: true }, 0],
    ["config säger av", { remaining: 3, canStart: true, inBuilder: false, voice: true }, { enabled: false, reason: "campaign_cap" }, 1],
  ])("visar ingen scen när %s", async (_label, state, config, calls) => {
    const fetchMock = answerVoice(state, config);
    render(<QuickDemoPage {...voiceProps} />);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    await waitFor(() => expect(configCalls(fetchMock)).toBe(calls));
    // The config's answer must be read before the absence of the scene says anything.
    await settled(fetchMock);
    expect(configCalls(fetchMock)).toBe(calls);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
  });

  it("frågar om rösten igen efter bakåtknappen och glömmer den gamla", async () => {
    let voice = true;
    const fetchMock = vi.fn(async (url: string) => url === "/api/alina/config"
      ? new Response(JSON.stringify({ enabled: true }), { status: 200 })
      : new Response(JSON.stringify({ remaining: 3, canStart: true, inBuilder: false, ...(voice ? { voice: true } : {}) }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<QuickDemoPage {...voiceProps} />);
    await screen.findByTitle("Alina i studion");
    voice = false;
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    await waitFor(() => expect(demoActions(fetchMock.mock.calls)).toEqual(["state", "state"]));
    await settled(fetchMock);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/alina/config")).toHaveLength(1);
  });
});
