/**
 * Static HTML of the registry item preview shell
 * (`GET /api/alina-library/preview-shell`). Data-free: the item source only
 * ever arrives by `postMessage` from the admin page.
 *
 * Script loading order matters: the Tailwind browser build and the runtime are
 * classic scripts, sucrase loads inside a module worker, so the runtime can
 * still inject its one import map before the first module loads here.
 */
import { createPreviewCore } from "./core";
import { PREVIEW_MESSAGE } from "./protocol";
import { PREVIEW_SHELL_RUNTIME } from "./shell-runtime";
import { PREVIEW_FRAME_CSS, PREVIEW_MOTION_OFF_CSS, PREVIEW_THEME_CSS } from "./theme-css";

/**
 * Customer-project baseline versions the preview pins on esm.sh, a projection
 * of `getBaselinePackagePins()` in `src/lib/gen/export/project-scaffold.ts`
 * (kept here so the shell route does not pull the generation pipeline in;
 * `shell-document.test.ts` fails if the two drift). A version the item itself
 * declares (`recharts@3.8.0`) wins, except for React, which is always pinned
 * so the page holds exactly one React.
 */
export const PREVIEW_PACKAGE_PINS: Readonly<Record<string, string>> = {
  react: "19.3.1",
  "react-dom": "19.3.1",
  "radix-ui": "1.8.3",
  "class-variance-authority": "0.7.1",
  clsx: "2.1.1",
  "tailwind-merge": "3.7.3",
  "lucide-react": "0.577.0",
  "next-themes": "0.4.6",
  sonner: "2.0.8",
  recharts: "2.15.4",
  cmdk: "1.1.1",
  vaul: "1.1.2",
  "input-otp": "1.5.0",
  "embla-carousel-react": "8.6.0",
  "react-day-picker": "9.14.0",
  "react-resizable-panels": "4.27.1",
  "react-hook-form": "7.93.0",
  "@hookform/resolvers": "5.9.2",
  zod: "4.6.7",
  "framer-motion": "12.43.0",
  "@tanstack/react-table": "8.21.3",
  "date-fns": "4.4.0",
  "react-error-boundary": "6.1.6",
  "react-intersection-observer": "10.1.0",
  "canvas-confetti": "1.9.4",
  "@tanstack/react-virtual": "3.14.32",
  tailwindcss: "4.3.5",
};

export const PREVIEW_SUCRASE_URL = "https://esm.sh/sucrase@3.35.1";
export const PREVIEW_TAILWIND_URL = `https://cdn.jsdelivr.net/npm/@tailwindcss/browser@${PREVIEW_PACKAGE_PINS.tailwindcss}`;

const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

/** Serialises data for an inline `<script>` (no `</script>`, no line separators). */
function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .split(LINE_SEPARATOR)
    .join("\\u2028")
    .split(PARAGRAPH_SEPARATOR)
    .join("\\u2029");
}

export function buildPreviewShellScript(): string {
  const config = {
    messages: PREVIEW_MESSAGE,
    pins: PREVIEW_PACKAGE_PINS,
    sucraseUrl: PREVIEW_SUCRASE_URL,
    transformTimeoutMs: 45_000,
    maxAnnouncements: 40,
  };
  return `(${PREVIEW_SHELL_RUNTIME})(${inlineJson(config)}, (${createPreviewCore.toString()})());`;
}

export function buildPreviewShellDocument(): string {
  const script = buildPreviewShellScript();
  if (/<\/script/i.test(script) || /<\/style/i.test(PREVIEW_THEME_CSS)) {
    throw new Error("preview shell: inline script or style would close its element early");
  }
  return [
    "<!doctype html>",
    '<html lang="sv">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    '<meta name="robots" content="noindex, nofollow">',
    "<title>Förhandsvisning av byggsten</title>",
    `<style>${PREVIEW_FRAME_CSS}</style>`,
    `<style id="sm-motion-off" media="not all">${PREVIEW_MOTION_OFF_CSS}</style>`,
    `<style type="text/tailwindcss" id="sm-theme">${PREVIEW_THEME_CSS}</style>`,
    `<script src="${PREVIEW_TAILWIND_URL}"></script>`,
    "</head>",
    "<body>",
    '<div id="sm-root" data-kind="component"></div>',
    `<script>${script}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
}
