# When to use

Use this dossier only when the customer explicitly asks for an animated logo: "animerad logga", "animerad logotyp", "logotypen ska ritas upp", "animated logo". A site without the request keeps a still logo and must not get this dossier.

Best fit:

- A line or monogram logo that should draw itself when the page loads (`AnimatedLogoDraw`).
- A logo file (PNG, SVG, WebP) that should fade and settle into place (`AnimatedLogoReveal`).

Do not use it for:

- A Lottie (`.lottie`, Lottie `.json`) or Rive (`.riv`) file from the customer: those have their own sibling dossiers.
- Animating other content (use the motion capability) or 3D logos (use the 3D capability).
- Inventing a new logo. Animate the logo the customer has; never redraw the brand.

# How to integrate

`framer-motion` is already part of the project baseline. Add no package. Use `components/animated-logo.tsx` from this dossier.

Draw a line logo. Take the path data from the customer's own SVG; do not approximate it:

```tsx
import { AnimatedLogoDraw } from "@/components/animated-logo";

<AnimatedLogoDraw
  label="Nordljus Bygg"
  viewBox="0 0 120 40"
  paths={["M4 36 L20 4 L36 36", "M12 24 H28"]}
  className="h-10 w-auto text-foreground"
/>
```

Reveal a logo file:

```tsx
import Image from "next/image";
import { AnimatedLogoReveal } from "@/components/animated-logo";

<AnimatedLogoReveal>
  <Image src="/logo.svg" alt="Nordljus Bygg" width={160} height={48} priority />
</AnimatedLogoReveal>
```

- Place it where the logo already sits (header or hero). Keep the link to the start page around it.
- Server components import these client components directly.
- When the customer has no usable path data, use `AnimatedLogoReveal`; do not fake paths.

# UX rules

- The animation plays once on load and then stays still. No loop, no replay on scroll.
- Total length at most about 2 seconds; the logo must be readable at the end state.
- `prefers-reduced-motion: reduce` shows the finished logo at once.
- The logo keeps its accessible name (`label` or the image's `alt`) and its fixed size, so the header does not shift.
- Use `text-foreground` (or a brand token) so the logo works on the site's background.

# Avoid

- Do not animate the logo in more than one place per page.
- Do not delay navigation or content until the animation has finished.
- Do not add `gsap`, `lottie-react` or another animation package for this.
- Do not change the logo's shapes, proportions or colours.

# Verification

- Load the page: the logo draws or fades in once and ends complete.
- Enable `prefers-reduced-motion: reduce` in DevTools: the complete logo shows at once.
- The header has the same height before, during and after the animation (no layout shift).
- A screen reader announces the company name once.
