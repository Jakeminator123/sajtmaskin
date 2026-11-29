import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_PROMPTS, FIRST_BUILD_STEPS } from "../_lib/mock-data";
import { useStudio } from "../_lib/use-studio";
import { ChatDock } from "./chat-dock";

function ChatExample({ variant }: { variant: "side" | "sheet" }) {
  const studio = useStudio();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          studio.startProject(EXAMPLE_PROMPTS[1].prompt, {
            siteType: "auto",
            preferredTheme: "auto",
          })
        }
      >
        Starta frisörexemplet
      </button>
      <ChatDock
        studio={studio}
        variant={variant}
        onFocusSection={() => {}}
        onStartCall={() => {}}
      />
      <div data-testid="version-tema">
        {(studio.state.pending?.version ?? studio.activeVersion)?.theme}
      </div>
    </>
  );
}

function runStep(id: string) {
  const step = FIRST_BUILD_STEPS.find((step) => step.id === id);
  if (!step) throw new Error("Unknown demo step " + id);
  act(() => vi.advanceTimersByTime(step.ms));
}

function startExample(variant: "side" | "sheet") {
  vi.useFakeTimers();
  const view = render(<ChatExample variant={variant} />);
  fireEvent.click(screen.getByRole("button", { name: "Starta frisörexemplet" }));
  runStep("understand");
  return view;
}

afterEach(() => vi.useRealTimers());

describe("första byggets initkort", () => {
  it("pausar med frisörens riktiga sektionsplan och fryst byggtid och framsteg", () => {
    const view = startExample("side");
    expect(screen.getByText("Paus i init")).toBeTruthy();
    expect(screen.getByText(/Matchade ”frisörsalong” i prompten/)).toBeTruthy();
    expect(screen.getByText("En sida med 6 sektioner i exempelsajten.")).toBeTruthy();
    const sections = screen.getByRole("list", { name: "Planerade sektioner" });
    expect(within(sections).getAllByRole("listitem")).toHaveLength(6);
    expect(within(sections).getByText("Behandlingar")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Granska struktur i init-canvasen" }).getAttribute("href"),
    ).toBe("/demo/builder/canvas?steg=scaffold");

    const elapsed = screen.getByLabelText("Aktiv byggtid");
    const progress = screen.getByRole("progressbar", { name: "Byggframsteg" });
    const frozenTime = elapsed.textContent;
    const frozenProgress = progress.getAttribute("aria-valuenow");
    act(() => vi.advanceTimersByTime(20_000));

    expect(elapsed.textContent).toBe(frozenTime);
    expect(progress.getAttribute("aria-valuenow")).toBe(frozenProgress);
    expect(view.container.querySelector(".animate-spin")).toBeNull();
  });

  it("öppnar mobilkortet vid båda pauserna och använder det valda temat i det färdiga bygget", () => {
    startExample("sheet");
    const planToggle = screen.getByRole("button", { name: "Paus i init · Struktur" });
    expect(planToggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(planToggle);
    expect(screen.queryByRole("button", { name: "Fortsätt till design" })).toBeNull();
    fireEvent.click(planToggle);
    fireEvent.click(screen.getByRole("button", { name: "Fortsätt till design" }));
    expect(
      screen.getByRole("button", { name: "Paus i init · Design" }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      screen.getByRole("link", { name: "Granska design i init-canvasen" }).getAttribute("href"),
    ).toBe("/demo/builder/canvas?steg=variant");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Stilren & neutral" }).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Grön & naturlig" }));
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Grön & naturlig" }).checked).toBe(
      true,
    );
    expect(screen.getByTestId("version-tema").textContent).toBe("forest");

    fireEvent.click(screen.getByRole("button", { name: "Bygg exempelsajten" }));
    runStep("build");
    runStep("verify");
    expect(screen.getByTestId("version-tema").textContent).toBe("forest");
    expect(screen.queryByText("Paus i init")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Första versionen/ }));
    expect(screen.getByRole("button", { name: /v1 byggd/ })).toBeTruthy();
  });
});
