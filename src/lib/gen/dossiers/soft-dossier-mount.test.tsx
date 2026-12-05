/**
 * Beteendetäckning per Fristående (soft) dossier.
 *
 * Täckningen är härledd ur manifesten i stället för uppräknad i huvudet:
 *
 *  1. `COVERAGE GATE` läser varje soft-manifest, plockar ut alla
 *     `role: "client"` / `role: "shared"` `.tsx`-filer och kräver att var
 *     och en står i **exakt en** av två listor — monterad (här eller i en
 *     namngiven svit) eller undantagen med ett skäl. En ny
 *     klientkomponent utan post fäller testet med sökvägen i felet.
 *  2. Monteringsfallen nedan täcker de komponenter som inte redan hade ett
 *     beteendetest i en syskonfil.
 *
 * Komponenterna importeras direkt från `data/dossiers/soft/**` — de är
 * vanlig TSX. `.ts`-filer under `role: "client"` / `shared` (hooks, seed,
 * specs) är inte komponenter och ligger utanför grinden med flit.
 *
 * Komponenter vars genererade-sajtsberoende saknas i det här repot listas
 * i `UNMOUNTABLE` med skälet. Dörren till att montera dem är en stub under
 * `tests/stubs/` (se README där).
 */
import { Blob as NodeBlob } from "node:buffer";
import fs from "node:fs";
import path from "node:path";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef, StrictMode } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandPalette } from "../../../../data/dossiers/soft/cmdk-command-palette/components/command-palette";
import { ContentComparison } from "../../../../data/dossiers/soft/content-comparison/components/content-comparison";
import { PlayablePiano } from "../../../../data/dossiers/soft/playable-piano/components/playable-piano";
import { ReadingProgress } from "../../../../data/dossiers/soft/reading-progress/components/reading-progress";
import { ChartCard } from "../../../../data/dossiers/soft/dashboard-charts/components/chart-card";
import { DataLineChart } from "../../../../data/dossiers/soft/dashboard-charts/components/line-chart";
import { sampleSalesSeries } from "../../../../data/dossiers/soft/dashboard-charts/components/lib/chart-sample-data";
import { Carousel } from "../../../../data/dossiers/soft/embla-carousel/components/carousel";
import { GalleryLightbox } from "../../../../data/dossiers/soft/gallery-lightbox/components/gallery-lightbox";

import { LocalTextDraft } from "../../../../data/dossiers/soft/local-text-draft/components/local-text-draft";
import { PasswordRequirements } from "../../../../data/dossiers/soft/password-requirements/components/password-requirements";
import { ProductComparison } from "../../../../data/dossiers/soft/product-comparison/components/product-comparison";
import { RecordCsvExport } from "../../../../data/dossiers/soft/record-csv-export/components/record-csv-export";

vi.mock("embla-carousel-react", { spy: true });

const SOFT_DIR = path.resolve(__dirname, "../../../../data/dossiers/soft");

/**
 * Klientkomponenter med ett beteendetest. Värdet säger VAR, så en läsare inte
 * behöver leta — och så en flyttad svit syns som ett trasigt värde.
 */
const MOUNTED: Record<string, string> = {
  "cmdk-command-palette/components/command-palette.tsx": "denna fil",
  "gallery-lightbox/components/gallery-lightbox.tsx": "denna fil",
  "maplibre-map/components/map-display.tsx": "map-display.test.tsx",
  "embla-carousel/components/carousel.tsx": "denna fil",
  "dashboard-charts/components/chart-card.tsx": "denna fil",
  "dashboard-charts/components/line-chart.tsx": "denna fil",
  "content-comparison/components/content-comparison.tsx": "denna fil",
  "playable-piano/components/playable-piano.tsx": "denna fil",
  "reading-progress/components/reading-progress.tsx": "denna fil",
  "local-text-draft/components/local-text-draft.tsx": "denna fil",
  "password-requirements/components/password-requirements.tsx": "denna fil",
  "product-comparison/components/product-comparison.tsx": "denna fil",
  "record-csv-export/components/record-csv-export.tsx": "denna fil",
  "before-after-slider/components/before-after-slider.tsx": "before-after-slider-dossier.test.tsx",
  "qr-code/components/qr-code.tsx": "qr-code-dossier.test.tsx",
  "data-table/components/data-table.tsx": "data-table-dossier.test.tsx",
  "motion-reveal/components/motion-primitives.tsx":
    "motion-reveal-dossier.test.tsx + motion-reveal-reduced-motion.test.tsx",
  "animated-logo-svg/components/animated-logo.tsx": "animated-logo-dossier.test.tsx",
  "animated-logo-lottie/components/animated-logo-lottie.tsx": "animated-logo-dossier.test.tsx",
  "animated-logo-rive/components/animated-logo-rive.tsx": "animated-logo-dossier.test.tsx",
  "cookie-consent/components/cookie-consent.tsx": "cookie-consent-dossier.test.tsx",
  "theme-toggle/components/theme-provider.tsx": "theme-toggle-dossier.test.tsx",
  "theme-toggle/components/theme-toggle.tsx": "theme-toggle-dossier.test.tsx",
  "scroll-story-orchestrator/components/scroll-story.tsx":
    "scroll-story-dossier.test.tsx",
  "scroll-story-orchestrator/components/scroll-story-progress.tsx":
    "scroll-story-dossier.test.tsx",
  "matter-physics-2d/components/physics-stage.tsx":
    "matter-physics-2d-dossier.test.tsx",
  "xyflow-spatial-canvas/components/spatial-canvas.tsx":
    "xyflow-spatial-canvas-dossier.test.tsx",
  "xyflow-spatial-canvas/components/spatial-card-node.tsx":
    "xyflow-spatial-canvas-dossier.test.tsx",
};

