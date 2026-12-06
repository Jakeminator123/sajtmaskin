import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import { afterEach, describe, expect, it } from "vitest";

import { DataTable } from "../../../../data/dossiers/soft/data-table/components/data-table";

type Service = { name: string; price: number };

const columns: ColumnDef<Service, unknown>[] = [
  { accessorKey: "name", header: "Tjänst" },
  { accessorKey: "price", header: "Pris" },
];

const data: Service[] = [
  { name: "Klippning", price: 450 },
  { name: "Färgning", price: 900 },
  { name: "Balayage", price: 1500 },
  { name: "Slingor", price: 700 },
  { name: "Permanent", price: 800 },
];

afterEach(cleanup);

function names(): string[] {
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0]?.textContent ?? "");
}

describe("DataTable — tabell med sortering, filter och sidor (data-table)", () => {
  it("renderar rubriker och rader med tillgängligt namn", () => {
    render(<DataTable caption="Priser" columns={columns} data={data} />);

    expect(screen.getByRole("columnheader", { name: /Tjänst/ })).toBeTruthy();
    expect(screen.getByText("Priser")).toBeTruthy();
    expect(names()).toEqual(["Klippning", "Färgning", "Balayage", "Slingor", "Permanent"]);
  });

  it("sorterar vid klick och uppdaterar aria-sort", () => {
    render(<DataTable caption="Priser" columns={columns} data={data} />);
    const header = screen.getByRole("columnheader", { name: /Pris/ });
    expect(header.getAttribute("aria-sort")).toBe("none");

    // TanStack sorterar numeriska kolumner fallande först.
    fireEvent.click(within(header).getByRole("button"));
    expect(header.getAttribute("aria-sort")).toBe("descending");
    expect(names()[0]).toBe("Balayage");

    fireEvent.click(within(header).getByRole("button"));
    expect(header.getAttribute("aria-sort")).toBe("ascending");
    expect(names()[0]).toBe("Klippning");
  });

  it("filtrerar på vald kolumn och visar tom-text utan träff", () => {
    render(
      <DataTable
        caption="Priser"
        columns={columns}
        data={data}
        filterColumnId="name"
        filterLabel="Sök tjänst"
      />,
    );
    const input = screen.getByLabelText("Sök tjänst");

    fireEvent.change(input, { target: { value: "ing" } });
    expect(names()).toEqual(["Klippning", "Färgning", "Slingor"]);

    fireEvent.change(input, { target: { value: "xyz" } });
    expect(screen.getByText("Inga rader att visa.")).toBeTruthy();
  });

  it("delar upp i sidor och inaktiverar knapparna i ändarna", () => {
    render(<DataTable caption="Priser" columns={columns} data={data} pageSize={2} />);

    expect(screen.getByText("Sida 1 av 3")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Föregående" }) as HTMLButtonElement).disabled).toBe(true);
    expect(names()).toEqual(["Klippning", "Färgning"]);

    fireEvent.click(screen.getByRole("button", { name: "Nästa" }));
    fireEvent.click(screen.getByRole("button", { name: "Nästa" }));
    expect(screen.getByText("Sida 3 av 3")).toBeTruthy();
    expect(names()).toEqual(["Permanent"]);
    expect((screen.getByRole("button", { name: "Nästa" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("visar inga sidknappar när allt ryms på en sida", () => {
    render(<DataTable caption="Priser" columns={columns} data={data} pageSize={10} />);
    expect(screen.queryByRole("navigation", { name: "Sidor i tabellen" })).toBeNull();
  });
});
