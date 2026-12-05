# When to use

Use this dossier only when the customer explicitly asks for a cookie banner or consent handling: "cookie-banner", "cookieruta", "samtyckesruta", "cookie consent", "GDPR-ruta". A site without the request must not get it: a site that sets no optional cookies needs no banner.

Best fit:

- A site that loads statistics, marketing pixels or third-party embeds (YouTube, maps from an external provider, social feeds) and must ask first.
- A customer who wants visitors to be able to change their answer later.

Do not use it for:

- Decoration. A banner on a site with nothing to consent to is noise.
- Legal text. The dossier ships no cookie policy; link to the customer's own page with `policyHref` only when that page exists.

# How to integrate

No packages. Create exactly these files and wire them as shown.

1. `components/cookie-consent-store.ts` (verbatim) and `components/cookie-consent.tsx` from this dossier.
2. Mount the banner once in `app/layout.tsx`, after `{children}`:

```tsx
import { CookieConsent } from "@/components/cookie-consent";

<body>
  {children}
  <CookieConsent policyHref="/integritetspolicy" />
</body>
```

3. Put `<CookieSettingsButton />` in the site footer so the visitor can reopen the banner.
4. Wrap everything that needs consent in `ConsentGate`. It renders nothing until the visitor has said yes:

```tsx
import { ConsentGate, CookieSettingsButton } from "@/components/cookie-consent";

<ConsentGate category="analytics">
  <AnalyticsProviders />
</ConsentGate>

<ConsentGate
  category="marketing"
  fallback={<p className="text-sm text-muted-foreground">Filmen visas när du har godkänt cookies för marknadsföring. <CookieSettingsButton /></p>}
>
  <iframe src="https://www.youtube-nocookie.com/embed/..." title="Presentationsfilm" />
</ConsentGate>
```

5. In your own client components, read one category with `useConsent("analytics")` from `@/components/cookie-consent-store`.
6. Pass `categories` to `CookieConsent` when the site uses only one category, so the banner lists what the site really does.

When the project also has the analytics capability (`AnalyticsProviders`) or the visitor counter (`VisitBeacon`), mount those inside `<ConsentGate category="analytics">`. A visitor who declines statistics must not be counted.

# UX rules

- "Bara nödvändiga" and "Godkänn alla" have the same size and style and take one click each. Never make "no" harder than "yes".
- No category is ticked in advance. Necessary cookies are shown as locked, not as a choice.
- The banner does not block the page and does not cover the main navigation; content stays readable behind it.
- All text is Swedish. Describe each category by what it does for the visitor, not by vendor names.
- Restyle the banner to match the site (radius, shadow, colours through theme tokens), but keep the three actions and the footer control.

# Avoid

- Do not load any optional script, pixel, iframe or font from a third party outside a `ConsentGate`.
- Do not set a cookie for the answer; `cookie-consent-store.ts` already stores it in localStorage.
- Do not read `localStorage` directly in components; use `useConsent` / `useConsentState` (hydration-safe).
- Do not auto-accept on scroll, on navigation or after a timeout.
- Do not hide the reject button behind "Anpassa", and do not reopen the banner on every visit once it is answered.
- Do not claim legal compliance in the copy; the customer owns the policy text.

# Verification

- First visit: the banner appears after load; nothing inside a `ConsentGate` is in the DOM and the Network tab shows no request from gated content.
- "Bara nödvändiga": the banner closes, gated content stays out, and a reload does not show the banner again.
- "Godkänn alla": gated content mounts without a reload.
- "Cookieinställningar" in the footer reopens the banner with the stored answer; unticking a category and saving removes that content again.
- No hydration warning in the console.
