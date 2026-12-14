/**
 * Base theme for the registry item preview, fed to the Tailwind 4 browser build
 * as `<style type="text/tailwindcss">`.
 *
 * Token values follow the generated-site baseline: the light palette of
 * `src/lib/gen/scaffolds/landing-page/files/app/globals.css` and the dark
 * palette of `src/lib/gen/scaffolds/base-nextjs/files/app/globals.css`, with
 * shadcn's defaults for the tokens those files leave out (popover, destructive,
 * chart, sidebar). Names follow shadcn (`--primary`, `--radius`, …) so the
 * admin can re-model a block by setting the same custom properties on `:root`.
 *
 * The keyframes cover what common registry items expect from `tw-animate-css`
 * (`animate-in`, `fade-in-0`, `zoom-in-95`, `slide-in-from-top-2`, …) and
 * Magic UI's theme additions (marquee, shimmer, meteor, orbit, …).
 */
export const PREVIEW_THEME_CSS = String.raw`@custom-variant dark (&:is(.dark *));

:root {
  --radius: 0.625rem;
  --background: oklch(0.99 0 0);
  --foreground: oklch(0.15 0.004 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.18 0.004 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.18 0.004 0);
  --primary: oklch(0.58 0.16 258);
  --primary-foreground: oklch(0.98 0 0);
  --secondary: oklch(0.96 0.004 0);
  --secondary-foreground: oklch(0.22 0.004 0);
  --muted: oklch(0.955 0 0);
  --muted-foreground: oklch(0.45 0.004 0);
  --accent: oklch(0.93 0.004 0);
  --accent-foreground: oklch(0.2 0.004 0);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(0.91 0.004 0);
  --input: oklch(0.91 0.004 0);
  --ring: oklch(0.58 0.16 258);
  --chart-1: oklch(0.58 0.16 258);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.646 0.222 41.116);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.985 0 0);
  --sidebar-foreground: oklch(0.15 0.004 0);
  --sidebar-primary: oklch(0.58 0.16 258);
  --sidebar-primary-foreground: oklch(0.98 0 0);
  --sidebar-accent: oklch(0.93 0.004 0);
  --sidebar-accent-foreground: oklch(0.2 0.004 0);
  --sidebar-border: oklch(0.91 0.004 0);
  --sidebar-ring: oklch(0.58 0.16 258);
}

.dark {
  --background: oklch(0.15 0.004 0);
  --foreground: oklch(0.95 0.004 0);
  --card: oklch(0.18 0.004 0);
  --card-foreground: oklch(0.95 0.004 0);
  --popover: oklch(0.18 0.004 0);
  --popover-foreground: oklch(0.95 0.004 0);
  --primary: oklch(0.58 0.16 258);
  --primary-foreground: oklch(0.98 0 0);
  --secondary: oklch(0.22 0.004 0);
  --secondary-foreground: oklch(0.9 0.004 0);
  --muted: oklch(0.22 0.004 0);
  --muted-foreground: oklch(0.6 0.004 0);
  --accent: oklch(0.25 0.004 0);
  --accent-foreground: oklch(0.9 0.004 0);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(0.28 0.004 0);
  --input: oklch(0.3 0.004 0);
  --ring: oklch(0.58 0.16 258);
  --chart-1: oklch(0.62 0.16 258);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.18 0.004 0);
  --sidebar-foreground: oklch(0.95 0.004 0);
  --sidebar-primary: oklch(0.58 0.16 258);
  --sidebar-primary-foreground: oklch(0.98 0 0);
  --sidebar-accent: oklch(0.25 0.004 0);
  --sidebar-accent-foreground: oklch(0.9 0.004 0);
  --sidebar-border: oklch(0.28 0.004 0);
  --sidebar-ring: oklch(0.58 0.16 258);
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --color-chart-1: var(--chart-1);
  --color-chart-2: var(--chart-2);
  --color-chart-3: var(--chart-3);
  --color-chart-4: var(--chart-4);
  --color-chart-5: var(--chart-5);
  --color-sidebar: var(--sidebar);
  --color-sidebar-foreground: var(--sidebar-foreground);
  --color-sidebar-primary: var(--sidebar-primary);
  --color-sidebar-primary-foreground: var(--sidebar-primary-foreground);
  --color-sidebar-accent: var(--sidebar-accent);
  --color-sidebar-accent-foreground: var(--sidebar-accent-foreground);
  --color-sidebar-border: var(--sidebar-border);
  --color-sidebar-ring: var(--sidebar-ring);
  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
  --radius-2xl: calc(var(--radius) + 8px);
  --radius-3xl: calc(var(--radius) + 12px);
  --radius-4xl: calc(var(--radius) + 16px);

  --animate-accordion-down: accordion-down 0.2s ease-out;
  --animate-accordion-up: accordion-up 0.2s ease-out;
  --animate-collapsible-down: collapsible-down 0.2s ease-out;
  --animate-collapsible-up: collapsible-up 0.2s ease-out;
  --animate-caret-blink: caret-blink 1.25s ease-out infinite;
  --animate-marquee: marquee var(--duration, 40s) infinite linear;
  --animate-marquee-vertical: marquee-vertical var(--duration, 40s) linear infinite;
  --animate-shimmer-slide: shimmer-slide var(--speed, 3s) ease-in-out infinite alternate;
  --animate-spin-around: spin-around calc(var(--speed, 3s) * 2) infinite linear;
  --animate-shiny-text: shiny-text 8s infinite;
  --animate-meteor: meteor 5s linear infinite;
  --animate-ripple: ripple var(--duration, 2s) ease calc(var(--i, 0) * 0.2s) infinite;
  --animate-orbit: orbit calc(var(--duration, 20) * 1s) linear infinite;
  --animate-gradient: gradient 8s linear infinite;
  --animate-rainbow: rainbow var(--speed, 2s) infinite linear;
  --animate-shine: shine var(--duration, 14s) infinite linear;
  --animate-aurora: aurora 8s ease-in-out infinite alternate;
  --animate-grid: grid 15s linear infinite;
  --animate-line-shadow: line-shadow 15s linear infinite;
  --animate-rippling: rippling var(--duration, 600ms) ease-out;
  --animate-background-position-spin: background-position-spin 3000ms infinite alternate;

  @keyframes accordion-down { from { height: 0; } to { height: var(--radix-accordion-content-height); } }
  @keyframes accordion-up { from { height: var(--radix-accordion-content-height); } to { height: 0; } }
  @keyframes collapsible-down { from { height: 0; } to { height: var(--radix-collapsible-content-height); } }
  @keyframes collapsible-up { from { height: var(--radix-collapsible-content-height); } to { height: 0; } }
  @keyframes caret-blink { 0%, 70%, 100% { opacity: 1; } 20%, 50% { opacity: 0; } }
  @keyframes marquee { from { transform: translateX(0); } to { transform: translateX(calc(-100% - var(--gap))); } }
  @keyframes marquee-vertical { from { transform: translateY(0); } to { transform: translateY(calc(-100% - var(--gap))); } }
  @keyframes shimmer-slide { to { transform: translate(calc(100cqw - 100%), 0); } }
  @keyframes spin-around {
    0% { transform: translateZ(0) rotate(0); }
    15%, 35% { transform: translateZ(0) rotate(90deg); }
    65%, 85% { transform: translateZ(0) rotate(270deg); }
    100% { transform: translateZ(0) rotate(360deg); }
  }
  @keyframes shiny-text {
    0%, 90%, 100% { background-position: calc(-100% - var(--shiny-width)) 0; }
    30%, 60% { background-position: calc(100% + var(--shiny-width)) 0; }
  }
  @keyframes meteor {
    0% { transform: rotate(var(--angle, 215deg)) translateX(0); opacity: 1; }
    70% { opacity: 1; }
    100% { transform: rotate(var(--angle, 215deg)) translateX(-500px); opacity: 0; }
  }
  @keyframes ripple {
    0%, 100% { transform: translate(-50%, -50%) scale(1); }
    50% { transform: translate(-50%, -50%) scale(0.9); }
  }
  @keyframes orbit {
    0% { transform: rotate(calc(var(--angle, 0) * 1deg)) translateY(calc(var(--radius) * 1px)) rotate(calc(var(--angle, 0) * -1deg)); }
    100% { transform: rotate(calc(var(--angle, 0) * 1deg + 360deg)) translateY(calc(var(--radius) * 1px)) rotate(calc((var(--angle, 0) * -1deg) - 360deg)); }
  }
  @keyframes gradient { to { background-position: var(--bg-size, 300%) 0; } }
  @keyframes rainbow { 0% { background-position: 0%; } 100% { background-position: 200%; } }
  @keyframes shine { 0% { background-position: 0% 0%; } 50% { background-position: 100% 100%; } to { background-position: 0% 0%; } }
  @keyframes aurora {
    0% { background-position: 0% 50%; transform: rotate(-5deg) scale(0.9); }
    50% { background-position: 100% 50%; transform: rotate(5deg) scale(1.1); }
    100% { background-position: 0% 50%; transform: rotate(-5deg) scale(0.9); }
  }
  @keyframes grid { 0% { transform: translateY(-50%); } 100% { transform: translateY(0); } }
  @keyframes line-shadow { 0% { background-position: 0 0; } 100% { background-position: 100% -100%; } }
  @keyframes rippling { 0% { opacity: 1; } 100% { transform: scale(2); opacity: 0; } }
  @keyframes background-position-spin { 0% { background-position: top center; } 100% { background-position: bottom center; } }
}

@keyframes sm-enter {
  from {
    opacity: var(--tw-enter-opacity, 1);
    transform: translate3d(var(--tw-enter-translate-x, 0), var(--tw-enter-translate-y, 0), 0)
      scale3d(var(--tw-enter-scale, 1), var(--tw-enter-scale, 1), var(--tw-enter-scale, 1))
      rotate(var(--tw-enter-rotate, 0));
  }
}
@keyframes sm-exit {
  to {
    opacity: var(--tw-exit-opacity, 1);
    transform: translate3d(var(--tw-exit-translate-x, 0), var(--tw-exit-translate-y, 0), 0)
      scale3d(var(--tw-exit-scale, 1), var(--tw-exit-scale, 1), var(--tw-exit-scale, 1))
      rotate(var(--tw-exit-rotate, 0));
  }
}

@utility animate-in { animation: sm-enter var(--tw-duration, 150ms) var(--tw-ease, ease) var(--tw-animation-delay, 0s) both; }
@utility animate-out { animation: sm-exit var(--tw-duration, 150ms) var(--tw-ease, ease) var(--tw-animation-delay, 0s) both; }
@utility fade-in { --tw-enter-opacity: 0; }
@utility fade-in-* { --tw-enter-opacity: calc(--value(number) / 100); }
@utility fade-out { --tw-exit-opacity: 0; }
@utility fade-out-* { --tw-exit-opacity: calc(--value(number) / 100); }
@utility zoom-in { --tw-enter-scale: 0; }
@utility zoom-in-* { --tw-enter-scale: calc(--value(number) / 100); }
@utility zoom-out { --tw-exit-scale: 0; }
@utility zoom-out-* { --tw-exit-scale: calc(--value(number) / 100); }
@utility spin-in-* { --tw-enter-rotate: calc(--value(number) * 1deg); }
@utility spin-out-* { --tw-exit-rotate: calc(--value(number) * 1deg); }
@utility slide-in-from-top { --tw-enter-translate-y: -100%; }
@utility slide-in-from-top-* {
  --tw-enter-translate-y: calc(--value(number) * var(--spacing) * -1);
  --tw-enter-translate-y: calc(--value([percentage], [length]) * -1);
}
@utility slide-in-from-bottom { --tw-enter-translate-y: 100%; }
@utility slide-in-from-bottom-* {
  --tw-enter-translate-y: calc(--value(number) * var(--spacing));
  --tw-enter-translate-y: --value([percentage], [length]);
}
@utility slide-in-from-left { --tw-enter-translate-x: -100%; }
@utility slide-in-from-left-* {
  --tw-enter-translate-x: calc(--value(number) * var(--spacing) * -1);
  --tw-enter-translate-x: calc(--value([percentage], [length]) * -1);
}
@utility slide-in-from-right { --tw-enter-translate-x: 100%; }
@utility slide-in-from-right-* {
  --tw-enter-translate-x: calc(--value(number) * var(--spacing));
  --tw-enter-translate-x: --value([percentage], [length]);
}
@utility slide-out-to-top { --tw-exit-translate-y: -100%; }
@utility slide-out-to-top-* {
  --tw-exit-translate-y: calc(--value(number) * var(--spacing) * -1);
  --tw-exit-translate-y: calc(--value([percentage], [length]) * -1);
}
@utility slide-out-to-bottom { --tw-exit-translate-y: 100%; }
@utility slide-out-to-bottom-* {
  --tw-exit-translate-y: calc(--value(number) * var(--spacing));
  --tw-exit-translate-y: --value([percentage], [length]);
}
@utility slide-out-to-left { --tw-exit-translate-x: -100%; }
@utility slide-out-to-left-* {
  --tw-exit-translate-x: calc(--value(number) * var(--spacing) * -1);
  --tw-exit-translate-x: calc(--value([percentage], [length]) * -1);
}
@utility slide-out-to-right { --tw-exit-translate-x: 100%; }
@utility slide-out-to-right-* {
  --tw-exit-translate-x: calc(--value(number) * var(--spacing));
  --tw-exit-translate-x: --value([percentage], [length]);
}

@layer base {
  * {
    @apply border-border outline-ring/50;
  }
  body {
    @apply bg-background text-foreground antialiased;
    font-family: var(--font-sans);
  }
}
`;

/** Applied when `effects.motion` is false: CSS animations and transitions stop. */
export const PREVIEW_MOTION_OFF_CSS =
  "*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}";

/** Plain CSS for the shell's own frame (independent of Tailwind loading). */
export const PREVIEW_FRAME_CSS = [
  "html,body{margin:0;padding:0}",
  "body{min-height:0}",
  "#sm-root{box-sizing:border-box;position:relative}",
  // Centred in the frame; the runtime reports the children's height, so a viewport-tall root never feeds back.
  '#sm-root[data-kind="component"],#sm-root[data-kind="demo"]{display:flex;align-items:center;justify-content:center;padding:24px;min-height:100vh}',
  '#sm-root[data-kind="block"]{padding:24px}',
  '#sm-root[data-kind="page"]{padding:0}',
  ".sm-note{box-sizing:border-box;margin:16px;padding:12px 14px;border:1px solid #fca5a5;border-radius:8px;background:#fef2f2;color:#991b1b;font:13px/1.5 system-ui,sans-serif;white-space:pre-wrap;word-break:break-word}",
].join("\n");
