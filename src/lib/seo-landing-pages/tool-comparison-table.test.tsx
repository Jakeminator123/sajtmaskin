// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  TOOL_COMPARISON_COLUMNS,
  TOOL_COMPARISON_FOOTNOTE_AFTER_PRICE,
  TOOL_COMPARISON_FOOTNOTE_BEFORE_PRICE,
  TOOL_COMPARISON_LEAD,
  TOOL_COMPARISON_ROWS,
} from "./tool-comparison";
import { ToolComparisonTable } from "./tool-comparison-table";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

describe("ToolComparisonTable", () => {
  it("renders a comparison table and points prices at /priser", () => {
    render(<ToolComparisonTable heading="Sajtmaskin mot WordPress, Wix och Squarespace" />);

    expect(
      screen.getByRole("heading", { name: "Sajtmaskin mot WordPress, Wix och Squarespace" }),
    ).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    for (const column of TOOL_COMPARISON_COLUMNS) {
      expect(screen.getByRole("columnheader", { name: column })).toBeTruthy();
    }
    expect(screen.getByRole("rowheader", { name: TOOL_COMPARISON_ROWS[0]?.criterion })).toBeTruthy();
    expect(screen.getByRole("link", { name: "prissidan" }).getAttribute("href")).toBe("/priser");
    expect(document.body.textContent).not.toMatch(/\d+\s*kr\b/i);
  });
});

describe("tool comparison facts", () => {
  it("compares Sajtmaskin with WordPress, Wix and Squarespace", () => {
    expect([...TOOL_COMPARISON_COLUMNS]).toEqual([
      "Sajtmaskin",
      "WordPress",
      "Wix",
      "Squarespace",
    ]);
    expect(TOOL_COMPARISON_ROWS.length).toBeGreaterThanOrEqual(5);
    expect(TOOL_COMPARISON_LEAD).toMatch(/inte en ranking/i);
    expect(TOOL_COMPARISON_FOOTNOTE_BEFORE_PRICE).toMatch(/går inte ut/i);
    expect(TOOL_COMPARISON_FOOTNOTE_AFTER_PRICE).toMatch(/publiceras inte här/i);

    for (const row of TOOL_COMPARISON_ROWS) {
      for (const column of TOOL_COMPARISON_COLUMNS) {
        expect(row.cells[column].length).toBeGreaterThan(20);
      }
    }
  });

  it("states verifiable Sajtmaskin facts already in the product", () => {
    const sm = TOOL_COMPARISON_ROWS.map((row) => row.cells.Sajtmaskin).join(" ");
    expect(sm).toMatch(/Next\.js/i);
    expect(sm).toMatch(/React/i);
    expect(sm).toMatch(/engångsköp/i);
    expect(sm).toMatch(/utan kort/i);
    expect(sm).toMatch(/HTTPS|SSL|Vercel/i);
    expect(sm).toMatch(/Svenskt/i);
  });
});
