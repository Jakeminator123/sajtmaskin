# When to use

Use this dossier when the site has long-form text that is easier to keep as Markdown than as JSX: articles and blog posts, guides, terms and privacy policies, changelogs, FAQ-style documents.

Do not use it for:

- Short marketing copy and section headings (write plain JSX).
- A full CMS or blog with admin editing, tags and authors (that needs a database/CMS capability the customer must ask for).
- Rendering HTML pasted by visitors or other untrusted users. This component never renders raw HTML, and that must stay true.

# How to integrate

Add `components/markdown-content.tsx` from this dossier. The packages `react-markdown` and `remark-gfm` are added through the dossier dependencies.

Keep the Markdown as a typed string in a content file and render it:

```tsx
// content/integritetspolicy.ts
export const integritetspolicy = `
## Vilka uppgifter vi samlar in

Vi samlar bara in det du själv skriver i kontaktformuläret.

| Uppgift | Syfte |
| --- | --- |
| E-post | Svara på ditt meddelande |
`;

// app/integritetspolicy/page.tsx
import { MarkdownContent } from "@/components/markdown-content";
import { integritetspolicy } from "@/content/integritetspolicy";

export default function Page() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <h1 className="text-4xl font-semibold">Integritetspolicy</h1>
      <MarkdownContent content={integritetspolicy} className="mt-6" />
    </main>
  );
}
```

- The page renders its own single `<h1>`; the component demotes Markdown `#` to `h2`.
- GitHub-flavoured Markdown works: tables, task lists, strikethrough, autolinks.
- Use `max-w-3xl` (about 65 characters per line) for readability.

# UX rules

- Real content only. For policies and legal text use what the customer supplied; if nothing was supplied, write a clearly marked draft and tell the customer it must be reviewed (`TODO: granska juridiskt`). Never invent company details, org numbers or addresses.
- External links open in a new tab with `rel="noopener noreferrer"`; internal links stay in the same tab.
- Every image in the Markdown needs alt text: `![Beskrivning](/bild.jpg)`.
- Headings follow a logical order (h2, then h3).

# Avoid

- Do not add `rehype-raw`, `dangerouslySetInnerHTML`, `skipHtml={false}` or any HTML sanitiser workaround. No raw HTML rendering, ever.
- Do not add `@tailwindcss/typography`; the wrapper styles elements itself.
- Do not fetch Markdown from remote URLs at render time unless the customer asked for it and the source is trusted.
- Do not put secrets or personal data into the content strings.
- Do not use this component for chat messages from visitors.

# Verification

- Headings, lists, links and tables render with the site's theme tokens in light and dark.
- A `<script>` or `<div>` written inside the Markdown source shows up as nothing (dropped), never as live HTML.
- External links have `target="_blank"` and `rel="noopener noreferrer"`.
- The page has exactly one h1.
