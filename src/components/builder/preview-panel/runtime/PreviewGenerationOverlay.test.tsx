import { readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeGenerationPill,
  PreviewGenerationOverlay,
  type PreviewGenerationOverlayProps,
} from "./PreviewGenerationOverlay";
import { PreviewPanelFrame } from "./PreviewPanelFrame";

const originalMatchMedia = window.matchMedia;

function setReducedMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => setReducedMotion(false));
afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

const BASE: PreviewGenerationOverlayProps = {
  scanning: false,
  generating: false,
  label: "Arbetar…",
  versionId: "ver_1",
  versionOnScreen: false,
};

function renderOverlay(props: Partial<PreviewGenerationOverlayProps> = {}) {
  return render(<PreviewGenerationOverlay {...BASE} {...props} />);
}

describe("describeGenerationPill", () => {
  it("nämner versionsnumret bara när den aktiva versionen själv står i ett arbetssteg", () => {
    expect(describeGenerationPill({ versionNumber: 3, status: "validating" })).toBe(
      "Bygger v3 · Validerar kod",
    );
    expect(
      describeGenerationPill({ versionNumber: 3, status: "repairing", repairPassIndex: 1 }),
    ).toBe("Bygger v3 · Reparerar version (1/2)");
    // Under själva strömmen är den aktiva versionen fortfarande den gamla:
    // då vore "Bygger v2" fel nummer, och strömmen kan vara ett rent chattsvar.
    expect(describeGenerationPill({ versionNumber: 2, status: "promoted" })).toBe("Arbetar…");
    expect(describeGenerationPill({ versionNumber: 2, status: "generating" })).toBe("Arbetar…");
    expect(describeGenerationPill({})).toBe("Arbetar…");
  });

  it("skriver aldrig ett versionsnummer som saknas eller är ogiltigt", () => {
    expect(describeGenerationPill({ versionNumber: null, status: "verifying" })).toBe(
      "Verifierar version",
    );
    expect(describeGenerationPill({ versionNumber: 0, status: "verifying" })).toBe(
      "Verifierar version",
    );
  });
});

describe("PreviewGenerationOverlay", () => {
  it("är ett dekorativt lager som aldrig tar pekarhändelser och ligger under z-10", () => {
    renderOverlay({ generating: true, scanning: true, versionOnScreen: true });
    const overlay = screen.getByTestId("preview-generation-overlay");
    expect(overlay.className).toContain("pointer-events-none");
    expect(overlay.className).toContain("z-[5]");
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
    // Inget inuti lagret får slå på pekarhändelser igen eller gå att fokusera.
    expect(overlay.querySelector("[class*='pointer-events-auto']")).toBeNull();
    expect(overlay.querySelector("button, a, input, [tabindex]")).toBeNull();
  });

  it("visar pillret med skimmertext och kantljus bara medan en generering pågår", () => {
    const view = renderOverlay();
    expect(screen.queryByTestId("preview-generation-pill")).toBeNull();
    expect(screen.queryByTestId("preview-fx-edge")).toBeNull();

    view.rerender(
      <PreviewGenerationOverlay {...BASE} generating label="Bygger v2 · Validerar kod" />,
    );
    const text = screen.getByText("Bygger v2 · Validerar kod");
    expect(text.className).toContain("fx-shimmer-text");
    // Fördröjd intoning: ett kort tillstånd blinkar inte.
    expect(screen.getByTestId("preview-generation-pill").className).toContain("fx-fade-in");
    expect(screen.getByTestId("preview-fx-edge")).toBeTruthy();

    view.rerender(<PreviewGenerationOverlay {...BASE} />);
    expect(screen.queryByTestId("preview-generation-pill")).toBeNull();
    expect(screen.queryByTestId("preview-fx-edge")).toBeNull();
  });

  it("visar skannerlinjen bara medan ramen är tom", () => {
    const view = renderOverlay({ scanning: true });
    expect(screen.getByTestId("preview-fx-scan").className).toContain("fx-scan");
    view.rerender(<PreviewGenerationOverlay {...BASE} />);
    expect(screen.queryByTestId("preview-fx-scan")).toBeNull();
  });

  it("sveper en gång per version, först när versionen syns", () => {
    const view = renderOverlay({ versionId: "ver_1", versionOnScreen: false });
    expect(screen.queryByTestId("preview-fx-sweep")).toBeNull();

    view.rerender(<PreviewGenerationOverlay {...BASE} versionId="ver_1" versionOnScreen />);
    const first = screen.getByTestId("preview-fx-sweep");

    // Samma version laddas om (sidbyte i previewn): samma nod, inget nytt svep
    // och inget avbrutet svep.
    view.rerender(<PreviewGenerationOverlay {...BASE} versionId="ver_1" versionOnScreen={false} />);
    expect(screen.getByTestId("preview-fx-sweep")).toBe(first);
    view.rerender(<PreviewGenerationOverlay {...BASE} versionId="ver_1" versionOnScreen />);
    expect(screen.getByTestId("preview-fx-sweep")).toBe(first);

    // Ny version som ännu inte syns: inget svep över den gamla sajten.
    view.rerender(<PreviewGenerationOverlay {...BASE} versionId="ver_2" versionOnScreen={false} />);
    expect(screen.queryByTestId("preview-fx-sweep")).toBeNull();

    // När den syns: en NY nod (ny nyckel), så CSS-animationen startar om.
    view.rerender(<PreviewGenerationOverlay {...BASE} versionId="ver_2" versionOnScreen />);
    const second = screen.getByTestId("preview-fx-sweep");
    expect(second).not.toBe(first);
    expect(second.isConnected).toBe(true);
    expect(first.isConnected).toBe(false);
  });

  it("sveper inte utan version", () => {
    renderOverlay({ versionId: null, versionOnScreen: true });
    expect(screen.queryByTestId("preview-fx-sweep")).toBeNull();
  });

  it("monterar ingen rörlig nod vid minskad rörelse, men behåller statustexten", () => {
    setReducedMotion(true);
    renderOverlay({
      scanning: true,
      generating: true,
      versionOnScreen: true,
      label: "Bygger v2 · Sparar version",
    });
    expect(screen.queryByTestId("preview-fx-scan")).toBeNull();
    expect(screen.queryByTestId("preview-fx-sweep")).toBeNull();
    const text = screen.getByText("Bygger v2 · Sparar version");
    expect(text.className).not.toContain("fx-shimmer-text");
    // Spinnern snurrar bara under `motion-safe`.
    const spinner = screen.getByTestId("preview-generation-pill").querySelector("svg");
    expect(spinner?.getAttribute("class")).toContain("motion-safe:animate-spin");
    expect(spinner?.getAttribute("class")).not.toMatch(/(^|\s)animate-spin/);
  });
});

