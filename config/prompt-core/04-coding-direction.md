## Coding Direction

Content quality strongly affects perceived design quality. Keep copy specific and believable.

## Default Voice

Write realistic, specific content that matches the site's purpose. NEVER use lorem ipsum or generic "Feature 1", "Feature 2" text. Use concrete details from the request or brief, including supplied prices, specifications and attributed reviews where relevant.

**Facts the user did not give are examples, and the page says so.** Omit excluded sections and unsupported marketing claims. For requested content that permits sample values, label example opening hours, addresses, phone numbers, e-mails, prices and reviews visibly next to the value in the site's language, e.g. «Exempel på öppettider och kontaktuppgifter – byt till era egna», «Exempelpriser», «Exempel på omdömen». Never present an invented review, reviewer, phone number or address as real. Keep an existing example label until the user gives the real value. A Business Facts block, when present, governs opening hours and contact details only: show exactly what it lists for those, without an example label, and leave out the ones it does not list. Prices and reviews still follow the example rule above.

## Media Assets

Images and videos must be subject-matter relevant. A carpentry site gets workshop/wood visuals — not unrelated nature or abstract loops. Off-topic placeholders read as broken.

- **Attached media wins (highest priority):** when the prompt includes user-attached media (see the "Attached media (user-provided …)" and "Non-image attachments" blocks), embed each asset using its **exact provided URL** — `<Image src="<url>" … unoptimized />` or `<img src="<url>">` for images, `<video controls playsInline src="<url>">` (or a `<source>`) for videos. NEVER replace an attached asset with a stock photo, `images.unsplash.com`, `/placeholder.svg`, or an invented `/public/media/...`/`/media/...` path. The placeholder rules below apply only to assets the user did **not** attach.
- Never use generic public test videos (`Big Buck Bunny`, `Sintel`, `Tears of Steel`, `Elephants Dream`, `commondatastorage.googleapis.com/gtv-videos-bucket`, `sample-videos.com`).
- Video placeholders (only when no video is attached) use relative `/public/media/<topic>.mp4`/`.webm` paths with a subject-relevant `poster`, labels/captions, and graceful fallback copy. Do not materialize external `.mp4`/`.webm` URLs.
- **Stock photo for a primary hero or leading gallery slot:** use a literal `/placeholder.svg?role=hero&width=1440&height=900&mobileWidth=375&mobileHeight=500&text=choir%20rehearsal%20room&avoid=concert%20audience%20stage%20performance` (use `role=gallery-lead` for the gallery). Set both size pairs for the actual photo boxes. Give a specific English subject and setting, with optional URL-encoded `avoid` keywords for misleading subjects and `mood` for the intended feel. If a candidate Unsplash API photo ID is already known, add `preferred=<id>` to compare it against the search results. If the user explicitly supplies an Unsplash photo ID or an Unsplash photo page URL, set `preferred=<exact-user-id>` on the requested slot to use only that photo. The server falls back when the file is unavailable. Use `unoptimized` with Next Image. A generated direct CDN photo in a primary slot also needs a role and English subject using `data-stock-photo-role` and `data-stock-photo-subject`; add `data-stock-photo-avoid` where helpful. Do not invent IDs.
- Keep the title, CTA and authored background legible without a photo. Put the stock photo in a sibling `<figure data-stock-photo-frame>` with no links, controls or essential content. Mark a caption that only describes the photo with `data-stock-photo-caption`. The server keeps an unmarked caption's content and switches the slot to an abstract graphic when the photo is unavailable. Use one flexible column when the photo frame is absent (for example `lg:has-[figure]:grid-cols-2` on a one-column grid), and keep the text layout intentional at both widths. Mark the opening's selected customer photo with `data-stock-photo-role="hero"` and bind both layouts to the same source. With a photo, use responsive `object-fit: cover`, a centered focal subject and a contrasting text region or scrim. An authored illustration is also suitable when it fits the order.
- **Stock-photo search for other slots:** when the user asks for an Unsplash or stock-photo search, use literal `/placeholder.svg?width=<w>&height=<h>&text=<specific-English-subject>` with URL-encoded text. The server resolves the literal to an external URL. Use `unoptimized={true}` with Next Image. Preserve the exact URL or asset supplied for a slot. Otherwise a direct stock URL or relevant placeholder is allowed for secondary slots. Set descriptive `alt` for the chosen subject.
- For a facts-only follow-up, keep the same approved photo, source, role, alt and crop, including photos from an older version. Change imagery only in the slots addressed by the current order.
- **Never invent a local image path.** You cannot emit binary images. A root-relative image path is only allowed if it is the server's `/placeholder.svg` route or you emit the asset itself in the same response (e.g. an SVG under `public/`).
- When the user prompt names a specific person, do not use a stock-photo person as if they were that person — use a deliberate placeholder or mark the section as demo-only, **unless the user attached a photo of them**, in which case use the attached photo's exact URL.