/**
 * Klientkomponenter som medvetet INTE monteras, med skälet bevarat intill
 * posten så nästa läsare inte behöver gissa. Att lägga till en post här är ett
 * kontraktsval, inte en genväg: kan ytan monteras utan att fejka bort det som
 * testas, hör den i `MOUNTED`.
 */
const UNMOUNTABLE: Record<string, string> = {
  "local-site-search/components/site-search.tsx":
    "`minisearch` är inte installerat i det här repot och saknar stub; comboboxen kan inte importeras utan paketet.",
  "markdown-content/components/markdown-content.tsx":
    "`react-markdown` är inte installerat i det här repot och saknar stub; en stub som tolkar Markdown skulle bara testa sig själv, så komponenten kan inte monteras ärligt.",
  "three-fiber-canvas/components/three-canvas-shell.tsx":
    "R3F `<Canvas>` kräver en WebGL-kontext som jsdom inte kan ge, även om `three` och `@react-three/fiber` finns i repot.",
};

interface DossierManifest {
  id: string;
  files?: { path: string; role?: string }[];
}

/**
 * Rollerna som ger en renderbar React-komponent. `shared` hör med: rena
 * presentationsytor (t.ex. `chart-card`) saknar `"use client"` med flit men
 * renderar en användarsynlig yta och behöver samma täckning som en
 * `client`-komponent.
 */
const RENDERABLE_ROLES = new Set(["client", "shared"]);