function frameProps(
  props: Partial<React.ComponentProps<typeof PreviewPanelFrame>> = {},
): React.ComponentProps<typeof PreviewPanelFrame> {
  return {
    isLoading: false,
    iframeError: false,
    iframeErrorMessage: null,
    iframeDiagnosticCode: null,
    iframeRunbookLines: [],
    handleOpenInNewTab: vi.fn(),
    previewSrc: "https://preview.example/ver_1",
    iframeRef: { current: null },
    handleIframeLoad: vi.fn(),
    handleIframeError: vi.fn(),
    versionId: "ver_1",
    ...props,
  };
}

describe("PreviewPanelFrame — rörelselagret", () => {
  it("visar pillret över en synlig sajt medan en uppföljning byggs", () => {
    const view = render(<PreviewPanelFrame {...frameProps()} />);
    expect(screen.queryByTestId("preview-generation-pill")).toBeNull();

    view.rerender(
      <PreviewPanelFrame
        {...frameProps({ isGenerating: true, generationLabel: "Bygger v2 · Validerar kod" })}
      />,
    );
    expect(screen.getByText("Bygger v2 · Validerar kod")).toBeTruthy();
  });

  it("ligger efter iframen i DOM men under fel- och versionsoverlayerna, och fångar inga klick", () => {
    const view = render(
      <PreviewPanelFrame
        {...frameProps({
          isGenerating: true,
          versionMismatchPayload: {
            chatId: "chat_1",
            expectedVersionId: "ver_2",
            currentVersionId: "ver_1",
            msSinceMismatch: 1_000,
          },
        })}
      >
        <div data-testid="inspect-layer" className="absolute inset-0 z-20" />
      </PreviewPanelFrame>,
    );
    const overlay = screen.getByTestId("preview-generation-overlay");
    const iframe = screen.getByTitle("Preview");
    expect(iframe.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(overlay.className).toContain("pointer-events-none");
    // z-[5] < z-10 (fel/laddning) < z-20 (inspektion) < z-30 (versionsoverlay).
    expect(overlay.className).toContain("z-[5]");
    expect(screen.getByTestId("inspect-layer")).toBeTruthy();
    expect(view.container.querySelector(".z-30")).not.toBeNull();
  });

  it("ritar inget rörelselager under en fel-overlay", () => {
    render(
      <PreviewPanelFrame
        {...frameProps({
          isGenerating: true,
          iframeError: true,
          iframeDiagnosticCode: "preview_document_unreadable",
        })}
      />,
    );
    expect(screen.queryByTestId("preview-generation-overlay")).toBeNull();
  });

  it("behåller pillret vid en tyst ready-timeout, som inte ritar någon fel-overlay", () => {
    render(
      <PreviewPanelFrame
        {...frameProps({
          isGenerating: true,
          iframeError: true,
          iframeDiagnosticCode: "preview_ready_timeout",
        })}
      />,
    );
    expect(screen.getByTestId("preview-generation-pill")).toBeTruthy();
  });

  it("låter pillret vika för laddningskortet och skannar bara en tom ram", () => {
    vi.useFakeTimers();
    try {
      render(<PreviewPanelFrame {...frameProps({ isLoading: true, isGenerating: true })} />);

      // Före debouncen: inget laddningskort, ingen skannerlinje — men pillret.
      expect(screen.queryByTestId("preview-fx-scan")).toBeNull();
      expect(screen.getByTestId("preview-generation-pill")).toBeTruthy();

      // Laddningskortet syns: skannerlinje över den tomma ramen, inget pill.
      act(() => vi.advanceTimersByTime(400));
      expect(screen.getByText("Laddar...")).toBeTruthy();
      expect(screen.getByTestId("preview-fx-scan")).toBeTruthy();
      expect(screen.queryByTestId("preview-generation-pill")).toBeNull();

      // Dokumentet har laddat: ramen är inte tom längre, så ingen skannerlinje.
      fireEvent.load(screen.getByTitle("Preview"));
      expect(screen.queryByTestId("preview-fx-scan")).toBeNull();

      // Efter hard-capen är laddningsytan tyst och pillret tar över.
      act(() => vi.advanceTimersByTime(6_000));
      expect(screen.queryByText("Verifierar preview…")).toBeNull();
      expect(screen.getByTestId("preview-generation-pill")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sveper först när genereringen är klar och versionen syns", () => {
    const view = render(
      <PreviewPanelFrame {...frameProps({ isGenerating: true, versionOnScreen: true })} />,
    );
    expect(screen.queryByTestId("preview-fx-sweep")).toBeNull();

    view.rerender(
      <PreviewPanelFrame {...frameProps({ isGenerating: false, versionOnScreen: true })} />,
    );
    expect(screen.getByTestId("preview-fx-sweep")).toBeTruthy();
  });
});

describe("globals.css — fx-klassernas kontrakt", () => {
  const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  const start = css.indexOf("Förhandsvisningens rörelselager");
  const end = css.indexOf("/* --- Card Hover Effect --- */");
  const block = css.slice(start, end);

  it("har alla klasser som rörelselagret använder", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    for (const name of [
      "fx-scan",
      "fx-shimmer-text",
      "fx-version-sweep",
      "fx-edge-pulse",
      "fx-fade-in",
      // Alinas kub på förslagssidan: nätet, dess sidor och den lilla kuben.
      "fx-cube-net",
      "fx-cube-side",
      "fx-cube-box",
    ]) {
      expect(block, name).toContain(`.${name}`);
    }
  });

  it("stänger av varje animerad fx-klass vid prefers-reduced-motion", () => {
    const reduced = block.slice(block.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced.startsWith("@media")).toBe(true);
    // Varje regel utanför mediafrågan som sätter `animation` ska nämnas i den.
    const outside = block.slice(0, block.indexOf("@media (prefers-reduced-motion: reduce)"));
    const animated = new Set<string>();
    for (const rule of outside.matchAll(/(\.fx-[a-z0-9-]+)(?:::before)?\s*\{([^}]*)\}/g)) {
      if (/\banimation\s*:/.test(rule[2] ?? "")) animated.add(rule[1]!);
    }
    expect([...animated].sort()).toEqual([
      ".fx-cube-box",
      ".fx-edge-pulse",
      ".fx-fade-in",
      ".fx-scan",
      ".fx-shimmer-text",
      ".fx-version-sweep",
    ]);
    for (const selector of animated) {
      expect(reduced, selector).toContain(selector);
    }
    // Kubens sidor viks inte: de tonas bara, utan förflyttning.
    expect(reduced).toMatch(/\[data-cube="folded"\] \.fx-cube-side\s*\{\s*transform:\s*none;/);
    // De rent rörliga lagren försvinner helt.
    expect(reduced).toMatch(/\.fx-scan,\s*\.fx-version-sweep\s*\{\s*display:\s*none;/);
  });

  it("flyttar skannerlinjen och svepet enbart med transform", () => {
    for (const name of ["fx-scan", "fx-version-sweep"]) {
      const keyframes = block.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?)\\n  \\}`));
      expect(keyframes, name).not.toBeNull();
      const declarations = [...(keyframes?.[1] ?? "").matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      expect(declarations.length, name).toBeGreaterThan(0);
      expect(new Set(declarations), name).toEqual(new Set(["transform"]));
    }
  });
});
