import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ConsentGate,
  CookieConsent,
  CookieSettingsButton,
} from "../../../../data/dossiers/soft/cookie-consent/components/cookie-consent";
import {
  CONSENT_STORAGE_KEY,
  saveConsent,
} from "../../../../data/dossiers/soft/cookie-consent/components/cookie-consent-store";

function Site() {
  return (
    <>
      <ConsentGate category="analytics" fallback={<p>Statistik avstängd</p>}>
        <p>Statistik laddad</p>
      </ConsentGate>
      <ConsentGate category="marketing">
        <p>Film laddad</p>
      </ConsentGate>
      <CookieConsent policyHref="/integritetspolicy" />
      <CookieSettingsButton />
    </>
  );
}

function storedChoices(): unknown {
  const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { choices: unknown }).choices : null;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CookieConsent — cookie-samtycke (cookie-consent)", () => {
  it("visar rutan vid första besöket och håller allt valfritt avstängt", () => {
    render(<Site />);

    expect(screen.getByRole("region", { name: "Vi använder cookies" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Läs mer" }).getAttribute("href")).toBe("/integritetspolicy");
    expect(screen.getByText("Statistik avstängd")).toBeTruthy();
    expect(screen.queryByText("Statistik laddad")).toBeNull();
    expect(screen.queryByText("Film laddad")).toBeNull();
    expect(storedChoices()).toBeNull();
  });

  it("renderar ingen ruta och inget grindat innehåll på servern", () => {
    const html = renderToString(<Site />);

    expect(html).not.toContain("Vi använder cookies");
    expect(html).not.toContain("Statistik laddad");
    expect(html).toContain("Statistik avstängd");
  });

  it("nekar med ett klick, sparar svaret och stänger rutan", () => {
    render(<Site />);

    fireEvent.click(screen.getByRole("button", { name: "Bara nödvändiga" }));

    expect(screen.queryByRole("region", { name: "Vi använder cookies" })).toBeNull();
    expect(storedChoices()).toEqual({ analytics: false, marketing: false });
    expect(screen.queryByText("Statistik laddad")).toBeNull();
  });

  it("godkänner allt med ett klick och laddar grindat innehåll utan omladdning", () => {
    render(<Site />);

    fireEvent.click(screen.getByRole("button", { name: "Godkänn alla" }));

    expect(storedChoices()).toEqual({ analytics: true, marketing: true });
    expect(screen.getByText("Statistik laddad")).toBeTruthy();
    expect(screen.getByText("Film laddad")).toBeTruthy();
  });

  it("har inga förkryssade val och sparar bara det besökaren kryssar i", () => {
    render(<Site />);

    fireEvent.click(screen.getByRole("button", { name: "Anpassa" }));
    const statistics = screen.getByRole("checkbox", { name: /Statistik/u }) as HTMLInputElement;
    const marketing = screen.getByRole("checkbox", { name: /Marknadsföring/u }) as HTMLInputElement;
    expect(statistics.checked).toBe(false);
    expect(marketing.checked).toBe(false);
    expect((screen.getByRole("checkbox", { name: /Nödvändiga/u }) as HTMLInputElement).disabled).toBe(true);

    fireEvent.click(statistics);
    fireEvent.click(screen.getByRole("button", { name: "Spara mina val" }));

    expect(storedChoices()).toEqual({ analytics: true, marketing: false });
    expect(screen.getByText("Statistik laddad")).toBeTruthy();
    expect(screen.queryByText("Film laddad")).toBeNull();
  });

  it("visar inte rutan igen för den som redan har svarat, men låter svaret ändras från sidfoten", () => {
    saveConsent({ analytics: true, marketing: true });
    render(<Site />);
    expect(screen.queryByRole("region", { name: "Vi använder cookies" })).toBeNull();
    expect(screen.getByText("Film laddad")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cookieinställningar" }));
    fireEvent.click(screen.getByRole("button", { name: "Anpassa" }));
    const marketing = screen.getByRole("checkbox", { name: /Marknadsföring/u }) as HTMLInputElement;
    expect(marketing.checked).toBe(true);
    fireEvent.click(marketing);
    fireEvent.click(screen.getByRole("button", { name: "Spara mina val" }));

    expect(storedChoices()).toEqual({ analytics: true, marketing: false });
    expect(screen.queryByText("Film laddad")).toBeNull();
    expect(screen.getByText("Statistik laddad")).toBeTruthy();
  });

  it("behandlar trasig lagrad data som obesvarad", () => {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, "{inte json");
    render(<Site />);

    expect(screen.getByRole("region", { name: "Vi använder cookies" })).toBeTruthy();
    expect(screen.queryByText("Statistik laddad")).toBeNull();
  });

  it("håller svaret under sidvisningen när webbläsaren blockerar lagring", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<Site />);

    fireEvent.click(screen.getByRole("button", { name: "Godkänn alla" }));

    expect(screen.queryByRole("region", { name: "Vi använder cookies" })).toBeNull();
    expect(screen.getByText("Statistik laddad")).toBeTruthy();
  });
});
