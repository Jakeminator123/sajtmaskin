# When to use

Use it when the brief declares `gallery-lightbox`: a set of images the visitor can enlarge. Best fit: a portfolio of work, product or interior photos, a restaurant, hotel or event photo wall.

Not for a single hero image (plain image), a carousel or slider as the main layout (`carousel`), or logos for social proof (`logo-cloud`).

# How to integrate

Render `GalleryLightbox` once, from the shipped file unchanged. Props: `items` (`GalleryImage`: `src`, `alt`, `caption?`), `title?`, `className?`. Never an empty list. Without the customer's images use `/placeholder.svg?width=1200&height=900&text=<English subject>`, caption «Exempelbild» and the line «Exempelbilder – byt till era egna»; their own URLs replace these.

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

Click opens; Escape closes; arrows browse.

# UX rules

- Provide descriptive `alt` text for accessibility; do not leave it empty or generic ("image1").
- Use consistent aspect-ratio source images where possible; thumbnails crop to 4:3 via `object-cover`.
- Keep captions short (a title or year), not paragraphs.
- 6–12 images is a comfortable gallery size; beyond that, paginate or split into albums.
- Thumbnail hover-scale is gated with `motion-safe:` so `prefers-reduced-motion: reduce` shows a still grid. Control labels are Swedish (`Öppna bild`, `Stäng`, `Föregående bild`, `Nästa bild`).

# Avoid

- No empty `items` or «no images yet» state, and no second mount.
- No `next/image`: remote hosts would need allowlisting; the plain `<img>` is on purpose.
- No autoplay or auto-advance.
- No videos or embeds through this component.
- Keep Escape-to-close and the visible close button.

# Verification

- Click a thumbnail — the lightbox opens centered over a dimmed backdrop and page scrolling is locked.
- Press ArrowRight/ArrowLeft — the image advances and wraps around at the ends.
- Press Escape or click the close button — the lightbox closes and scrolling is restored.
- Tab to a thumbnail and press Enter — it opens (thumbnails are real buttons).
- Inspect: controls use `bg-background`/`text-foreground` and focus rings use `ring-ring`, so it follows the active theme.
