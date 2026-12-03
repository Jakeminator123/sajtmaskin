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

  it("tar med den lokala idén i första byggordern och tömmer historiken vid omstart", () => {
    render(<RosaWorkspace />);
    const restart = screen.getByRole("button", { name: "Börja utan sajt" });
    const draft = screen.getByRole("textbox", { name: "Meddelande" });
    const send = screen.getByRole("button", { name: "Skicka" });
    const routing = screen.getByRole("region", { name: "Routing och order" });
    fireEvent.click(restart);
    const idea = "Jag funderar på en sida åt min cykelverkstad i Umeå.";
    fireEvent.change(draft, { target: { value: idea } });
    fireEvent.click(send);
    fireEvent.change(draft, { target: { value: "Bygg den" } });
    fireEvent.click(send);
    expect(within(routing).getByLabelText("Orderdata").textContent).toContain(idea);
    expect(within(routing).getByText("Simulerad skiss v1")).toBeDefined();
    fireEvent.click(restart);
    fireEvent.change(draft, { target: { value: "Bygg den" } });
    fireEvent.click(send);
    expect(within(routing).getByRole("status").textContent).toBe("Förtydligande");
    expect((draft as HTMLTextAreaElement).value).toBe("Bygg den");
    expect(within(routing).queryByLabelText("Orderdata")).toBeNull();
  });

  it("bevarar ett tvetydigt utkast tills kunden väljer att svara på byggfrågan", () => {
    render(<RosaWorkspace />);
    const draft = screen.getByRole("textbox", { name: "Meddelande" });
    const send = screen.getByRole("button", { name: "Skicka" });
    const routing = screen.getByRole("region", { name: "Routing och order" });
    fireEvent.change(draft, { target: { value: "Föreslå två ändringar för sajten." } });
    fireEvent.click(send);
    fireEvent.click(screen.getByRole("checkbox", { name: "Simulera väntande byggfråga" }));
    fireEvent.change(draft, { target: { value: "Ja, gör det." } });
    fireEvent.click(send);
    expect(within(routing).getByRole("status").textContent).toBe("Förtydligande");
    expect((draft as HTMLTextAreaElement).value).toBe("Ja, gör det.");
    fireEvent.click(screen.getByRole("button", { name: "Svara på byggfrågan" }));
    expect(within(routing).getByRole("status").textContent).toBe("Svar till byggmotorn");
    expect(within(routing).getByText("Ja, gör det.")).toBeDefined();
    expect(within(routing).queryByLabelText("Orderdata")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Sajtskiss" })).getByText("Skiss 1")).toBeDefined();
    expect((draft as HTMLTextAreaElement).value).toBe("");
  });
});
