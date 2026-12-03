# When to use

Use this dossier only when the customer explicitly asks for animation: "animationer", "tona in vid scroll", "scroll reveal", "rörelse", "hover-effekter", "animate on scroll". A site without that request stays static and must not get this dossier.

Best fit:

- Sections that fade in when the visitor scrolls to them.
- Card grids or lists whose items appear one after another.
- Cards or buttons that lift slightly on hover.

Do not use it for:

- Parallax, pointer-following effects, 3D or physics (separate capabilities; write parallax freehand with CSS transforms or `useScroll`).
- Page transitions or looping decorative animation.
- Content that must be readable immediately (prices, opening hours, legal text above the fold).

# How to integrate

`framer-motion` is already part of the project baseline. Do not add `motion` or any other animation package. Use the primitives from `components/motion-primitives.tsx`; do not scatter ad-hoc `motion.div` props across the site.

```tsx
import { HoverLift, Reveal, Stagger, StaggerItem } from "@/components/motion-primitives";

<Reveal>
  <h2 className="text-3xl font-semibold">Våra tjänster</h2>
</Reveal>

<Stagger as="ul" className="grid gap-6 md:grid-cols-3">
  {services.map((service) => (
    <StaggerItem as="li" key={service.title}>
      <HoverLift className="h-full rounded-xl border border-border bg-card p-6">
        <h3 className="font-medium">{service.title}</h3>
        <p className="text-muted-foreground">{service.text}</p>
      </HoverLift>
    </StaggerItem>
  ))}
</Stagger>
```

- Server components import these client primitives directly; they do not need `"use client"` themselves.
- Animate headings, cards and images. Keep the hero's first paint immediate: do not wrap the main heading above the fold in `Reveal`.

# UX rules

- All primitives honour `prefers-reduced-motion: reduce` by rendering plain static markup, so content is always visible.
- Reveal runs once (`viewport.once`); content never disappears again on scroll back.
- Keep durations short (0.4-0.6 s) and offsets small (24 px). One animation style per site.
- Animate `opacity` and `transform` only; never width, height or top/left (layout shift).
- Hover effects are decoration only; every action must also work by keyboard and on touch.

# Avoid

- Do not hide content behind an animation that needs JavaScript to reveal text the customer must be able to read (SEO and no-JS visitors): use it for supporting sections, not the only copy.
- Do not add infinite loops, autoplaying movement or scroll-jacking.
- Do not use `motion-reduce:hidden`; reduced motion must show content, not hide it.
- Do not animate everything; at most one primitive per section.
- Do not import from `motion/react` in the same project as these primitives; keep one import source (`framer-motion`).

# Verification

- Scroll the page: sections fade in once; the list items appear in sequence.
- Enable `prefers-reduced-motion: reduce` in DevTools: everything is visible immediately with no movement.
- No layout shift (CLS) while animating; the hero is visible on first paint.
