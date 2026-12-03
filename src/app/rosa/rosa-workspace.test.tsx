import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import RosaLayout from "./layout";
import { RosaWorkspace } from "./rosa-workspace";

describe("Rosa kartan och provchatten", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("samlar flödet, Atlas och chatten på en sida och behåller skissen vid kartval", () => {
    render(<RosaWorkspace />);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Sajtagenten och byggmotorn" })).toBeDefined();
    const map = screen.getByRole("navigation", { name: "Genereringens nodträd" });
    const draft = screen.getByRole("textbox", { name: "Meddelande" });
    const send = screen.getByRole("button", { name: "Skicka" });
    const sketch = screen.getByRole("region", { name: "Sajtskiss" });

    fireEvent.change(draft, { target: { value: "Byt knapptexten till ”Vår meny”." } });
    fireEvent.click(send);
    expect(within(sketch).getByText("Skiss 2")).toBeDefined();
    expect(within(map).getByRole("button", { current: "step" }).getAttribute("data-stage-node")).toBe("agent");

    fireEvent.click(within(map).getByRole("button", { name: /Förmatchning/ }));
    expect(screen.getByRole("link", { name: "Öppna hela Atlas" }).getAttribute("href")).toBe("/atlas?steg=hint");
    const returnToNode = within(screen.getByRole("region", { name: "Routing och order" })).getByRole("link", { name: "OpenClaw" });
    expect(returnToNode.getAttribute("href")).toBe("#karta");
    fireEvent.click(returnToNode);
    expect(within(map).getByRole("button", { current: "step" }).getAttribute("data-stage-node")).toBe("agent");
    expect(within(sketch).getByText("Vår meny")).toBeDefined();

    fireEvent.change(screen.getByRole("combobox", { name: "Sänd till" }), { target: { value: "build" } });
    fireEvent.change(draft, { target: { value: "Gör sajten mörk och lägg till bokning." } });
    fireEvent.click(send);
    expect(within(map).getByRole("button", { current: "step" }).getAttribute("data-stage-node")).toBe("prompt");
    expect(within(sketch).getByText("Skiss 3")).toBeDefined();
  });

  it("använder Atlas miljögräns också på /rosa", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(RosaLayout({ children: "prov" })).toBe("prov");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(() => RosaLayout({ children: "prov" })).toThrow(/404/);
  });
});
