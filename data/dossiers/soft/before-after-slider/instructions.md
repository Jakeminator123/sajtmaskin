# When to use

Use this dossier when the customer wants to show a transformation with two images of the same subject: renovation, hair or beauty result, garden, car detailing, restoration, retouching.

Do not use it for:

- A gallery of many unrelated images (use `gallery-lightbox` or `carousel`).
- Two different products side by side (use a normal two-column layout or a comparison dossier).
- Images the customer does not have. Never fabricate a before/after result.

# How to integrate

Add `components/before-after-slider.tsx` from this dossier; the package `react-compare-slider` is added through the dossier dependency, nothing else is needed.

```tsx
import { BeforeAfterSlider } from "@/components/before-after-slider";

<BeforeAfterSlider
  before={{ src: "/projekt/kok-fore.jpg", alt: "Köket före renoveringen, mörka luckor" }}
  after={{ src: "/projekt/kok-efter.jpg", alt: "Köket efter renoveringen, ljusa luckor" }}
  caption="Kök i Vasastan, renoverat 2025"
  aspectRatio="4 / 3"
/>
```

- Both images must show the same framing and have the same aspect ratio; otherwise the divider reveals a jump.
- Use the customer's own images from the brief or uploaded assets. If there are none yet, use clearly neutral stock placeholders and say so in a TODO comment; never claim they are real customer results.
- Put the slider in a section with a short heading, 1-3 sliders per page.

# UX rules

- Works with mouse, touch and keyboard: focus the handle, then use the arrow keys (the library handles this). Do not override the handle with a non-focusable element.
- Both `alt` texts are required and must say which state is shown ("före"/"efter" plus what is visible).
- The frame has a fixed `aspectRatio` so loading images do not shift the layout.
- Labels are Swedish (`Före`, `Efter`) and can be overridden with `beforeLabel`/`afterLabel`.
- Keep the slider width fluid (`w-full`, max `max-w-3xl`); do not fix a pixel width.

# Avoid

- Do not invent before/after images, testimonials or results.
- Do not autoplay or animate the divider by itself.
- Do not wrap the slider in an element that captures horizontal swipes (a carousel) without a clear affordance, touch dragging would fight the page.
- Do not import `react-compare-slider` anywhere else; use the wrapper so labels and aspect ratio stay consistent.
- Do not use `next/image` inside the wrapper (remote hosts would need allowlisting).

# Verification

- Dragging the divider with the mouse and with touch reveals the second image.
- Tab to the handle, press ArrowLeft/ArrowRight: the divider moves.
- Images have non-empty alt text; the frame does not shift while loading.
- Labels `Före` and `Efter` are visible and readable on both images.
