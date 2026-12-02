"use client";

import { useState } from "react";
import { stringify } from "csv-stringify/browser/esm/sync";

type CsvCell = string | number | boolean | null;

export function RecordCsvExport({
  headers,
  rows,
  filename,
}: {
  headers: readonly string[];
  rows: readonly (readonly CsvCell[])[];
  filename: string;
}) {
  const [failed, setFailed] = useState(false);

  function download() {
    setFailed(false);
    let url: string | undefined;
    let link: HTMLAnchorElement | undefined;
    try {
      const records = rows.map((row) => headers.map((_, index) => row[index] ?? ""));
      const csv = stringify([[...headers], ...records], {
        bom: true,
        escape_formulas: true,
        record_delimiter: "windows",
      });
      url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      link = document.createElement("a");
      link.href = url;
      link.download = filename.toLowerCase().endsWith(".csv") ? filename : filename + ".csv";
      document.body.append(link);
      link.click();
    } catch {
      setFailed(true);
    } finally {
      link?.remove();
      const objectUrl = url;
      if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
    }
  }

  return (
    <div>
      <button type="button" disabled={headers.length === 0 || rows.length === 0} onClick={download} className="rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50">
        Ladda ned CSV
      </button>
      {failed && <p role="status">CSV-filen kunde inte laddas ned. Försök igen.</p>}
    </div>
  );
}
