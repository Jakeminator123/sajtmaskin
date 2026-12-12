import { buildPreviewShellDocument } from "@/lib/alina-library/preview/shell-document";

/**
 * Static, data-free shell for the registry item preview in the admin lab.
 *
 * Loaded in `<iframe sandbox="allow-scripts">` by `LibraryPreviewFrame`; the
 * item source arrives by `postMessage`, never through this URL, so the route
 * needs no auth and carries nothing private. The CSP for this exact path lives
 * in `src/proxy.ts` (`buildCspPolicy`). The `sandbox` policy is always enforced:
 * the document gets an opaque origin however it is opened or framed, so item
 * code can never run with the app's origin. While the proxy's policy is
 * report-only this header carries it; once `CSP_ENFORCE` is on, the proxy's
 * header replaces this one and holds the same directive.
 */
let cachedDocument: string | null = null;

export function GET(): Response {
  cachedDocument ??= buildPreviewShellDocument();
  return new Response(cachedDocument, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Content-Security-Policy": "sandbox allow-scripts",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