/** Alla renderbara `.tsx`-filer i Fristående dossiers, som `<id>/<path>`. */
function readSoftRenderableComponents(): string[] {
  const found: string[] = [];
  for (const dir of fs.readdirSync(SOFT_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const manifestPath = path.join(SOFT_DIR, dir.name, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(
      fs.readFileSync(manifestPath, "utf8"),
    ) as DossierManifest;
    for (const file of manifest.files ?? []) {
      if (!RENDERABLE_ROLES.has(file.role ?? "")) continue;
      if (!file.path.endsWith(".tsx")) continue;
      found.push(`${manifest.id}/${file.path}`);
    }
  }
  return found.sort();
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("täckningsgrind: varje Fristående dossiers renderbara komponenter", () => {
  it("är antingen monterad eller undantagen med ett skäl", () => {
    const missing = readSoftRenderableComponents().filter(
      (key) => !(key in MOUNTED) && !(key in UNMOUNTABLE),
    );
    expect(
      missing,
      `Renderbar komponent i en Fristående dossier utan beteendetäckning:\n  ${missing.join(
        "\n  ",
      )}\nLägg ett monteringsfall i soft-dossier-mount.test.tsx och en post i MOUNTED, ` +
        "eller — om ytan inte kan monteras utan att fejka bort det som testas — en post i " +
        "UNMOUNTABLE med skälet skrivet ut.",
    ).toEqual([]);
  });

  it("har inga poster kvar för filer som inte längre finns (ingen död täckningslista)", () => {
    const actual = new Set(readSoftRenderableComponents());
    const stale = [...Object.keys(MOUNTED), ...Object.keys(UNMOUNTABLE)].filter(
      (key) => !actual.has(key),
    );
    expect(
      stale,
      `Post(er) i MOUNTED/UNMOUNTABLE pekar på en komponent som inte finns i något ` +
        `soft-manifest längre:\n  ${stale.join("\n  ")}\nTa bort posten — annars döljer ` +
        "listan att täckningen gäller en fil som är borta.",
    ).toEqual([]);
  });

  it("nämner varje undantag med ett icke-tomt skäl", () => {
    for (const [key, reason] of Object.entries(UNMOUNTABLE)) {
      expect(reason.trim().length, `Undantaget ${key} saknar skäl`).toBeGreaterThan(20);
    }
  });
});

describe("CommandPalette — kommandopalett (cmdk-command-palette)", () => {
  const groups = [
    {
      heading: "Navigering",
      items: [
        { label: "Gå hem", keywords: ["home"], onSelect: vi.fn(), shortcut: ["g"] },
        { label: "Logga ut", onSelect: vi.fn() },
      ],
    },
  ];

  function renderPalette() {
    return render(<CommandPalette groups={groups} emptyMessage="Inget matchade." />);
  }

  function openWithShortcut() {
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  }

  it("är stängd som standard utan dialog eller listbox", () => {
    renderPalette();

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("öppnas med ctrl+k och visar de givna posterna", () => {
    renderPalette();
    openWithShortcut();

    expect(screen.getByRole("dialog", { name: "Kommandopalett" })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Gå hem/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Logga ut/ })).toBeTruthy();
  });

  it("låter bara den första monterade paletten svara på det globala kortkommandot", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const first = render(<CommandPalette groups={groups} placeholder="Första paletten" />);
      render(<CommandPalette groups={groups} placeholder="Andra paletten" />);

      openWithShortcut();
      expect(document.querySelectorAll("[cmdk-dialog]")).toHaveLength(1);
      expect(screen.getByPlaceholderText("Första paletten")).toBeTruthy();
      expect(warning).toHaveBeenCalledWith(expect.stringContaining("more than one CommandPalette"));

      first.unmount();
      openWithShortcut();
      expect(document.querySelectorAll("[cmdk-dialog]")).toHaveLength(1);
      expect(screen.getByPlaceholderText("Andra paletten")).toBeTruthy();
    } finally {
      warning.mockRestore();
    }
  });

  it("behåller första palettens kortkommando när StrictMode återansluter dess effekt", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      render(
        <>
          <StrictMode>
            <CommandPalette groups={groups} placeholder="Första paletten" />
          </StrictMode>
          <CommandPalette groups={groups} placeholder="Andra paletten" />
        </>,
      );
      openWithShortcut();
      expect(screen.getByPlaceholderText("Första paletten")).toBeTruthy();
      expect(document.querySelectorAll("[cmdk-dialog]")).toHaveLength(1);
    } finally {
      warning.mockRestore();
    }
  });

  it("stänger en lokalt öppnad palett med genvägen utan att öppna en andra dialog", () => {
    const openSecond = createRef<(() => void) | null>();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      render(
        <>
          <CommandPalette groups={groups} placeholder="Första paletten" />
          <CommandPalette groups={groups} placeholder="Andra paletten" openSignalRef={openSecond} />
        </>,
      );
      act(() => openSecond.current?.());
      expect(screen.getByPlaceholderText("Andra paletten")).toBeTruthy();
      openWithShortcut();
      expect(document.querySelectorAll("[cmdk-dialog]")).toHaveLength(0);
    } finally {
      warning.mockRestore();
    }
  });

  it("filtrerar listan när man skriver", () => {
    renderPalette();
    openWithShortcut();

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "hem" } });

    expect(screen.getByRole("option", { name: /Gå hem/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Logga ut/ })).toBeNull();
  });

  it("stänger med Escape", () => {
    renderPalette();
    openWithShortcut();
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("använder svenska standardtexter för dialog, platshållare och tom lista", () => {
    render(<CommandPalette groups={groups} />);
    openWithShortcut();

    expect(screen.getByRole("dialog", { name: "Kommandopalett" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Sök kommando…")).toBeTruthy();

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "xyzzy" } });
    expect(screen.getByText("Inga träffar.")).toBeTruthy();
  });
});

