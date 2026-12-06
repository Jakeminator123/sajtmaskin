# When to use

Choose this when a catalog visitor should be able to compare attributes of two of the listed products.

# How to integrate

Build the options from the same authoritative catalog as the product grid. Pass a unique ID, current product name and internal detail URL for every item. Create rows for comparable fields, using the same units. Keep prices and inventory sourced from the catalog. Unknown values stay blank in the data and display as a dash. Mount on a catalog or category route where at least two comparable products are present. Keep the component separate from the cart and payment flow.

```tsx
<ProductComparison
  products={[
    { id: "alva", name: "Alva", href: "/products/alva", facts: { material: "Ull" } },
    { id: "bo", name: "Bo", href: "/products/bo", facts: { material: "Linne" } },
  ]}
  attributes={[{ id: "material", label: "Material" }]}
/>
```

# UX rules

Use the existing storefront type and color tokens. Wrap long product names and values at mobile widths.

# Avoid

Skip made-up specs, prices, recommendations and cart mutations. Pass internal catalog links.

# Verification

Select two different products, review the compared values, change the second choice and open its product link.
