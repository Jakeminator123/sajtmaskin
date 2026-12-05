# When to use

Use this dossier only when the customer explicitly asks for a Rive logo or supplies a `.riv` file. An animated-logo request without a Rive file uses the SVG sibling, which needs no package.

Do not use it for:

- A Lottie file (Lottie sibling).
- Decorative Rive scenes elsewhere on the page; this component is sized and labelled as a logo.
- A request where no `.riv` file exists. Never link to a community sample file as the customer's logo.

# How to integrate

1. Add `@rive-app/react-canvas` to `package.json` (it is not in the baseline).
2. Put the customer's file in `public/` (for example `public/logo.riv`) together with a still version of the logo (`public/logo.svg`).
3. Use `components/animated-logo-rive.tsx` from this dossier where the logo sits:

```tsx
import { AnimatedLogoRive } from "@/components/animated-logo-rive";

<AnimatedLogoRive
  src="/logo.riv"
  staticSrc="/logo.svg"
  label="Nordljus Bygg"
  width={160}
  height={48}
  stateMachine="Hover"
/>
```

- `width` and `height` are required and fixed: the canvas has no intrinsic size.
- `staticSrc` is required. It is what reduced-motion visitors see and what shows if the file fails.
- `stateMachine` and `artboard` must be the exact names from the customer's Rive file. Omit them when unknown; the default artboard and its first animation play.
- Server components import this client component directly.
- The runtime downloads its WebAssembly file from a public CDN at runtime. If the site has a strict Content-Security-Policy, allow that origin (and `wasm-unsafe-eval`), or host the `.wasm` file yourself with `RuntimeLoader.setWasmUrl` from `@rive-app/react-canvas`.

# UX rules

- `prefers-reduced-motion: reduce` shows the still logo and loads no runtime.
- The wrapper carries the company name as its accessible name; the image inside is decorative.
- Hover or click reactions are decoration only; the logo link must work without them.
- Keep the file small (well under 200 kB) so the logo does not delay the page.

# Avoid

- Do not guess state machine or artboard names.
- Do not render the player without `staticSrc`; a failed load must never leave an empty header.
- Do not mix `@rive-app/react-canvas` with another Rive runtime package in the same project.
- Do not load the `.riv` file from another domain; serve it from `public/`.

# Verification

- Load the page: the logo animates; with a state machine it reacts to hover.
- Rename the `.riv` file temporarily: the still logo shows instead and the console has no uncaught error.
- Enable `prefers-reduced-motion: reduce`: the still logo shows and no `.riv`/`.wasm` request is made.
- The header keeps its height while the runtime loads.
