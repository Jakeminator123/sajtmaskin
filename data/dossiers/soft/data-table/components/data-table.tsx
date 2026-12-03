"use client";

import { useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnFiltersState,
  type SortingState,
} from "@tanstack/react-table";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

interface DataTableProps<TData> {
  columns: ColumnDef<TData, unknown>[];
  data: TData[];
  /** Column id the text filter searches in. Omit to hide the filter. */
  filterColumnId?: string;
  filterLabel?: string;
  pageSize?: number;
  /** Accessible table name, also used as the caption. */
  caption: string;
  emptyText?: string;
  className?: string;
}

const buttonClass =
  "inline-flex h-9 items-center rounded-md border border-border bg-background px-3 text-sm text-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function sortLabel(state: false | "asc" | "desc"): string {
  if (state === "asc") return "stigande";
  if (state === "desc") return "fallande";
  return "osorterad";
}

export function DataTable<TData>({
  columns,
  data,
  filterColumnId,
  filterLabel = "Filtrera",
  pageSize = 10,
  caption,
  emptyText = "Inga rader att visa.",
  className,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);

  const table = useReactTable({
    data,
    columns,
    state: { sorting, columnFilters },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize } },
  });

  const filterColumn = filterColumnId ? table.getColumn(filterColumnId) : undefined;
  const rows = table.getRowModel().rows;
  const pageCount = Math.max(table.getPageCount(), 1);
  const pageIndex = table.getState().pagination.pageIndex;

  return (
    <div className={className}>
      {filterColumn ? (
        <label className="mb-3 flex max-w-sm flex-col gap-1 text-sm text-foreground">
          <span>{filterLabel}</span>
          <input
            type="search"
            value={(filterColumn.getFilterValue() as string | undefined) ?? ""}
            onChange={(event) => filterColumn.setFilterValue(event.target.value)}
            className="h-9 rounded-md border border-input bg-background px-3 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      ) : null}

      <div className="overflow-x-auto rounded-md border border-border">
        <Table>
          <caption className="sr-only">{caption}</caption>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  const canSort = header.column.getCanSort();
                  return (
                    <TableHead
                      key={header.id}
                      aria-sort={
                        sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"
                      }
                    >
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex items-center gap-1 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          title={`Sortera (${sortLabel(sorted)})`}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          <span aria-hidden="true">
                            {sorted === "asc" ? "↑" : sorted === "desc" ? "↓" : "↕"}
                          </span>
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.length ? (
              rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={columns.length} className="h-24 text-center text-muted-foreground">
                  {emptyText}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {table.getPageCount() > 1 ? (
        <nav aria-label="Sidor i tabellen" className="mt-3 flex items-center justify-between gap-3">
          <button
            type="button"
            className={buttonClass}
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            Föregående
          </button>
          <span className="text-sm text-muted-foreground" aria-live="polite">
            Sida {pageIndex + 1} av {pageCount}
          </span>
          <button
            type="button"
            className={buttonClass}
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            Nästa
          </button>
        </nav>
      ) : null}
    </div>
  );
}
