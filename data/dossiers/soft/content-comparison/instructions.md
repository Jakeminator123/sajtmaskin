# ContentComparison

# When to use
Choose this block when a visitor needs to compare two real options on the same facts, including on mobile.

# How to integrate
Import `ContentComparison` from `@/components/content-comparison`. Pass `label`, `options` (exactly two option names) and `rows`. Each row has a unique `label` and `values` containing two corresponding strings. Use only supplied facts. A row might compare what is included in two service levels, the outcome of two project versions, or two product configurations.

# UX rules
Keep labels and values wrapping at narrow widths. Both options stay readable without selecting one.

# Avoid
Do not invent prices, service levels or results.

# Verification
Render both columns and their supplied facts at once at every breakpoint. The selection buttons highlight an entire column, including on mobile and with keyboard focus. Let the generated page provide the surrounding typography and section layout.
