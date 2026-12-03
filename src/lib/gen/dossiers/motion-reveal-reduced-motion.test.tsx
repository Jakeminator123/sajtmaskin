import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HoverLift,
  Reveal,
  Stagger,
  StaggerItem,
} from "../../../../data/dossiers/soft/motion-reveal/components/motion-primitives";

// Egen fil: framer-motion läser prefers-reduced-motion en gång per modulinstans.
beforeEach(() => {
  const impl = vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("motion-primitiver vid prefers-reduced-motion (motion-reveal)", () => {
  it("visar allt direkt utan dold startposition", () => {
    const { container } = render(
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

    expect(screen.getByRole("heading", { name: "Våra tjänster" })).toBeTruthy();
    for (const selector of [".reveal", "ul.list", "li", ".card"]) {
      const el = container.querySelector(selector);
      expect(el, selector).toBeTruthy();
      expect(el?.getAttribute("style") ?? "").not.toContain("opacity");
    }
    expect(container.querySelectorAll("li")).toHaveLength(2);
  });
});
