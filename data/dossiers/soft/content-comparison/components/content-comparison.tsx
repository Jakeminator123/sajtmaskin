"use client";

import { useId, useState } from "react";

interface ComparisonRow {
  label: string;
  values: [string, string];
}

export function ContentComparison({
  label,
  options,
  rows,
}: {
  label: string;
  options: [string, string];
  rows: ComparisonRow[];
}) {
  const titleId = useId();
  const [selected, setSelected] = useState<0 | 1 | null>(null);

  return (
    <section aria-labelledby={titleId} className="space-y-4">
      <h2 id={titleId} className="text-xl font-semibold">{label}</h2>
      <div role="group" aria-label="Markera ett alternativ" className="flex flex-wrap gap-2">
        {options.map((option, index) => {
          const side = index === 0 ? 0 : 1;
          return (
            <button
              key={side}
              type="button"
              aria-pressed={selected === side}
              onClick={() => setSelected(selected === side ? null : side)}
              className="max-w-full break-words rounded-md border border-current px-4 py-2 text-start aria-pressed:bg-current/10 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {option}
            </button>
          );
        })}
      </div>
      <table aria-labelledby={titleId} className="w-full table-fixed border-collapse text-start text-sm">
        <thead>
          <tr>
            <th scope="col" className="w-1/3 px-2 py-3 text-start">Jämförelsepunkt</th>
            {options.map((option, index) => (
              <th
                key={index}
                scope="col"
                data-highlighted={selected === index}
                className="break-words px-2 py-3 text-start data-[highlighted=true]:bg-current/10"
              >
                {option}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-t border-current/20">
              <th scope="row" className="break-words px-2 py-3 text-start align-top font-medium">{row.label}</th>
              {row.values.map((value, index) => (
                <td
                  key={index}
                  data-highlighted={selected === index}
                  className="break-words px-2 py-3 align-top data-[highlighted=true]:bg-current/10"
                >
                  {value}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
