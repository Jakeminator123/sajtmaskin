// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAlinaStart } from "@/lib/kostnadsfri/alina-questions";
import type { ThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { QuickDemoPage } from "./quick-demo-page";

vi.mock("@/lib/ads/fire-google-ads-conversion", () => ({
  hasAcceptedCookieConsent: () => false,
  subscribeCookieConsent: () => () => {},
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
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      kind: "state",
      editKey: "e".repeat(43),
      firstLoad: true,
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
      switchAccount: false,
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

    fireEvent.click(screen.getByRole("button", { name: "Tillbaka till Alina" }));
    const back = screen.getByRole("complementary", { name: "Alina, Sajtmaskins sajtagent" });
    expect(back.textContent).toContain("Flygtaxi");
    expect(within(back).getByRole("heading", { name: alina.questions[1].prompt })).toBeTruthy();
    expect(screen.getByTestId("alina-fx")).toBeTruthy();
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
    expect(bodyOf(builderCall)).toEqual({ kind: "builder", switchAccount: false });
    expect((await within(panel).findByRole("alert")).textContent).toBe("Fortsätt redigera i byggaren.");
  });

  it("visar dagens kort när länken inte får starta", async () => {
    const fetchMock = answerFlow({ remaining: 3, canStart: false });
    render(<QuickDemoPage {...mailProps} />);
    await waitFor(() => expect(screen.getByRole("complementary").textContent).toContain("Öppna länken från mejlet"));
    expect(screen.queryByTestId("alina-fx")).toBeNull();
    expect(screen.queryByRole("log")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

  it("säger direkt att den grå sidan är ett första utkast till hemsidan och att det inte kostar något", async () => {
    answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    const greeting = screen.getByRole("log").textContent ?? "";
    expect(greeting).toContain("första utkast till er hemsida");
    expect(greeting).toContain("Det kostar inget");
  });

  it("skickar tillståndsanropet en gång per sidvisning, även när fliken byts", async () => {
    const fetchMock = answerFlow({ remaining: 3, canStart: true, inBuilder: false });
    render(<QuickDemoPage {...mailProps} />);
    await screen.findByRole("heading", { name: alina.questions[0].prompt });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.every((call) => bodyOf(call).kind !== "view")).toBe(true);
  });
});
