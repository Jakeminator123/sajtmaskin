import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { QrCode } from "../../../../data/dossiers/soft/qr-code/components/qr-code";

afterEach(cleanup);

// Biblioteket qrcode.react är aliasat till en inert stub (tests/stubs):
// testet bevisar vårt omslag, inte bibliotekets kodning.
describe("QrCode — QR-kod till länk eller text (qr-code)", () => {
  it("kodar exakt det angivna värdet på vit platta med svart kod", () => {
    render(<QrCode value="https://exempel.se/meny" label="Skanna för att öppna menyn" />);

    const code = screen.getByRole("img", { name: "Skanna för att öppna menyn" });
    expect(code.getAttribute("data-value")).toBe("https://exempel.se/meny");
    expect(code.getAttribute("data-bg")).toBe("#ffffff");
    expect(code.getAttribute("data-fg")).toBe("#000000");
    expect(code.getAttribute("width")).toBe("192");
  });

  it("visar länken som text för den som inte kan skanna", () => {
    render(<QrCode value="https://exempel.se/boka" label="Boka tid" />);

    const link = screen.getByRole("link", { name: "exempel.se/boka" });
    expect(link.getAttribute("href")).toBe("https://exempel.se/boka");
  });

  it("gör ingen länk av vanlig text eller när länken stängs av", () => {
    const { rerender } = render(<QrCode value="WIFI:S:Gäst;T:WPA;P:hemligt;;" label="Anslut till gästnätet" />);
    expect(screen.queryByRole("link")).toBeNull();

    rerender(<QrCode value="https://exempel.se" label="Hemsida" showLink={false} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("krymper aldrig koden under läsbar storlek", () => {
    render(<QrCode value="https://exempel.se" label="Hemsida" size={80} />);
    expect(screen.getByRole("img", { name: "Hemsida" }).getAttribute("width")).toBe("160");
  });
});
