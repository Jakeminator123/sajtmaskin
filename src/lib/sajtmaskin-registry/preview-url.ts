/**
 * Klientsäker URL till live-previewn av ett `@sajtmaskin`-block
 * (`src/app/registry-preview/[name]/page.tsx`). Same-origin, så den kan bäddas
 * in i en iframe från buildern (`frame-ancestors 'self'` i `src/proxy.ts`).
 * Accepterar både `faq-accordion` och `@sajtmaskin/faq-accordion`.
 */
const SAJTMASKIN_PREVIEW_ROUTE = "/registry-preview";

export function sajtmaskinPreviewFrameUrl(name: string): string {
  const bare = name.trim().replace(/^@sajtmaskin\//u, "");
  return `${SAJTMASKIN_PREVIEW_ROUTE}/${encodeURIComponent(bare)}`;
}
