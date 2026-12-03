# When to use

Use this dossier when the customer asks for a table the visitor can sort, filter or page through: price list, member list, product list, schedule, results.

Do not use it for:

- A short static table of fewer than ~8 rows with no interaction (use the plain shadcn `Table` primitive).
- Comparing two or three options feature-by-feature (use the comparison dossiers).
- Charts or dashboards (use `dashboard-charts`).
- Editable spreadsheet-like grids or data that must be loaded from a database the customer has not set up.

# How to integrate

`@tanstack/react-table` and the shadcn `components/ui/table.tsx` primitive are already in the project. Copy `components/data-table.tsx` and define the columns in the page or a small `columns.tsx` next to it.

```tsx
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/data-table";

type Service = { name: string; category: string; price: number };

const columns: ColumnDef<Service, unknown>[] = [
  { accessorKey: "name", header: "Tjänst" },
  { accessorKey: "category", header: "Kategori" },
  {
    accessorKey: "price",
    header: "Pris",
    cell: ({ row }) => `${row.original.price.toLocaleString("sv-SE")} kr`,
  },
];

export function ServiceTable({ services }: { services: Service[] }) {
  return (
    <DataTable
      caption="Våra tjänster och priser"
      columns={columns}
      data={services}
      filterColumnId="name"
      filterLabel="Sök tjänst"
      pageSize={10}
    />
  );
}
```

- `data` comes from the customer's own content or a typed constant. Use real values from the brief; if the customer gave none, keep a short clearly marked placeholder set (`TODO: ersätt med riktiga uppgifter`) rather than inventing prices, names or people.
- Pass `filterColumnId` only for a column that holds searchable text. Omit it for tables where filtering adds nothing.
- Pagination controls appear only when there is more than one page.

# UX rules

- Header sort buttons are real buttons with `aria-sort` on the header cell; keyboard users can sort with Enter/Space.
- The table scrolls horizontally on narrow screens; keep columns to what matters (3-6).
- Right-align or format numbers with `toLocaleString("sv-SE")`; Swedish labels for all controls.
- Always give `caption` (screen-reader name).

# Avoid

- Do not add `@tanstack/react-query`, a second table library or server-side pagination unless the customer has a real backend.
- Do not invent rows, prices, members or statistics.
- Do not render thousands of rows without pagination; keep `pageSize` at 10-25.
- Do not replace the shadcn Table primitive with raw `<table>` styling.

# Verification

- Click a column header: rows reorder, `aria-sort` flips between ascending and descending.
- Type in the filter: only matching rows remain and the page counter updates; clearing restores all rows.
- With more rows than `pageSize`, Föregående/Nästa work and are disabled at the ends.
- An empty result shows the empty text, not a blank table.
