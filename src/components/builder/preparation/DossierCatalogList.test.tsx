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

  it("disables every row while picking waits", () => {
    const { onPick } = renderList({ pickDisabled: true });
    fireEvent.click(row("Stripe Checkout"));
    expect(row("Stripe Checkout").hasAttribute("disabled")).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });
});
