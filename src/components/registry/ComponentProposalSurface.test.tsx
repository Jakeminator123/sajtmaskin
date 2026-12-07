import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProposal, ComponentProposalAdjustments } from "@/lib/openclaw/component-proposal";
import { ComponentProposalSurface, componentPlacementOptions } from "./ComponentProposalSurface";

const proposal: ComponentProposal = {
  proposalId: "proposal_1", versionId: "v1", filesRevision: null, need: "Tydligare priser",
  section: "Priser", route: "/",
  placement: { mode: "replace", anchor: "Våra paket" },
  items: [
    { id: "@sajtmaskin/pricing-section", title: "Prisdel", installMode: "verified", preview: { kind: "none" } },
    { id: "@shadcnblocks/pricing4", title: "Tre priskort", installMode: "reference", preview: { kind: "none" } },
  ],
};

type Accepted = (id: string, route: string, adjustments: ComponentProposalAdjustments) => void;

function Harness({ onAccept, value = proposal }: { onAccept: Accepted; value?: ComponentProposal }) {
  const [route, setRoute] = useState("/");
  return (
    <ComponentProposalSurface
      open
      onOpenChange={() => {}}
      proposal={value}
      routes={["/", "/priser"]}
      route={route}
      onRouteChange={setRoute}
      onAccept={(item, adjustments) => onAccept(item.id, route, adjustments)}
      onDecline={() => {}}
    />
  );
}

function placementSelect(): HTMLSelectElement {
  return within(screen.getByRole("dialog")).getByRole("combobox", { name: "Plats" }) as HTMLSelectElement;
}

describe("componentPlacementOptions", () => {
  it("always lets the customer replace the section a proposal is about", () => {
    const keys = componentPlacementOptions(undefined, undefined, true).map((option) => option.key);
    expect(keys).toEqual(["auto", "top", "bottom", "replace"]);
    expect(componentPlacementOptions(undefined, undefined).map((option) => option.key)).toEqual(["auto", "top", "bottom"]);
  });

  it("lists a known section once, to place after or to replace", () => {
    const keys = componentPlacementOptions({ mode: "replace", anchor: "Våra paket" }, { mode: "after", anchor: "Våra paket" }, true)
      .map((option) => option.key);
    expect(keys).toEqual(["auto", "top", "after:Våra paket", "replace:Våra paket", "bottom", "replace"]);
  });
});

describe("ComponentProposalSurface: sida och plats", () => {
  it("skickar förslagets orörda placering och sida med valet", () => {
    const onAccept = vi.fn<Accepted>();
    render(<Harness onAccept={onAccept} />);
    expect(placementSelect().value).toBe("replace:Våra paket");
    fireEvent.click(screen.getAllByRole("button", { name: "Lägg in det här" })[1]);
    expect(onAccept).toHaveBeenCalledWith("@shadcnblocks/pricing4", "/", {
      placement: { mode: "replace", anchor: "Våra paket" }, customization: undefined,
    });
  });

  it("behåller läget men släpper den förra sidans sektionsnamn när kunden byter sida", () => {
    const onAccept = vi.fn<Accepted>();
    render(<Harness onAccept={onAccept} />);
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Sida" }), { target: { value: "/priser" } });
    expect(placementSelect().value).toBe("replace");
    expect([...placementSelect().options].map((option) => option.value)).toEqual(["auto", "top", "bottom", "replace"]);
    expect(dialog.textContent).toContain("Sida /priser: blocket hamnar i stället för den befintliga sektionen.");
    fireEvent.click(screen.getAllByRole("button", { name: "Lägg in det här" })[1]);
    expect(onAccept).toHaveBeenCalledWith("@shadcnblocks/pricing4", "/priser", {
      placement: { mode: "replace" }, customization: undefined,
    });
  });

  it("erbjuder förslagets sektion igen när kunden går tillbaka till förslagets sida", () => {
    render(<Harness onAccept={vi.fn<Accepted>()} />);
    const page = within(screen.getByRole("dialog")).getByRole("combobox", { name: "Sida" });
    fireEvent.change(page, { target: { value: "/priser" } });
    fireEvent.change(page, { target: { value: "/" } });
    expect([...placementSelect().options].map((option) => option.value)).toContain("replace:Våra paket");
  });

  it.each([
    ["efter en sektion", { mode: "after", anchor: "Hero" }],
    ["en namngiven sektion", { mode: "replace", anchor: "Våra paket" }],
    ["automatisk plats", undefined],
  ] as const)("märker ett eget block som förlaga när förslagets orörda plats är %s", (_label, placement) => {
    const { placement: _proposed, ...rest } = proposal;
    render(<Harness onAccept={vi.fn<Accepted>()} value={{ ...rest, ...(placement && { placement }) }} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("Verifierad installation")).toBeNull();
    expect(within(dialog).getAllByText("Förlaga som byggs om")).toHaveLength(2);
    expect(dialog.textContent).toContain("En exakt installation finns bara för platsen ”I stället för den befintliga sektionen”.");
  });

  it("H07: säger att exakt installation använder sajtens innehåll tills kunden skriver om texten", () => {
    render(<Harness onAccept={vi.fn<Accepted>()} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Det följer med blocket du väljer.");
    fireEvent.change(placementSelect(), { target: { value: "replace" } });
    expect(dialog.textContent).toContain(
      "Exakt installation använder sajtens befintliga innehåll; skriv om texten för att få blocket ombyggt efter dina ord.");
    expect(dialog.textContent).not.toContain("Det följer med blocket du väljer.");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Anpassa blocket" }), { target: { value: "Tre nivåer" } });
    expect(dialog.textContent).toContain("Det följer med blocket du väljer.");
    expect(dialog.textContent).not.toContain("Exakt installation använder");
  });

  it("visar exakt installation först när platsen är en ersättning utan sektionsnamn", () => {
    const onAccept = vi.fn<Accepted>();
    render(<Harness onAccept={onAccept} />);
    const dialog = screen.getByRole("dialog");
    fireEvent.change(placementSelect(), { target: { value: "replace" } });
    expect(within(dialog).getAllByText("Verifierad installation")).toHaveLength(1);
    expect(dialog.textContent).not.toContain("En exakt installation finns bara");
    fireEvent.click(screen.getAllByRole("button", { name: "Lägg in det här" })[0]);
    expect(onAccept).toHaveBeenCalledWith("@sajtmaskin/pricing-section", "/", {
      placement: { mode: "replace" }, customization: undefined,
    });
  });
});
