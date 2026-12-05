import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { emitDotLottieStubEvent } from "@lottiefiles/dotlottie-react";
import { readRiveStubParams } from "@rive-app/react-canvas";

import { AnimatedLogoLottie } from "../../../../data/dossiers/soft/animated-logo-lottie/components/animated-logo-lottie";
import { AnimatedLogoRive } from "../../../../data/dossiers/soft/animated-logo-rive/components/animated-logo-rive";
import {
  AnimatedLogoDraw,
  AnimatedLogoReveal,
} from "../../../../data/dossiers/soft/animated-logo-svg/components/animated-logo";

// Spelarna (dotLottie, Rive) är aliasade till inerta stubbar (tests/stubs):
// testerna bevisar omslagens kontrakt, inte bibliotekens uppspelning.

function stubReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduce && query.includes("reduce"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    })),
  );
  window.matchMedia = globalThis.matchMedia;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AnimatedLogoDraw / AnimatedLogoReveal — animerad logotyp utan paket (animated-logo-svg)", () => {
  it("ritar varje linje i logotypen och bär företagsnamnet", () => {
    stubReducedMotion(false);
    render(<AnimatedLogoDraw label="Nordljus Bygg" viewBox="0 0 120 40" paths={["M4 36 L20 4", "M12 24 H28"]} />);

    const logo = screen.getByRole("img", { name: "Nordljus Bygg" });
    expect(logo.getAttribute("viewBox")).toBe("0 0 120 40");
    expect([...logo.querySelectorAll("path")].map((path) => path.getAttribute("d"))).toEqual([
      "M4 36 L20 4",
      "M12 24 H28",
    ]);
  });

  it("behåller logotypens innehåll och namn när den tonas in", () => {
    stubReducedMotion(false);
    render(
      <AnimatedLogoReveal>
        <svg role="img" aria-label="Nordljus Bygg" data-logo="egen" />
      </AnimatedLogoReveal>,
    );

    expect(screen.getByRole("img", { name: "Nordljus Bygg" }).getAttribute("data-logo")).toBe("egen");
  });
});

describe("AnimatedLogoLottie — kundens Lottie-fil (animated-logo-lottie)", () => {
  const props = { src: "/logo.lottie", staticSrc: "/logo.svg", label: "Nordljus Bygg", width: 160, height: 48 };

  it("spelar filen en gång i en yta med fast storlek", () => {
    stubReducedMotion(false);
    render(<AnimatedLogoLottie {...props} />);

    const logo = screen.getByRole("img", { name: "Nordljus Bygg" });
    expect(logo.style.width).toBe("160px");
    expect(logo.style.height).toBe("48px");
    const player = screen.getByTestId("dotlottie");
    expect(player.getAttribute("data-src")).toBe("/logo.lottie");
    expect(player.getAttribute("data-autoplay")).toBe("true");
    expect(player.getAttribute("data-loop")).toBe("false");
    expect(logo.querySelector("img")).toBeNull();
  });

  it("visar den stilla logotypen när animationen inte kan laddas", () => {
    stubReducedMotion(false);
    render(<AnimatedLogoLottie {...props} />);

    act(() => emitDotLottieStubEvent("loadError"));

    expect(screen.queryByTestId("dotlottie")).toBeNull();
    expect(screen.getByRole("img", { name: "Nordljus Bygg" }).querySelector("img")?.getAttribute("src")).toBe("/logo.svg");
  });

  it("laddar ingen spelare för besökare med minskad rörelse", () => {
    stubReducedMotion(true);
    render(<AnimatedLogoLottie {...props} />);

    expect(screen.queryByTestId("dotlottie")).toBeNull();
    expect(screen.getByRole("img", { name: "Nordljus Bygg" }).querySelector("img")?.getAttribute("src")).toBe("/logo.svg");
  });
});

describe("AnimatedLogoRive — kundens Rive-fil (animated-logo-rive)", () => {
  const props = { src: "/logo.riv", staticSrc: "/logo.svg", label: "Nordljus Bygg", width: 160, height: 48 };

  it("spelar filen med den namngivna state machinen", () => {
    stubReducedMotion(false);
    render(<AnimatedLogoRive {...props} stateMachine="Hover" />);

    const player = screen.getByTestId("rive");
    expect(player.getAttribute("data-src")).toBe("/logo.riv");
    expect(player.getAttribute("data-state-machines")).toBe("Hover");
    expect(player.getAttribute("data-autoplay")).toBe("true");
    expect(screen.getByRole("img", { name: "Nordljus Bygg" }).style.width).toBe("160px");
  });

  it("visar den stilla logotypen när filen inte kan laddas", () => {
    stubReducedMotion(false);
    render(<AnimatedLogoRive {...props} />);

    act(() => readRiveStubParams()?.onLoadError?.());

    expect(screen.queryByTestId("rive")).toBeNull();
    expect(screen.getByRole("img", { name: "Nordljus Bygg" }).querySelector("img")?.getAttribute("src")).toBe("/logo.svg");
  });

  it("laddar ingen runtime för besökare med minskad rörelse", () => {
    stubReducedMotion(true);
    render(<AnimatedLogoRive {...props} />);

    expect(screen.queryByTestId("rive")).toBeNull();
    expect(screen.getByRole("img", { name: "Nordljus Bygg" }).querySelector("img")?.getAttribute("src")).toBe("/logo.svg");
  });
});
