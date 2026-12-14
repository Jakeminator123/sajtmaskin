# When to use

Use this dossier when the brief declares the `gallery-lightbox` capability — the site shows a set of images that the user should be able to enlarge.

Best fit:

- A portfolio or creative site showcasing work as a grid of thumbnails.
- A product or interior/real-estate page with photo galleries.
- A restaurant, hotel, or event site with a photo wall.

Do not use it for:

- A single hero image (use a plain image).
- A carousel/slider as the primary layout (use the `carousel` dossier).
- Logos for social proof (use the `logo-cloud` dossier).

# How to integrate

Render `GalleryLightbox` once, from the shipped file, unchanged: do not rewrite it or add props. Pass `items` (`GalleryImage`: `src`, `alt`, optional `caption`); `title` and `className` are optional. Never an empty list: without the customer's own images, use example images from the site's image route (`/placeholder.svg?width=1200&height=900&text=<English subject>`), caption «Exempelbild», and a visible line «Exempelbilder – byt till era egna».

```tsx
import { GalleryLightbox, type GalleryImage } from "@/components/gallery-lightbox";

// Example images: the customer has not supplied photos yet. No invented names, prices or claims.
const items: GalleryImage[] = [
  { src: "/placeholder.svg?width=1200&height=900&text=photo%20studio%20portrait%20session", alt: "Porträttfotografering i studio", caption: "Exempelbild" },
  { src: "/placeholder.svg?width=1200&height=900&text=product%20photo%20on%20white%20table", alt: "Produktbild på ett vitt bord", caption: "Exempelbild" },
  { src: "/placeholder.svg?width=1200&height=900&text=natural%20light%20studio%20interior", alt: "Studio i dagsljus", caption: "Exempelbild" },
];

export default function Section() {
  return (
    <section>
      <GalleryLightbox title="Tidigare arbeten" items={items} />
      <p>Exempelbilder – byt till era egna.</p>
    </section>
  );
}
```

- Thumbnails render in a responsive grid (2 columns on mobile, up to 4 on desktop).
- Clicking a thumbnail opens the lightbox; Escape closes it; arrow keys move between images.
- Every image needs a meaningful `alt` — it is used as the thumbnail label and the dialog title.
- The customer's own image URLs, when given, replace the example images one for one; then drop the example label.

# UX rules

- Provide descriptive `alt` text for accessibility; do not leave it empty or generic ("image1").
- Use consistent aspect-ratio source images where possible; thumbnails crop to 4:3 via `object-cover`.
- Keep captions short (a title or year), not paragraphs.
- 6–12 images is a comfortable gallery size; beyond that, paginate or split into albums.
- Thumbnail hover-scale is gated with `motion-safe:` so `prefers-reduced-motion: reduce` shows a still grid. Control labels are Swedish (`Öppna bild`, `Stäng`, `Föregående bild`, `Nästa bild`).

# Avoid

- Do not ship an empty `items` list or a «no images yet» state in its place: a chosen gallery without images is not delivered.
- Do not mount the gallery twice on one page.
- Do not use `next/image` inside this dossier — it would require the consuming project to allowlist each remote host in `next.config.ts`; the component uses a plain `<img>` on purpose.
- Do not autoplay or auto-advance the lightbox.
- Do not put non-image content (videos, embeds) through this component.
- Do not disable the Escape-to-close or the visible close button.

# Verification

- Click a thumbnail — the lightbox opens centered over a dimmed backdrop and page scrolling is locked.
- Press ArrowRight/ArrowLeft — the image advances and wraps around at the ends.
- Press Escape or click the close button — the lightbox closes and scrolling is restored.
- Tab to a thumbnail and press Enter — it opens (thumbnails are real buttons).
- Inspect: controls use `bg-background`/`text-foreground` and focus rings use `ring-ring`, so it follows the active theme.
