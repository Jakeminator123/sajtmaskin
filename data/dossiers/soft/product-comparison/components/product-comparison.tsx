"use client";

import { useId, useState } from "react";

type Product = {
  id: string;
  name: string;
  href: string;
  facts: Record<string, string>;
};

type Attribute = { id: string; label: string };

export function ProductComparison({
  products,
  attributes,
}: {
  products: readonly Product[];
  attributes: readonly Attribute[];
}) {
  const headingId = useId();
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  if (products.length < 2) return null;

  const left = products.find((product) => product.id === first);
  const right = products.find((product) => product.id === second);

  function choices(excludedId: string | undefined) {
    return products.filter((product) => product.id !== excludedId).map((product) =>
      <option key={product.id} value={product.id}>{product.name}</option>,
    );
  }

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-4">
      <h2 id={headingId} className="text-xl font-semibold">Jämför produkter</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1">
          Första produkten
          <select value={left?.id ?? ""} onChange={(event) => setFirst(event.currentTarget.value)} className="max-w-full rounded-md border bg-background p-2 text-foreground">
            <option value="">Välj produkt</option>
            {choices(right?.id)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1">
          Andra produkten
          <select value={right?.id ?? ""} onChange={(event) => setSecond(event.currentTarget.value)} className="max-w-full rounded-md border bg-background p-2 text-foreground">
            <option value="">Välj produkt</option>
            {choices(left?.id)}
          </select>
        </label>
      </div>
      {left && right && (
        <table className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]">
          <caption className="sr-only">Jämförelse mellan {left.name} och {right.name}</caption>
          <thead>
            <tr>
              <th scope="col" className="p-2">Egenskap</th>
              {[left, right].map((product) => (
                <th scope="col" key={product.id} className="p-2">
                  <a href={product.href} className="underline">{product.name}</a>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{attributes.map((attribute) => (
            <tr key={attribute.id} className="border-t">
              <th scope="row" className="p-2">{attribute.label}</th>
              <td className="p-2">{left.facts[attribute.id] || "—"}</td>
              <td className="p-2">{right.facts[attribute.id] || "—"}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}
