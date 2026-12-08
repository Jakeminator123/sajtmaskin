// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAlinaAvatarConfigForTests } from "@/lib/avatar/use-alina-config";
import { ALINA_CLOSING_LINES, buildAlinaStart } from "@/lib/kostnadsfri/alina-questions";
import { alinaOpeningLine } from "@/lib/kostnadsfri/alina-voice-lines";
import type { ThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { LANYARD_CONSENT_KEY } from "@/components/landing-v2/lanyard-consent";
import { ALINA_SCENE_MIN_AREA_PX, QuickDemoPage } from "./quick-demo-page";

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
    expect(within(header).getByText("Privat sajtförslag från Sajtmaskin").className).toContain("max-sm:sr-only");

    // Varje knapp som syns på mobil har minst 44 px tryckyta.
    const toggles = screen.getByRole("group", { name: "Visa förslaget som" });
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
    const frame = screen.getByTitle("Sajtförslag för Jalles Taxi AB");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.className).toContain("w-full");
    fireEvent.click(screen.getByRole("button", { name: "Mobil" }));
    expect(screen.getByRole("button", { name: "Mobil" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTitle("Sajtförslag för Jalles Taxi AB")).toBe(frame);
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
  return screen.getByTitle("Sajtförslag för Jalles Taxi AB");
}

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

  it("ställer en fråga i taget, lyfter det grå och skickar svaren i ordning när bygget startas", async () => {
    let releaseBuild: (value: Response) => void = () => {};
    const fetchMock = answerFlow(
      { remaining: 3, canStart: true, inBuilder: false },
      () => new Promise<Response>((resolve) => (releaseBuild = resolve)),
    );
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(panel.textContent).toContain("Hej Jalles Taxi, jag är Alina.");
    expect(panel.textContent).toContain("Taxi i Kiruna");
    expect(within(panel).getByRole("log").getAttribute("aria-live")).toBe("polite");

    // Fråga 1: företagets egna verksamheter som snabbval.
    const [focusQ, actionQ, edgeQ] = alina.questions;
    expect(within(panel).getByRole("heading", { name: focusQ.prompt })).toBeTruthy();
    expect(within(panel).queryByRole("heading", { name: actionQ.prompt })).toBeNull();
    expect(screen.queryByRole("button", { name: "Öppna i byggaren" })).toBeNull();
    expect(frame().className).toContain("grayscale opacity-40");
    fireEvent.click(within(panel).getByRole("button", { name: "Taxiresor" }));

    // Fråga 2 får fokus; det grå lyfter ett steg.
    const second = await within(panel).findByRole("heading", { name: actionQ.prompt });
    expect(document.activeElement).toBe(second);
    expect(frame().className).toContain("grayscale-[66%]");
    expect(panel.textContent).toContain("Taxiresor");
    fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));

    // Fråga 3 med fritext.
    await within(panel).findByRole("heading", { name: edgeQ.prompt });
    expect(frame().className).toContain("grayscale-[33%]");
    const input = within(panel).getByLabelText(edgeQ.freeTextLabel) as HTMLInputElement;
    expect(input.maxLength).toBe(200);
    fireEvent.change(input, { target: { value: "  Vi kör   dygnet runt  " } });
    fireEvent.click(within(panel).getByRole("button", { name: "Skicka" }));

    const build = await within(panel).findByRole("button", { name: "Bygg vår sajt" });
    expect(document.activeElement).toBe(build);
    expect(frame().className).toContain("grayscale-0 opacity-100");
    fireEvent.click(build);

    await waitFor(() => expect(within(panel).getByText("Jag startar bygget nu …").className).toContain("fx-shimmer-text"));
    const builderCall = fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder");
    expect(bodyOf(builderCall)).toEqual({
      kind: "builder",
      start: {
        answers: [
          { questionId: "focus", choiceId: "offering-0" },
          { questionId: "action", skipped: true },
          { questionId: "edge", text: "Vi kör dygnet runt" },
        ],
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
  });

  it("låter kunden titta på utkastet i färg och komma tillbaka till samma samtal", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    fireEvent.click(within(panel).getByRole("button", { name: "Flygtaxi" }));
    await within(panel).findByRole("heading", { name: alina.questions[1].prompt });

    fireEvent.click(within(panel).getByRole("button", { name: "Titta på utkastet först" }));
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
    for (let index = 0; index < alina.questions.length; index += 1) {
      fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    }
    fireEvent.click(await within(panel).findByRole("button", { name: "Titta på utkastet först" }));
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
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("visar kortet för en länk som inte får starta när kontot har sparats under tiden (403 efter bakåtknappen)", async () => {
    let claimed = false;
    vi.stubGlobal("fetch", vi.fn(async () => claimed
      ? new Response(JSON.stringify({ error: "Sajtförslaget är inte tillgängligt." }), { status: 403 })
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
      for (let index = 0; index < alina.questions.length; index += 1) {
        fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
      }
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

  it("erbjuder «Fortsätt där ni slutade» utan frågor när sajten redan ligger i byggaren", async () => {
    const fetchMock = answerFlow(
      { remaining: 2, canStart: true, inBuilder: true },
      async () => new Response(JSON.stringify({ error: "Fortsätt redigera i byggaren." }), { status: 409 }),
    );
    render(<QuickDemoPage {...mailProps} />);
    const proceed = await screen.findByRole("button", { name: "Fortsätt där ni slutade" });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(within(panel).queryByRole("heading")).toBeNull();
    expect(screen.queryByTestId("alina-fx")).toBeNull();
    expect(frame().className).not.toMatch(/(?:^|\s)grayscale(?:\s|$)/);
    fireEvent.click(proceed);
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => bodyOf(call).kind === "builder")).toBe(true));
    const builderCall = fetchMock.mock.calls.find((call) => bodyOf(call).kind === "builder");
    expect(bodyOf(builderCall)).toEqual({ kind: "builder" });
    expect((await within(panel).findByRole("alert")).textContent).toBe("Fortsätt redigera i byggaren.");
  });

  // Återinträde (ägarbeslut 2026-12-07): past the proposal's time limit the server
  // refuses the download, so the page does not offer it.
  it("erbjuder ingen nedladdning efter förslagets tidsgräns, bara byggaren", async () => {
    answerFlow({ remaining: 0, canStart: true, inBuilder: true, live: true });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("button", { name: "Fortsätt där ni slutade" });
    expect(screen.getByRole("button", { name: "Ladda ned ursprungsförslaget" })).toBeTruthy();
    cleanup();

    answerFlow({ remaining: 0, canStart: true, inBuilder: true, live: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("button", { name: "Fortsätt där ni slutade" });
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

    fireEvent.click(within(panel).getByRole("button", { name: "Titta på utkastet först" }));
    expect(frame().hasAttribute("tabindex")).toBe(false);
    const back = screen.getByRole("button", { name: "Tillbaka till Alina" });
    expect(back.compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("lämnar plats för cookie-remsan på mobil så att Alinas knappar syns vid första besöket", async () => {
    answerFlow({ remaining: 2, canStart: true, inBuilder: true });
    const { container } = render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("button", { name: "Fortsätt där ni slutade" });
    const main = container.querySelector("main")!;
    expect(main.className).toContain("var(--cookie-banner-h,0px)");
    expect(main.className).not.toMatch(/(?:^|\s)h-dvh(?:\s|$)/);
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(panel.compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("säger direkt att den grå sidan är ett första utkast till sajten och att det inte kostar något", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const greeting = screen.getByRole("log").textContent ?? "";
    expect(greeting).toContain("första utkast till er sajt");
    expect(greeting).toContain("Bygget kostar inget");
  });

  it("rapporterar trattsteg med mejlets token: sidvisning, visade och besvarade frågor med tid, sidtid", async () => {
    const fetchMock = answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    fireEvent.click(within(panel).getByRole("button", { name: "Taxiresor" }));
    await within(panel).findByRole("heading", { name: alina.questions[1].prompt });
    fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    await within(panel).findByRole("heading", { name: alina.questions[2].prompt });
    fireEvent.click(within(panel).getByRole("button", { name: "Titta på utkastet först" }));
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
      "sidvisning", "fraga1-visad", "fraga1-svar", "fraga2-visad", "fraga2-hopp", "fraga3-visad", "alina-titta", "sidtid",
    ]);
    for (const timed of events.filter((item) => /svar|hopp|sidtid/.test(item.event))) {
      expect(typeof timed.value).toBe("number");
      expect(timed.value).toBeGreaterThanOrEqual(0);
    }
    // Inget om svaren själva och inget mejl-id från sidan: servern tar mejl-id:t ur token.
    expect(JSON.stringify(bodies)).not.toContain("Taxiresor");
    expect(JSON.stringify(bodies)).not.toMatch(/mail|messageId/i);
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
    for (let index = 0; index < alina.questions.length; index += 1) {
      fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    }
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
    for (let index = 0; index < alina.questions.length; index += 1) {
      fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    }
    await within(panel).findByRole("button", { name: "Bygg vår sajt" });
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
    for (let index = 0; index < alina.questions.length; index += 1) {
      fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    }
    // With no free change left the build does not start by itself: no build promise anywhere.
    await within(panel).findByRole("button", { name: remaining < 1 ? "Öppna i byggaren" : "Bygg vår sajt" });
    expect(panel.textContent).toContain(text);
    expect(panel.textContent).not.toMatch(/-\d|två fria ändringar kvar/);
    if (remaining < 1) {
      expect(panel.textContent).not.toContain("kostar inget");
      expect(panel.textContent).not.toContain("sedan bygger jag");
      expect(within(panel).queryByRole("button", { name: "Bygg vår sajt" })).toBeNull();
      expect(panel.textContent).toContain("Jag har tre korta frågor om vad sajten ska lyfta fram. Ni kan hoppa över det som inte passar.");
    }
  });

  it("läser in tillståndet igen och glömmer de gamla svaren när bakåtknappen visar sidan ur cachen", async () => {
    const state = { remaining: 3, canStart: true, inBuilder: false };
    const fetchMock = answerFlow(state, async () => new Response(JSON.stringify({ url: "/builder?project=p&chatId=c" }), { status: 200 }));
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, hash: "", origin: original.origin, assign } });
    try {
      render(<QuickDemoPage {...mailProps} />);
      await screen.findByRole("heading", { name: alina.questions[0].prompt });
      const panel = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
      for (let index = 0; index < alina.questions.length; index += 1) {
        fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
      }
      fireEvent.click(await within(panel).findByRole("button", { name: "Bygg vår sajt" }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith(expect.stringContaining("/builder?project=p&chatId=c")));

      // The builder now exists. The browser restores the page from its cache.
      state.inBuilder = true;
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
    fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    await within(panel).findByRole("heading", { name: alina.questions[1].prompt });
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(await screen.findByRole("heading", { name: alina.questions[0].prompt })).toBeTruthy();
    expect(screen.getByRole("complementary").textContent).not.toContain("Hoppade över");
  });

  it("monterar samtalsloggen tom och fyller den efteråt, så att skärmläsaren läser hälsningen och första frågan", async () => {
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
    expect(log.textContent).toContain("Hej Jalles Taxi, jag är Alina.");
    expect(within(log).getByRole("heading", { name: alina.questions[0].prompt })).toBeTruthy();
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
    // The scene sits between the sheet's head and the log, and stays small.
    expect(frame.compareDocumentPosition(within(panel).getByRole("log")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(frame.parentElement!.className).toMatch(/(?:^|\s)shrink-0(?:\s|$)/);
    // With the scene the sheet is taller on a phone, so the question and the answers fit below it.
    // Never taller than the area it stands in, so its head is not cut by the cookie strip.
    expect(panel.className).toContain("max-h-[min(84dvh,100%)]");
    expect(panel.className).not.toContain("max-h-[60dvh]");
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
    await within(panel).findByRole("heading", { name: personal.questions[1].prompt });
    expect(replies(post).at(-1)).toBe(personal.questions[1].prompt);
    fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    await within(panel).findByRole("heading", { name: personal.questions[2].prompt });
    fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    await within(panel).findByRole("button", { name: "Bygg vår sajt" });
    expect(replies(post)).toEqual([
      alinaOpeningLine(personal, true), personal.questions[1].prompt, personal.questions[2].prompt, ALINA_CLOSING_LINES.answered,
    ]);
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
    fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    expect(await within(panel).findByRole("heading", { name: personal.questions[1].prompt })).toBeTruthy();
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
    // Without the scene: the usual sheet height, no button, and the conversation goes on in text.
    expect(within(panel).queryByRole("button", { name: "Stäng av rösten" })).toBeNull();
    expect(panel.className).toContain("max-h-[60dvh]");
    expect(panel.className).not.toContain("84dvh");
    // The button went away with the scene: focus is on the current question.
    expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: personal.questions[0].prompt }));
    expect(within(panel).queryByRole("alert")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Hoppa över" }));
    expect(await within(panel).findByRole("heading", { name: personal.questions[1].prompt })).toBeTruthy();
    // The back button's new state call offers the voice again: the choice stands.
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url !== "/api/alina/config")).toHaveLength(2));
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
    expect(panel.className).toContain("max-h-[60dvh]");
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

  it("är tyst efter «Titta på utkastet först» tills nästa rad kommer", async () => {
    answerVoice({ remaining: 3, canStart: true, inBuilder: false, voice: true });
    render(<QuickDemoPage {...voiceProps} />);
    await screen.findByRole("heading", { name: personal.questions[0].prompt });
    // The scene comes after the config's answer, later than the heading.
    await screen.findByTitle("Alina i studion");
    readyScene();
    fireEvent.click(screen.getByRole("button", { name: "Titta på utkastet först" }));
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tillbaka till Alina" }));
    const { post } = readyScene();
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Hoppa över" }));
    await screen.findByRole("heading", { name: personal.questions[1].prompt });
    expect(replies(post)).toEqual([personal.questions[1].prompt]);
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
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url !== "/api/alina/config")).toHaveLength(2));
    await settled(fetchMock);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/alina/config")).toHaveLength(1);
  });
});
