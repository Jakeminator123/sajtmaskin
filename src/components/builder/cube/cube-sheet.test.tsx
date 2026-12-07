/**
 * H29: förslagsytan är en egen sida i byggkuben när kuben finns, och en dialog
 * annars. Sidan stängs med Escape och Stäng, kan visas större som dialog, och
 * flyttar fokus in och tillbaka.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ComponentProposalSurface } from "@/components/registry/ComponentProposalSurface";
import type { ComponentProposal } from "@/lib/openclaw/component-proposal";
import { CubeSheetOutlet, CubeSheetProvider, useCubeSheetState } from "./cube-sheet";

const proposal: ComponentProposal = {
  proposalId: "proposal_1", versionId: "v1", filesRevision: null, need: "Tydligare priser.",
  section: "Priser", route: "/",
  items: [
    { id: "@sajtmaskin/pricing-section", title: "Prisdel", installMode: "verified", preview: { kind: "none" } },
    { id: "@shadcnblocks/pricing4", title: "Tre priskort", installMode: "reference", preview: { kind: "none" } },
  ],
};

function SheetState() {
  const { active } = useCubeSheetState();
  return <output data-testid="sheet-active">{String(active)}</output>;
}

function Harness({ withOutlet = true, onOpenChange = () => {} }: {
  withOutlet?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <CubeSheetProvider>
      <button type="button" onClick={() => setOpen(true)}>Visa förslagen</button>
      {withOutlet ? <div data-testid="cube-face-area"><CubeSheetOutlet /></div> : null}
      <SheetState />
      <ComponentProposalSurface
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
        proposal={proposal}
        routes={["/"]}
        route="/"
        onRouteChange={() => {}}
        onAccept={() => {}}
        onDecline={() => {}}
      />
    </CubeSheetProvider>
  );
}

function openProposal() {
  const opener = screen.getByRole("button", { name: "Visa förslagen" });
  act(() => opener.focus());
  fireEvent.click(opener);
  return opener;
}

describe("CubeSheet: förslagsytan i byggkuben", () => {
  it("visas som en egen sida i kubens värd, inte som en dialog över allt", () => {
    render(<Harness />);
    openProposal();
    const area = screen.getByTestId("cube-face-area");
    const sheet = within(area).getByRole("dialog", { name: "Välj block för priser" });
    expect(sheet.hasAttribute("data-cube-sheet")).toBe(true);
    expect(within(sheet).getAllByRole("button", { name: /Lägg in det här/ })).toHaveLength(2);
    // Kuben vet att en sida visas (och gör sidorna under inert).
    expect(screen.getByTestId("sheet-active").textContent).toBe("true");
    // Ingen Radix-dialog i dokumentet.
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
  });

  it("flyttar fokus in i sidan och tillbaka till knappen när den stängs med Escape", async () => {
    const onOpenChange = vi.fn();
    render(<Harness onOpenChange={onOpenChange} />);
    const opener = openProposal();
    const sheet = screen.getByRole("dialog", { name: "Välj block för priser" });
    expect(document.activeElement).toBe(sheet);

    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("sheet-active").textContent).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("stängs med Stäng", () => {
    const onOpenChange = vi.fn();
    render(<Harness onOpenChange={onOpenChange} />);
    openProposal();
    fireEvent.click(screen.getByRole("button", { name: "Stäng" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("kan visas större som dialog och tillbaka i kuben, med det kunden skrev kvar", () => {
    render(<Harness />);
    openProposal();
    fireEvent.change(screen.getByLabelText("Anpassa blocket"), { target: { value: "Tre staplar i blått" } });

    fireEvent.click(screen.getByRole("button", { name: "Visa större" }));
    const dialog = screen.getByRole("dialog", { name: "Välj block för priser" });
    expect(dialog.hasAttribute("data-cube-sheet")).toBe(false);
    expect(within(screen.getByTestId("cube-face-area")).queryByRole("dialog")).toBeNull();
    expect((within(dialog).getByLabelText("Anpassa blocket") as HTMLTextAreaElement).value).toBe("Tre staplar i blått");

    fireEvent.click(within(dialog).getByRole("button", { name: "Visa i kuben" }));
    const sheet = within(screen.getByTestId("cube-face-area")).getByRole("dialog", { name: "Välj block för priser" });
    expect((within(sheet).getByLabelText("Anpassa blocket") as HTMLTextAreaElement).value).toBe("Tre staplar i blått");
  });

  it("börjar om i kuben när den större dialogen stängs", () => {
    render(<Harness />);
    openProposal();
    fireEvent.click(screen.getByRole("button", { name: "Visa större" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    openProposal();
    expect(within(screen.getByTestId("cube-face-area")).getByRole("dialog")).toBeTruthy();
  });

  it("är en dialog som förut när ingen kub har lagt ut en värd", () => {
    render(<Harness withOutlet={false} />);
    openProposal();
    const dialog = screen.getByRole("dialog", { name: "Välj block för priser" });
    expect(dialog.hasAttribute("data-cube-sheet")).toBe(false);
    expect(within(dialog).queryByRole("button", { name: "Visa i kuben" })).toBeNull();
    expect(screen.getByTestId("sheet-active").textContent).toBe("false");
  });
});
