import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLOCK_PREVIEW_FRAME_WIDTH, BlockPreview } from "./BlockPreview";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("BlockPreview", () => {
  it("visar kategori-wireframe när förhandsvisning saknas", () => {
    render(<BlockPreview preview={{ kind: "none" }} hints={{ title: "Prislista" }} />);
    const wireframe = screen.getByRole("img", { name: "Schematisk förhandsvisning av Prislista" });
    expect(wireframe.getAttribute("data-wireframe-kind")).toBe("pricing");
  });

  it("visar bilden och faller tillbaka till wireframe när den inte laddar", () => {
    render(
      <BlockPreview
        preview={{ kind: "image", url: "https://ui.example/faq.png" }}
        hints={{ name: "faq-accordion", title: "FAQ" }}
        size="card"
      />,
    );
    const image = screen.getByAltText("Förhandsbild av FAQ");
    fireEvent.error(image);
    expect(screen.queryByAltText("Förhandsbild av FAQ")).toBeNull();
    expect(screen.getByRole("img", { name: "Schematisk förhandsvisning av FAQ" }).getAttribute("data-wireframe-kind")).toBe("faq");
  });

  it("monterar en icke-interaktiv, skalad iframe och visar wireframe tills den laddat", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);

    render(
      <BlockPreview
        preview={{ kind: "frame", url: "/registry-preview/saas-hero" }}
        hints={{ name: "saas-hero" }}
        label="SaaS Hero"
      />,
    );

    const frame = screen.getByTitle("Live-förhandsvisning av SaaS Hero") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe("/registry-preview/saas-hero");
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frame.getAttribute("loading")).toBe("lazy");
    expect(frame.tabIndex).toBe(-1);
    expect(frame.className).toContain("pointer-events-none");
    expect(frame.style.width).toBe(`${BLOCK_PREVIEW_FRAME_WIDTH}px`);
    expect(frame.style.transform).toBe("scale(0.25)");
    expect(frame.style.height).toBe("720px");
    expect(screen.getByRole("img", { name: "Schematisk förhandsvisning av SaaS Hero" })).toBeTruthy();

    fireEvent.load(frame);
    expect(screen.queryByRole("img", { name: "Schematisk förhandsvisning av SaaS Hero" })).toBeNull();
    expect(frame.style.opacity).toBe("1");
  });

  it("väntar med iframen tills kortet syns", () => {
    const observe = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = observe;
        disconnect = vi.fn();
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);

    render(<BlockPreview preview={{ kind: "frame", url: "/registry-preview/faq-accordion" }} hints={{ name: "faq-accordion" }} />);

    expect(observe).toHaveBeenCalledTimes(1);
    expect(screen.queryByTitle(/Live-förhandsvisning/u)).toBeNull();
    expect(screen.getByRole("img").getAttribute("data-wireframe-kind")).toBe("faq");
  });
});
