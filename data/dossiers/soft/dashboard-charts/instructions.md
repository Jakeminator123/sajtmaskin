# When to use

- Use for analytics or dashboard sections that need data charts built with Recharts.
- Best for KPI cards, reporting panels, SaaS analytics pages, and internal dashboards.
- Use when the host app already owns routing, layout, data fetching, and authentication.

# How to integrate

- Recharts is the platform's one chart library and is already in the project baseline. Do not add another chart library (VisActor, Chart.js, Nivo, ECharts) unless the customer names it.
- Render `DataLineChart` only from client-rendered UI or inside client component trees.
- For other chart types, compose Recharts primitives (`BarChart`, `AreaChart`, `PieChart`) the same way, or use the shadcn `chart` primitive (`ChartContainer`, `ChartTooltip`) when it is in the project.
- Wrap charts in `ChartCard` to provide a title, description, actions, and consistent spacing.
- Import `sampleSalesSeries` only as a starter example; map real project data into your own series.
- Format KPI numbers with `Intl.NumberFormat` and pass the formatter as `formatValue`.

# UX rules

- Give every chart a clear title, short description, and an accessible `label`.
- Set a stable height on the chart wrapper so it does not collapse.
- Show loading and empty states when chart data is async or unavailable.
- Keep each chart focused on one primary metric or comparison.
- Use theme color tokens (`var(--primary)`, `var(--chart-1)` …), not hardcoded hex values.
- Include surrounding text for the main takeaway; do not rely only on chart color.

# Avoid

- Do not treat this as a complete dashboard shell, navigation system, or data layer.
- Do not ship `sampleSalesSeries` as production analytics data; label demo data visibly as demo.
- Do not render Recharts charts from server-only components.
- Do not import template-specific routes, providers, mock data, or global layout code.
- Do not add environment variables or server routes for this soft dossier.

# Verification

- The app builds with no unresolved imports.
- At least one chart renders through `DataLineChart` or Recharts primitives with real or labelled demo data.
- Chart containers have stable dimensions on first render.
- Empty, loading, and real-data states are handled by the host page.
