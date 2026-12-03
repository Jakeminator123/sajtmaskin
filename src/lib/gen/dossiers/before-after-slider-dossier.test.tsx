import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { BeforeAfterSlider } from "../../../../data/dossiers/soft/before-after-slider/components/before-after-slider";

afterEach(cleanup);

const before = { src: "/kok-fore.jpg", alt: "Köket före renoveringen" };
const after = { src: "/kok-efter.jpg", alt: "Köket efter renoveringen" };

// Biblioteket react-compare-slider är aliasat till en inert stub (tests/stubs):
// testet bevisar vårt omslag, inte bibliotekets dragbeteende.
describe("BeforeAfterSlider — före/efter (before-after-slider)", () => {
  it("renderar båda bilderna med alt-text och svenska etiketter", () => {
    render(<BeforeAfterSlider before={before} after={after} />);

    expect(screen.getByRole("img", { name: before.alt }).getAttribute("src")).toBe(before.src);
    expect(screen.getByRole("img", { name: after.alt }).getAttribute("src")).toBe(after.src);
    expect(screen.getByText("Före")).toBeTruthy();
    expect(screen.getByText("Efter")).toBeTruthy();
  });

  it("skickar startposition och reserverar yta med aspect-ratio", () => {
    const { container } = render(
      <BeforeAfterSlider before={before} after={after} initialPosition={30} aspectRatio="16 / 9" />,
    );

    expect(screen.getByTestId("compare-slider").getAttribute("data-position")).toBe("30");
    expect((container.querySelector("figure > div") as HTMLElement).style.aspectRatio).toBe("16 / 9");
  });

  it("har en fokuserbar reglage-roll och valfri bildtext", () => {
    render(<BeforeAfterSlider before={before} after={after} caption="Kök i Vasastan" beforeLabel="Innan" afterLabel="Nu" />);

    const figure = screen.getByRole("figure");
    expect(within(figure).getByRole("slider")).toBeTruthy();
    expect(within(figure).getByText("Kök i Vasastan")).toBeTruthy();
    expect(within(figure).getByText("Innan")).toBeTruthy();
    expect(within(figure).getByText("Nu")).toBeTruthy();
  });
});
