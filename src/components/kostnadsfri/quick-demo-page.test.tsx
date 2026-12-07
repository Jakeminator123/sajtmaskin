// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
