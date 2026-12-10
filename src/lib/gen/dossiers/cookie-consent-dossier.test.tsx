import fs from "node:fs";
import path from "node:path";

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

/**
 * Innehållet mellan `<ConsentGate …>` och `</ConsentGate>` i instruktionens
 * kodexempel. Öppningstaggen slutar vid första `>` utanför `{…}`, så JSX i
 * `fallback` räknas inte som grindat innehåll.
 */
function consentGateBodies(markdown: string): string[] {
  const code = [...markdown.matchAll(/```[a-z]*\n([\s\S]*?)```/gu)].map((match) => match[1]).join("\n");
  const bodies: string[] = [];
  let from = 0;
  for (;;) {
    const start = code.indexOf("<ConsentGate", from);
    if (start < 0) return bodies;
    let depth = 0;
    let index = start;
    for (; index < code.length; index += 1) {
      const char = code[index];
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
      else if (char === ">" && depth === 0) break;
    }
    const end = code.indexOf("</ConsentGate>", index);
    if (end < 0) return bodies;
    bodies.push(code.slice(index + 1, end).trim());
    from = end;
  }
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
  vi.unstubAllGlobals();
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

  it("hämtar inget grindat innehåll före samtycke, varken på servern eller i webbläsaren", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    // Rätt mönster enligt instruktionen: det grindade innehållet är en egen klientkomponent.
    function TrackingPixel() {
      return (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- en spårningspixel är en vanlig <img> */}
          <img src="/prov/gated-analytics.svg?gate=analytics" alt="" />
          <iframe src="https://www.youtube-nocookie.com/embed/prov" title="Presentationsfilm" />
          <script async src="https://example.test/pixel.js" />
        </>
      );
    }
    const page = (
      <>
        <ConsentGate category="analytics">
          <TrackingPixel />
        </ConsentGate>
        <CookieConsent />
      </>
    );

    const html = renderToString(page);
    expect(html).not.toContain("gated-analytics.svg");
    expect(html).not.toContain("youtube-nocookie.com");
    expect(html).not.toContain("pixel.js");
    expect(html).not.toMatch(/rel="preload"/u);

    const { container } = render(page);
    expect(container.querySelector("img, iframe, script")).toBeNull();
    expect(document.head.querySelector('link[rel="preload"]')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Godkänn alla" }));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/prov/gated-analytics.svg?gate=analytics");
  });

  it("lär modellen att lägga grindat innehåll i en klientkomponent, inte som HTML-element i grinden", () => {
    const dir = path.resolve(__dirname, "../../../../data/dossiers/soft/cookie-consent");
    const instructions = fs.readFileSync(path.join(dir, "instructions.md"), "utf8");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as { summary: string };

    // En <img> som en serverkomponent lägger i grinden förladdas av webbläsaren före samtycke.
    const gateBodies = consentGateBodies(instructions);
    expect(gateBodies.length).toBeGreaterThan(0);
    for (const body of gateBodies) {
      expect(body, `HTML-element direkt i ConsentGate i instructions.md:\n${body}`).not.toMatch(/<[a-z]/u);
    }
    expect(instructions).toMatch(/"use client"/u);
    // Kompakt läge: bara sammanfattningen når modellen, så regeln måste stå där.
    expect(manifest.summary).toMatch(/"use client"/u);
    expect(manifest.summary).toMatch(/preloaded before consent/u);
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
