import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ModelTierAvailabilityProvider } from "./ModelTierAvailability";
import { ModelTierSlider } from "./ModelTierSlider";

describe("ModelTierSlider", () => {
  it("names the thumb and exposes the current label as valuetext", () => {
    const onChange = vi.fn();
    render(<ModelTierSlider value="pro" onChange={onChange} />);

    const slider = screen.getByRole("slider", { name: "Modellväg" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Låg");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("renders persisted codex as Mellan without mutating", () => {
    const onChange = vi.fn();
    render(<ModelTierSlider value="codex" onChange={onChange} />);

    expect(screen.getByRole("slider", { name: "Modellväg" }).getAttribute("aria-valuetext")).toBe(
      "Mellan",
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows a persisted Anthropic profile while keeping the five selectable levels", () => {
    const onChange = vi.fn();
    render(<ModelTierSlider value="anthropic" onChange={onChange} />);
    const slider = screen.getByRole("slider", { name: "Modellväg" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Anthropic");
    expect(slider.getAttribute("aria-valuemax")).toBe("4");
    expect(screen.getByTestId("model-tier-value").textContent).toBe("Anthropic");
    expect(screen.getByTestId("model-tier-slider").title).toBe("Claude Opus 5.5 i alla faser.");
    expect(onChange).not.toHaveBeenCalled();
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("premium");
  });

  // Värdet stod förut ovanpå reglaget och täcktes av tummen (16 px mot ett
  // 6 px högt spår). Nu står etikett, reglage och värde på en rad, och
  // reglaget har tummens höjd.
  it("shows the level beside the slider, with room for the thumb", () => {
    render(<ModelTierSlider value="ultra" onChange={vi.fn()} />);

    const root = screen.getByTestId("model-tier-slider");
    expect(root.className).toContain("items-center");
    expect(root.className).not.toContain("flex-col");
    expect(screen.getByTestId("model-tier-value").textContent).toBe("Extra hög");
    const sliderRoot = root.querySelector('[data-slot="slider"]');
    expect(sliderRoot?.className).toContain("h-4");
    // Värdet läses upp som valuetext på tummen, inte en gång till som text.
    expect(screen.getByTestId("model-tier-value").getAttribute("aria-hidden")).toBe("true");
  });

  // Webbläsarprovet 2026-12-08: på 192-251 px (composer-raden på mobil,
  // kubens verktygskort på 240 px) stack Opus/Astra-växeln ut ur rutan. Den
  // bryts nu till en egen rad, högerställd, inne i rutan.
  it("wraps the Opus/Astra choice inside the row when the row is narrow", () => {
    render(<ModelTierSlider value="ultra" onChange={vi.fn()} />);

    const root = screen.getByTestId("model-tier-slider");
    expect(root.className).toContain("flex-wrap");
    expect(root.className).toContain("min-h-8");
    expect(root.className).not.toMatch(/(^|\s)h-8(\s|$)/);
    expect(screen.getByTestId("model-tier-variant").className).toContain("ml-auto");
  });

  it("offers Super on Claude Fable 5.2 as the top step", () => {
    const onChange = vi.fn();
    render(<ModelTierSlider value="ultra" onChange={onChange} />);

    const slider = screen.getByRole("slider", { name: "Modellväg" });
    expect(slider.getAttribute("aria-valuenow")).toBe("3");
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("super");
  });

  it("lands on Extra hög with Astra from Hög and shows the Opus/Astra choice", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ModelTierSlider value="premium" onChange={onChange} />);
    expect(screen.queryByRole("radiogroup")).toBeNull();

    const slider = screen.getByRole("slider", { name: "Modellväg" });
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("ultra");

    rerender(<ModelTierSlider value="ultra" onChange={onChange} />);
    const group = screen.getByRole("radiogroup", { name: "Modell för Extra hög" });
    const radios = Array.from(group.querySelectorAll('[role="radio"]'));
    // Opus ligger till vänster (lite lägre), Astra till höger (lite högre).
    expect(radios.map((radio) => radio.textContent)).toEqual(["Opus", "Astra"]);
    expect(screen.getByTestId("model-tier-variant-ultra").getAttribute("aria-checked")).toBe("true");
    expect(slider.getAttribute("aria-valuetext")).toBe("Extra hög, Astra");
    expect(screen.getByTestId("model-tier-value").textContent).toBe("Extra hög");
  });

  it("switches Extra hög to Opus 5.5 by click and by arrow key on the same step", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ModelTierSlider value="ultra" onChange={onChange} />);

    fireEvent.click(screen.getByTestId("model-tier-variant-ultra-opus"));
    expect(onChange).toHaveBeenLastCalledWith("ultra-opus");

    rerender(<ModelTierSlider value="ultra-opus" onChange={onChange} />);
    const slider = screen.getByRole("slider", { name: "Modellväg" });
    expect(slider.getAttribute("aria-valuenow")).toBe("3");
    expect(slider.getAttribute("aria-valuetext")).toBe("Extra hög, Opus");
    expect(screen.getByTestId("model-tier-slider").title).toContain("Claude Opus 5.5");
    fireEvent.keyDown(screen.getByTestId("model-tier-variant-ultra-opus"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("ultra");
  });

  it("hides Super and disables Opus with an explanation without a Claude key", () => {
    const onChange = vi.fn();
    render(
      <ModelTierAvailabilityProvider unavailableTiers={["anthropic", "ultra-opus", "super"]}>
        <ModelTierSlider value="ultra" onChange={onChange} />
      </ModelTierAvailabilityProvider>,
    );

    const slider = screen.getByRole("slider", { name: "Modellväg" });
    expect(slider.getAttribute("aria-valuemax")).toBe("3");
    const opus = screen.getByTestId("model-tier-variant-ultra-opus");
    expect(opus.getAttribute("aria-disabled")).toBe("true");
    expect(opus.title).toContain("inte aktiverade i den här miljön");
    fireEvent.click(opus);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("model-tier-slider").title).toContain("inte aktiverade");
  });

  it("shows a saved Super chat on Extra hög · Astra when Claude is missing, like the server", () => {
    render(
      <ModelTierAvailabilityProvider unavailableTiers={["anthropic", "ultra-opus", "super"]}>
        <ModelTierSlider value="super" onChange={vi.fn()} />
      </ModelTierAvailabilityProvider>,
    );
    const slider = screen.getByRole("slider", { name: "Modellväg" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Extra hög, Astra");
    expect(screen.getByTestId("model-tier-variant-ultra").getAttribute("aria-checked")).toBe("true");
  });

  it("shows Super with its Fable description at the top of the slider", () => {
    const onChange = vi.fn();
    render(<ModelTierSlider value="super" onChange={onChange} />);

    const slider = screen.getByRole("slider", { name: "Modellväg" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Super");
    expect(slider.getAttribute("aria-valuenow")).toBe("4");
    expect(screen.getByTestId("model-tier-value").textContent).toBe("Super");
    expect(screen.getByTestId("model-tier-slider").title).toContain("Claude Fable 5.2");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves one selectable step on ArrowRight", () => {
    const onChange = vi.fn();
    render(<ModelTierSlider value="pro" onChange={onChange} />);

    const slider = screen.getByRole("slider", { name: "Modellväg" });
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });

    expect(onChange).toHaveBeenCalledWith("max");
  });
});