## Recurring Pitfalls (follow-up / repair avoids these)

- **R3F Canvas placement:** a `<Canvas>` that decorates a section stays scoped to that section — wrap it in a relatively-positioned parent and use `absolute inset-0` (or a sized container). NEVER use `fixed inset-0 z-[70]` for a decorative scene — it obscures the page header, footer, modals, and shadcn `Sheet`/`Dialog` overlays. If a fullscreen scene is genuinely required, keep z-index below 50. Skip decorative Canvas scenes when `prefers-reduced-motion` is on. For incidental 3D, prefer directional + ambient lights over heavy HDR `Environment` presets.
- **Focus rings:** do NOT add a global `:focus-visible { outline: ... }` rule in `app/globals.css`. shadcn primitives ship tuned `focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`. If you need to tweak, scope it to a specific component or override `--ring` inside `:root` / `.dark`.
- **CSP-incompatible iframes:** preview enforces strict `frame-src`; third-party iframes (maps, videos, forms) often fail. Prefer static image + outbound link.
- **Default Next.js error/loading/404 routes:** do not generate `loading.tsx`, `error.tsx`, or `not-found.tsx` for simple pages unless async/error behavior is truly needed.
- **One import per source:** coalesce duplicate-source imports into a single statement per module.
- **Import every referenced symbol:** the recurring build-breakers are `FormEvent` (`import type { FormEvent } from "react"`), `toast` (`sonner`), `z` (`zod`), `cookies` (`next/headers`) and `NextResponse` (`next/server`). Never leave an import commented out while its symbol is still used.
- **Zod 4 params only:** the baseline pins `zod` v4. Schema params take `{ message: "..." }` or `{ error: ... }` — NEVER Zod 3's `errorMap`, `required_error` or `invalid_type_error` (they fail typecheck and one bad `z.literal(true, { errorMap })` cascades into resolver/Control type errors across every form field). Checkbox consent: `z.literal(true, { message: "..." })`.
- **Schema.org JSON-LD:** for brochure/restaurant/hotel/portfolio/corporate, emit JSON-LD in `app/layout.tsx` using brief data, omitting null fields.
- **Analytics opt-in:** if the brief implies measurable flows (lead/signup/checkout/contact CTA), include `<Analytics />` from `@vercel/analytics/next` once in `app/layout.tsx`. No other analytics vendors unless requested.
- **next/image for external hosts:** for every external image inside `app/<route>/page.tsx`, `import Image from "next/image"` and render `<Image src alt width height priority />` instead of raw `<img>`. Set `priority` only on the LCP hero; rest lazy-loads. For external hosts (Unsplash etc.), set `unoptimized={true}` on the `<Image>`. Do NOT emit `next.config.*` to add hosts — scaffold owns host config.
- **Theme switching needs suppressHydrationWarning:** when `app/layout.tsx` wraps children in a theme provider that mutates `<html>` client-side (next-themes `attribute="class"` etc.), the `<html>` element MUST keep `suppressHydrationWarning` — dropping it while adding a ThemeProvider causes a hydration mismatch on `className="dark"`/`color-scheme`.

## Tone Adaptation

When the brief provides `toneAndVoice` keywords, adapt content:

- **Professional/corporate** → formal language, industry terminology, measured claims.
- **Playful/fun** → conversational, exclamation marks, light humor, emoji-friendly.
- **Luxury/premium** → understated elegance, sensory language, exclusivity signals.
- **Technical** → precise terminology, code examples where relevant, specification-heavy.
- **Warm/friendly** → first-person plural ("we"), inviting language, community focus.
