# When to use

Choose this for an explicit download of the workspace or dashboard table as CSV.

# How to integrate

Mount `RecordCsvExport` next to the table or queue and pass the same columns and authorized rows that the UI shows. Use real project data and meaningful headers. If the order asks for filtered rows, derive the arguments from the active filter. Keep export disabled when no rows are available. The file is generated in the browser from the supplied data. Leave out sensitive fields and use valid permissions at the data source.

```tsx
<RecordCsvExport headers={["Order", "Status"]} rows={[["A-01", "Öppen"]]} filename="order.csv" />
```

# UX rules

Place the download button beside the table heading or visible filter controls.

# Avoid

Keep individual table and workspace permissions at the data source. Omit hidden fields, tokens and sensitive data.

# Verification

Filter to a single row, download, and compare the headers and values. Include a comma, a line break and a formula-leading cell in the test.
