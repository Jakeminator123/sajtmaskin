import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { resolveChoiceStates } from "@/lib/builder/preparation/choice-state";
import { catalogResponse } from "@/components/builder/preview-panel/PreviewPanelDossiers.test-support";
import { DossierCatalogList, type DossierCatalogListProps } from "./DossierCatalogList";

const catalog = catalogResponse();
const entries = catalog.groups.flatMap((group) => group.dossiers);

function renderList(props: Partial<DossierCatalogListProps> = {}) {
  const onPick = vi.fn();
  render(
    <DossierCatalogList
      catalog={catalog}
      loading={false}
      error={null}
      onRetry={vi.fn()}
      classFilter="all"
      onClassFilterChange={vi.fn()}
      counts={{ total: 3, hard: 2, soft: 1 }}
      groups={catalog.groups}
      onPick={onPick}
      pickDisabled={false}
      {...props}
    />,
  );
  return { onPick };
}

function row(label: string): HTMLElement {
  return screen.getByText(label).closest("button")!;
}

describe("DossierCatalogList", () => {
  it("draws Byggblock's rows without states: no state word, no pressed state", () => {
    const { onPick } = renderList({ pickTitle: (entry) => `Välj byggblocket ${entry.label}` });
    expect(screen.queryByText("Vald")).toBeNull();
    expect(row("Klarna Checkout").hasAttribute("aria-pressed")).toBe(false);
    fireEvent.click(screen.getByTitle("Välj byggblocket Klarna Checkout"));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: "klarna-checkout" }));
  });

  it("draws the states before the build from the store's choices (resolveChoiceStates, before-build)", () => {
    const states = resolveChoiceStates({
      phase: "before-build",
      catalog: entries,
      choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: ["klarna-checkout"], excludedDossierIds: ["gallery-lightbox"] },
      suggestedDossierIds: ["gallery-lightbox", "stripe-checkout"],
    });
    renderList({ states });

    expect(within(row("Klarna Checkout")).getByText("Vald")).toBeTruthy();
    expect(row("Klarna Checkout").getAttribute("aria-pressed")).toBe("true");
    // Deselected wins over suggested; an account-bound block waits.
    expect(within(row("Bildgalleri med lightbox")).getByText("Bortvald")).toBeTruthy();
    expect(row("Bildgalleri med lightbox").getAttribute("aria-pressed")).toBe("false");
    expect(within(row("Stripe Checkout")).getByText("Senare")).toBeTruthy();
  });

  // L5b PR M (F4 from the review of #2250): the preparation's own actions per row.
  it("toggles, deselects and marks the main button through the preparation's callbacks", () => {
    const states = resolveChoiceStates({
      phase: "before-build",
      catalog: entries,
      choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: ["klarna-checkout"], primaryDossierId: "klarna-checkout" },
      suggestedDossierIds: [],
    });
    const onToggle = vi.fn();
    const onExclude = vi.fn();
    const onPrimary = vi.fn();
    const { onPick } = renderList({ states, onToggle, onExclude, onPrimary });
    // The row's own button (the label also stands, hidden, in the row's action names).
    const rowButton = (label: string) => screen.getAllByText(label)
      .map((element) => element.closest("button")!)
      .find((button) => button.getAttribute("aria-pressed") !== null && !/^(Välj bort|Huvudknapp)/.test(button.textContent ?? ""))!;

    fireEvent.click(rowButton("Bildgalleri med lightbox"));
    expect(onToggle).toHaveBeenCalledWith("gallery-lightbox");
    expect(onPick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Välj bort Bildgalleri med lightbox" }));
    expect(onExclude).toHaveBeenCalledWith("gallery-lightbox");

    // Only a picked block can be the main button; the pressed state says which one is.
    const primary = screen.getByRole("button", { name: "Huvudknapp till Klarna Checkout" });
    expect(primary.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Huvudknapp till Bildgalleri med lightbox" })).toBeNull();
    fireEvent.click(primary);
    expect(onPrimary).toHaveBeenCalledWith("klarna-checkout");
  });

  it("shows no preparation actions in Byggblock (only onPick)", () => {
    renderList();
    expect(screen.queryByRole("button", { name: /^Välj bort/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Huvudknapp/ })).toBeNull();
  });

  it("disables every row while picking waits", () => {
    const { onPick } = renderList({ pickDisabled: true });
    fireEvent.click(row("Stripe Checkout"));
    expect(row("Stripe Checkout").hasAttribute("disabled")).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });
});
