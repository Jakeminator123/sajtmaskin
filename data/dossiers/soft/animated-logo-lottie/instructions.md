# When to use

Use this dossier only when the customer explicitly asks for a Lottie logo or supplies a Lottie file (`.lottie` or Lottie `.json`). An animated-logo request without a Lottie file uses the SVG sibling, which needs no package.

Do not use it for:

- Decorative Lottie illustrations elsewhere on the page; this component is sized and labelled as a logo.
- A `.riv` file (Rive sibling).
- A request where no animation file exists. Never link to a third-party sample animation as the customer's logo.

# How to integrate

1. Add `@lottiefiles/dotlottie-react` to `package.json` (it is not in the baseline).
2. Put the customer's file in `public/` (for example `public/logo.lottie`) together with a still version of the logo (`public/logo.svg`).
3. Use `components/animated-logo-lottie.tsx` from this dossier where the logo sits:

```tsx
import { AnimatedLogoLottie } from "@/components/animated-logo-lottie";

<AnimatedLogoLottie
  src="/logo.lottie"
  staticSrc="/logo.svg"
  label="Nordljus Bygg"
  width={160}
  height={48}
/>
```

- `width` and `height` are required and fixed: the canvas has no intrinsic size.
- `staticSrc` is required. It is what reduced-motion visitors see and what shows if the animation fails.
- Server components import this client component directly.
- The player downloads its WebAssembly runtime from a public CDN at runtime. If the site has a strict Content-Security-Policy, allow that origin (and `wasm-unsafe-eval`), or host the `.wasm` file yourself and call `setWasmUrl` from `@lottiefiles/dotlottie-react` once.

# UX rules

- A logo plays once (`loop` is false by default). Loop only when the customer asks for it.
- `prefers-reduced-motion: reduce` shows the still logo and loads no animation.
- The wrapper carries the company name as its accessible name; the image inside is decorative.
- Keep the file small (well under 200 kB) so the logo does not delay the page.

# Avoid

- Do not use `lottie-react` or `lottie-web` next to this player.
- Do not autoplay a looping logo in the header by default.
- Do not render the player without `staticSrc`; a failed load must never leave an empty header.
- Do not load the animation file from another domain; serve it from `public/`.

# Verification

- Load the page: the logo plays once and stops on its last frame.
- Rename the animation file temporarily: the still logo shows instead and the console has no uncaught error.
- Enable `prefers-reduced-motion: reduce`: the still logo shows and no `.lottie`/`.wasm` request is made.
- The header keeps its height while the player loads.
