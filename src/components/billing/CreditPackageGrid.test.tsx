// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CreditPackageGrid } from "./CreditPackageGrid";

describe("CreditPackageGrid", () => {
  it("shows price, credits, price per credit and the saving on every package", () => {
    render(
      <CreditPackageGrid
        onSelect={() => {}}
        ctaLabel={(pkg) => `Köp ${pkg.name}`}
      />,
    );

    expect(screen.getByText("180 kr")).toBeTruthy();
    expect(screen.getByText("360 kr")).toBeTruthy();
    expect(screen.getByText("720 kr")).toBeTruthy();
    expect(screen.getAllByText("180 credits")).toHaveLength(1);
    expect(screen.getAllByText("400 credits")).toHaveLength(1);
    expect(screen.getAllByText("850 credits")).toHaveLength(1);
    expect(screen.getByText("1,00 kr per credit")).toBeTruthy();
    expect(screen.getByText("0,90 kr per credit · Spara 10 %")).toBeTruthy();
    expect(screen.getByText("0,85 kr per credit · Spara 15 %")).toBeTruthy();
    expect(screen.queryByText(/\b(49|99|179) (kr|credits)\b/)).toBeNull();
  });
});
