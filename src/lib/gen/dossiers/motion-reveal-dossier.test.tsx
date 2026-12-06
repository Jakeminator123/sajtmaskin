import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HoverLift,
  Reveal,
  Stagger,
  StaggerItem,
} from "../../../../data/dossiers/soft/motion-reveal/components/motion-primitives";

// framer-motion läser prefers-reduced-motion en gång per modulinstans, så fallet
// med minskad rörelse bor i motion-reveal-reduced-motion.test.tsx.
function stubMatchMedia(reduceMotion: boolean) {
  const impl = vi.fn((query: string) => ({
    matches: reduceMotion && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    onchange: null,
  }));
  vi.stubGlobal("matchMedia", impl);
  window.matchMedia = impl as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAll() {
  return render(
    <div>
      <Reveal className="reveal">
        <h2>Våra tjänster</h2>
      </Reveal>
      <Stagger as="ul" className="list">
        <StaggerItem as="li">Hudvård</StaggerItem>
        <StaggerItem as="li">Massage</StaggerItem>
      </Stagger>
      <HoverLift className="card">Boka tid</HoverLift>
    </div>,
  );
}

describe("motion-primitiver — animationer (motion-reveal)", () => {
  it("renderar allt innehåll med rätt element och klasser vid normal rörelse", () => {
    stubMatchMedia(false);
    const { container } = renderAll();

    expect(screen.getByRole("heading", { name: "Våra tjänster" })).toBeTruthy();
    expect(container.querySelector("ul.list")?.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelector(".card")?.textContent).toBe("Boka tid");
    // Initial state hides the reveal until it scrolls into view.
    expect(container.querySelector(".reveal")?.getAttribute("style")).toContain("opacity: 0");
  });
});