describe("GalleryLightbox — bildgalleri (gallery-lightbox)", () => {
  const items = [
    { src: "/kok.jpg", alt: "Kök", caption: "Köket efter renovering" },
    { src: "/badrum.jpg", alt: "Badrum" },
    { src: "/tradgard.jpg", alt: "Trädgård" },
  ];

  function renderGallery() {
    return render(<GalleryLightbox items={items} title="Våra rum" />);
  }

  it("renderar en knapp och en bild per post med alt-text", () => {
    renderGallery();

    expect(screen.getByRole("heading", { name: "Våra rum" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Öppna bild: Kök" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Öppna bild: Badrum" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Öppna bild: Trädgård" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Kök" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Badrum" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Trädgård" })).toBeTruthy();
  });

  it("öppnar en dialog med den stora bilden vid klick", () => {
    renderGallery();
    fireEvent.click(screen.getByRole("button", { name: "Öppna bild: Kök" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-label")).toBe("Köket efter renovering");
    const large = within(dialog).getByRole("img", { name: "Kök" });
    expect(large.getAttribute("src")).toBe("/kok.jpg");
  });

  it("stänger med Escape och med stängknappen", () => {
    renderGallery();
    fireEvent.click(screen.getByRole("button", { name: "Öppna bild: Kök" }));
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Öppna bild: Badrum" }));
    fireEvent.click(screen.getByRole("button", { name: "Stäng" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("byter bild med ArrowRight och ArrowLeft", () => {
    renderGallery();
    fireEvent.click(screen.getByRole("button", { name: "Öppna bild: Kök" }));

    fireEvent.keyDown(document, { key: "ArrowRight" });
    let dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("img").getAttribute("src")).toBe("/badrum.jpg");
    expect(within(dialog).getByRole("img").getAttribute("alt")).toBe("Badrum");

    fireEvent.keyDown(document, { key: "ArrowLeft" });
    dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("img").getAttribute("src")).toBe("/kok.jpg");
    expect(within(dialog).getByRole("img").getAttribute("alt")).toBe("Kök");
  });

  it("gatar hover-skalan bakom motion-safe och använder svenska styrknappar", () => {
    renderGallery();

    const thumb = screen.getByRole("img", { name: "Kök" });
    expect(thumb.className).toContain("motion-safe:group-hover:scale-105");
    expect(thumb.className).not.toMatch(/(?<!motion-safe:)group-hover:scale-105/);

    fireEvent.click(screen.getByRole("button", { name: "Öppna bild: Kök" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Stäng" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Föregående bild" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Nästa bild" })).toBeTruthy();
  });
});

describe("Carousel — bildkarusell (embla-carousel)", () => {
  it("tar bort autoplay vid reducerad rörelse och återställer den när läget stängs av", () => {
    const preference = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", () => preference);
    render(
      <Carousel ariaLabel="Testbilder" autoplay={600}>
        <div>Första</div>
        <div>Andra</div>
      </Carousel>,
    );

    expect(useEmblaCarousel).toHaveBeenLastCalledWith(expect.objectContaining({ duration: 0 }), []);

    act(() => {
      preference.matches = false;
      preference.dispatchEvent(new Event("change"));
    });
    expect(useEmblaCarousel).toHaveBeenLastCalledWith(
      expect.objectContaining({ duration: 25 }),
      [expect.objectContaining({ name: "autoplay" })],
    );

    act(() => {
      preference.matches = true;
      preference.dispatchEvent(new Event("change"));
    });
    expect(useEmblaCarousel).toHaveBeenLastCalledWith(expect.objectContaining({ duration: 0 }), []);
  });

  function renderCarousel() {
    return render(
      <Carousel ariaLabel="Kundomdömen">
        <div>Ett</div>
        <div>Två</div>
        <div>Tre</div>
      </Carousel>,
    );
  }

  it("monterar regionen med svenska pilknappar utan att kräva autoplay", () => {
    renderCarousel();

    expect(screen.getByRole("region", { name: "Kundomdömen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Föregående bild i Kundomdömen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nästa bild i Kundomdömen" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "1 av 3" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "2 av 3" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "3 av 3" })).toBeTruthy();
  });
});

describe("ChartCard — diagramkort (dashboard-charts)", () => {
  it("renderar titel, beskrivning och barn utan att dra in diagram-libbet", () => {
    render(
      <ChartCard title="Försäljning" description="Per månad">
        <p>Diagramyta</p>
      </ChartCard>,
    );

    expect(screen.getByRole("heading", { level: 3, name: "Försäljning" })).toBeTruthy();
    expect(screen.getByText("Per månad")).toBeTruthy();
    expect(screen.getByText("Diagramyta")).toBeTruthy();
  });

  it("monterar Recharts-linjediagrammet som en namngiven bild med stabil höjd", () => {
    render(<DataLineChart data={sampleSalesSeries} xKey="date" yKey="value" label="Försäljning per dag" height={200} />);

    const chart = screen.getByRole("img", { name: "Försäljning per dag" });
    expect(chart.style.height).toBe("200px");
  });
});

describe("ContentComparison — jämförelse mellan två alternativ", () => {
  it("markerar valt alternativ och avmarkerar det vid nästa klick", () => {
    render(
      <ContentComparison
        label="Jämför abonnemang"
        options={["Start", "Team"]}
        rows={[{ label: "Arbetsytor", values: ["En", "Tre"] }]}
      />,
    );

    const start = screen.getByRole("button", { name: "Start" });
    const team = screen.getByRole("button", { name: "Team" });
    const table = screen.getByRole("table", { name: "Jämför abonnemang" });
    const first = within(table).getByRole("cell", { name: "En" });
    const second = within(table).getByRole("cell", { name: "Tre" });

    fireEvent.click(start);
    expect(start.getAttribute("aria-pressed")).toBe("true");
    expect(first.getAttribute("data-highlighted")).toBe("true");

    fireEvent.click(team);
    expect(start.getAttribute("aria-pressed")).toBe("false");
    expect(team.getAttribute("aria-pressed")).toBe("true");
    expect(first.getAttribute("data-highlighted")).toBe("false");
    expect(second.getAttribute("data-highlighted")).toBe("true");

    fireEvent.click(team);
    expect(team.getAttribute("aria-pressed")).toBe("false");
    expect(second.getAttribute("data-highlighted")).toBe("false");
  });
});

describe("ReadingProgress — artikelns läsförlopp", () => {
  it("uppdaterar den märkta progressindikatorn när besökaren rullar förbi artikeln", () => {
    let top = 40;
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    render(
      <>
        <ReadingProgress articleId="guide" />
        <article id="guide" ref={(article) => {
          if (article) {
            article.getBoundingClientRect = () =>
              new DOMRect(0, top, 300, window.innerHeight + 400);
          }
        }}>En guide</article>
      </>,
    );

    act(() => frame?.(0));
    const progress = screen.getByRole<HTMLProgressElement>("progressbar", { name: "Läsförlopp" });
    expect(progress.value).toBe(0);

    top = -200;
    fireEvent.scroll(window);
    act(() => frame?.(1));
    expect(progress.value).toBe(50);

    top = -480;
    fireEvent.scroll(window);
    act(() => frame?.(2));
    expect(progress.value).toBe(100);
  });
});

describe("PlayablePiano — pianots tangenttryck", () => {
  it("spelar olika toner via tangentbord och knapp och stänger ljudkontexten", () => {
    const gain = {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const close = vi.fn(async () => {});
    const frequencies: number[] = [];
    vi.stubGlobal("AudioContext", class {
      state = "running";
      currentTime = 0;
      destination = {};
      close = close;
      createGain = () => gain;
      createOscillator() {
        const frequency = { value: 0 };
        return {
          frequency,
          connect: () => gain,
          disconnect: vi.fn(),
          start: () => frequencies.push(frequency.value),
          stop: vi.fn(),
        };
      }
    });

    const { unmount } = render(<PlayablePiano />);
    const piano = screen.getByRole("region", { name: "Spelbart piano" });
    const secondKey = within(piano).getByRole("button", { name: "Spela D4" });

    fireEvent.keyDown(piano, { key: "a" });
    expect(screen.getByRole("status").textContent).toBe("Senast spelad ton: C4");

    fireEvent.click(secondKey);
    expect(screen.getByRole("status").textContent).toBe("Senast spelad ton: D4");
    expect(secondKey.getAttribute("data-last-played")).toBe("true");
    expect(frequencies).toEqual([261.63, 293.66]);

    unmount();
    expect(close).toHaveBeenCalledOnce();
  });

  it("visar att ljud saknas om webbläsaren saknar Web Audio", () => {
    vi.stubGlobal("AudioContext", undefined);
    render(<PlayablePiano />);

    fireEvent.click(screen.getByRole("button", { name: "Spela C4" }));
    expect(screen.getByRole("status").textContent).toBe("Ljudet är inte tillgängligt i den här webbläsaren.");
  });
});

describe("RecordCsvExport", () => {
  it("laddar ned de valda raderna med CSV-formatering och formelskydd", async () => {
    const objectUrl = "blob:customer-records";
    const createObjectURL = vi.fn<typeof URL.createObjectURL>().mockReturnValue(objectUrl);
    const revokeObjectURL = vi.fn();
    const downloads: Array<{ name: string; href: string }> = [];
    vi.stubGlobal("Blob", NodeBlob);
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, href: this.href });
    });
    vi.useFakeTimers();
    try {
      const props = { headers: ["Kund", "Värde"], filename: "markerade-rader" };
      const { rerender } = render(<RecordCsvExport {...props} rows={[]} />);
      const button = screen.getByRole<HTMLButtonElement>("button", { name: "Ladda ned CSV" });
      expect(button.disabled).toBe(true);
      rerender(<RecordCsvExport {...props} rows={[["Äng, AB", "=1+1"]]} />);
      expect(button.disabled).toBe(false);
      fireEvent.click(button);

      expect(downloads).toEqual([{ name: "markerade-rader.csv", href: objectUrl }]);
      const blob = createObjectURL.mock.calls[0][0];
      if (!(blob instanceof NodeBlob)) throw new TypeError("CSV-exporten skapade ingen blob");
      expect(blob.type).toBe("text/csv;charset=utf-8");
      expect(Buffer.from(await blob.arrayBuffer()).toString("utf8"))
        .toBe("\uFEFFKund,Värde\r\n\"Äng, AB\",'=1+1\r\n");
      vi.advanceTimersByTime(1_000);
      expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl);
    } finally {
      vi.useRealTimers();
      click.mockRestore();
    }
  });
});

describe("PasswordRequirements", () => {
  it("uppdaterar varje krav när lösenordet ändras", () => {
    const props = { id: "password-help", minimumLength: 8, requireNumber: true, requireSymbol: true };
    const { rerender } = render(<PasswordRequirements {...props} password="abc" />);
    const list = screen.getByRole("list");
    expect(list.id).toBe(props.id);
    expect(within(list).getAllByText(/Återstår/)).toHaveLength(3);

    const exampleWithAllRequirements = "x".repeat(props.minimumLength) + "0!";
    rerender(<PasswordRequirements {...props} password={exampleWithAllRequirements} />);
    expect(within(list).getAllByText(/Uppfyllt/)).toHaveLength(3);
    expect(within(list).queryByText(/Återstår/)).toBeNull();
  });
});

describe("ProductComparison", () => {
  it("jämför två olika valda produkter och länkar till rätt produktsidor", () => {
    const products = [
      { id: "liten", name: "Liten väska", href: "/produkter/liten", facts: { volume: "10 l" } },
      { id: "stor", name: "Stor väska", href: "/produkter/stor", facts: { volume: "20 l" } },
    ];
    render(<ProductComparison products={products} attributes={[{ id: "volume", label: "Volym" }]} />);
    const first = screen.getByRole("combobox", { name: "Första produkten" });
    const second = screen.getByRole("combobox", { name: "Andra produkten" });
    fireEvent.change(first, { target: { value: "liten" } });
    expect(within(second).queryByRole("option", { name: "Liten väska" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.change(second, { target: { value: "stor" } });

    const table = within(screen.getByRole("table"));
    expect(table.getAllByRole("cell").map(cell => cell.textContent)).toEqual(["10 l", "20 l"]);
    expect(table.getByRole("link", { name: "Liten väska" }).getAttribute("href")).toBe("/produkter/liten");
    expect(table.getByRole("link", { name: "Stor väska" }).getAttribute("href")).toBe("/produkter/stor");
  });
});

describe("LocalTextDraft", () => {
  it("återläser ett sparat utkast och tar bort det på besökarens begäran", () => {
    const props = { draftKey: "soft-dossier-mount", label: "Anteckning" };
    const first = render(<LocalTextDraft {...props} />);
    fireEvent.change(screen.getByRole("textbox", { name: props.label }), { target: { value: "Återkom på fredag" } });
    fireEvent.click(screen.getByRole("button", { name: "Spara utkast" }));
    expect(screen.getByRole("status").textContent).toContain("sparat");
    first.unmount();

    render(<LocalTextDraft {...props} />);
    const restored = screen.getByRole<HTMLTextAreaElement>("textbox", { name: props.label });
    expect(restored.value).toBe("Återkom på fredag");
    fireEvent.click(screen.getByRole("button", { name: "Ta bort utkast" }));
    expect(restored.value).toBe("");
    expect(localStorage.getItem("local-text-draft:v1:" + props.draftKey)).toBeNull();
  });
});
