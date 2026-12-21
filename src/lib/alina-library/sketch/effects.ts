/**
 * Static effect detection for library items: which effects an item's own code
 * carries, so the sketch can mark them (origin `source`) and the built site
 * can switch them later. Heuristics only, never executed code.
 *
 * Code signatures read the item's OWN files. Registry dependencies are only
 * read for package imports (a block that pulls in a 3D scene through a
 * dependency still ships `three`). To add a signature, add a row to
 * `EFFECT_SIGNATURES` and a test with a small realistic snippet.
 *
 * Client-safe.
 */

import type { LibraryItemSource } from "../contract";
import {
  SKETCH_EFFECT_IDS,
  type SketchEffectId,
  type SketchEffectState,
  type SketchPartKind,
} from "./model";

interface EffectSignature {
  effect: SketchEffectId;
  /** What the row looks for, for maintainers. */
  why: string;
  /** Every group needs at least one match in the item's own code (AND of ORs). */
  all?: RegExp[][];
  /** Any of these packages (npm list or imports, dependencies included) is enough on its own. */
  packages?: string[];
  /** The row does not count when any of these matches the own code. */
  none?: RegExp[];
}

const POINTER = /\bonMouseMove\b|\bonPointerMove\b|["']mousemove["']|["']pointermove["']/;
const SCROLL_SOURCE = /\buseScroll\s*\(|\bscrollYProgress\b|\bscrollXProgress\b/;
/** A motion value applied as a position: `style={{ y: … }}`, or a translate value by name. Not a `{ x: 0 }` rect fallback. */
const POSITION_OUTPUT = /style=\{\{[^}]{0,400}?\b(?:x|y|translateX|translateY|backgroundPositionY)\b|\b(?:translateX|translateY|yPercent|xPercent)\b/;
const CANVAS_LOOP = /\brequestAnimationFrame\s*\(|\bsetInterval\s*\(|\bgsap\.ticker\b/;
const TEXT_CLIP = /\bbg-clip-text\b|background-clip\s*:\s*text|\bWebkitBackgroundClip\b|\bbackgroundClip\s*:\s*["']text/;
const THREE_IMPORT = /from\s+["'](?:three|@react-three\/[\w-]+|cobe|@splinetool\/[\w-]+)["']/;

/** Ordered by effect for reading; the output order is `SKETCH_EFFECT_IDS`. */
export const EFFECT_SIGNATURES: readonly EffectSignature[] = [
  {
    effect: "scroll-parallax",
    why: "scroll progress fed through useTransform into a position (motion)",
    all: [[SCROLL_SOURCE], [/\buseTransform\s*\(/], [POSITION_OUTPUT]],
    none: [/\buseVelocity\s*\(/],
  },
  {
    effect: "scroll-parallax",
    why: "GSAP ScrollTrigger with scrub moving an element",
    all: [[/\bScrollTrigger\b/], [/\bscrub\s*:/], [/\b(?:y|x|yPercent|xPercent|backgroundPosition)\s*:/]],
  },
  {
    effect: "scroll-parallax",
    why: "fixed background attachment (classic CSS parallax)",
    all: [[/\bbg-fixed\b/, /background-attachment\s*:\s*fixed/, /\bbackgroundAttachment\s*:\s*["']fixed/]],
  },
  { effect: "scroll-parallax", why: "parallax libraries", packages: ["react-scroll-parallax", "rellax", "simple-parallax-js"] },
  {
    effect: "pointer-parallax",
    why: "pointer position driving a tilt or 3D rotation",
    all: [[POINTER], [/\brotateX\b/, /\brotateY\b/, /\bperspective\s*\(/, /\btilt/i]],
    none: [/\bgetContext\s*\(/],
  },
  {
    effect: "pointer-parallax",
    why: "pointer position through motion values into a position",
    all: [[POINTER], [/\buseMotionValue\s*\(|\buseSpring\s*\(/], [/\buseTransform\s*\(/], [POSITION_OUTPUT]],
    none: [/\bgetContext\s*\(/],
  },
  { effect: "pointer-parallax", why: "tilt libraries", packages: ["react-parallax-tilt", "vanilla-tilt", "react-tilt"] },
  { effect: "scroll-reveal", why: "motion whileInView", all: [[/\bwhileInView\b/]] },
  {
    effect: "scroll-reveal",
    why: "in-view trigger with an entrance (hidden start state); a canvas pausing off screen is not one",
    all: [
      [/\buseInView\s*\(/, /\bIntersectionObserver\b/],
      [/\binitial\s*[=:]\s*[{"'][^}\n]*(?:opacity|hidden|[xy]\s*:)/, /\bopacity\s*:\s*0\b/, /["']hidden["']/, /\bopacity-0\b/, /\banimate-in\b/, /\bfade-in/],
    ],
    none: [/\bgetContext\s*\(/],
  },
  {
    effect: "scroll-reveal",
    why: "reveal wrappers used by the item",
    all: [[/<(?:BlurFade|Reveal|FadeIn|InView|AnimateOnScroll|ScrollReveal)\b/]],
  },
  { effect: "scroll-reveal", why: "scroll animation libraries", packages: ["aos", "react-intersection-observer-animation"] },
  {
    effect: "scroll-story",
    why: "sticky stage whose active step follows scroll progress; a menu that marks the section in view is not one",
    all: [
      [/\bsticky\b/, /position\s*:\s*["']?sticky/],
      [/\buseScroll\s*\(/, /\buseMotionValueEvent\s*\(/, /\bscrollYProgress\b/],
      [/\b(?:set)?(?:activeCard|activeIndex|activeStep|currentStep|activeChapter|activeSlide)\b/i],
    ],
  },
  { effect: "scroll-story", why: "scroll step libraries", packages: ["scrollama", "react-scrollama"] },
  { effect: "scroll-story", why: "GSAP pinning", all: [[/\bScrollTrigger\b/], [/\bpin\s*:\s*true\b|\bpinSpacing\b/]] },
  { effect: "scroll-story", why: "the scroll-story dossier component", all: [[/<ScrollStory\b|\buseScrollStory\s*\(/]] },
  {
    effect: "marquee",
    why: "marquee keyframes, classes or components",
    all: [[/\banimate-marquee/, /@keyframes\s+marquee/, /<(?:Marquee|InfiniteSlider)\b/, /\bexport\s+(?:function|const)\s+(?:Marquee|InfiniteSlider)\b/]],
  },
  {
    effect: "marquee",
    why: "text that runs with scroll velocity",
    all: [[/\buseVelocity\s*\(/], [/\bwrap\s*\(/, /\buseAnimationFrame\s*\(/]],
  },
  { effect: "marquee", why: "marquee libraries", packages: ["react-fast-marquee"] },
  {
    effect: "animated-text",
    why: "animated gradient or shine clipped to text",
    all: [[TEXT_CLIP], [/\banimate-[\w-]+/, /\banimation(?:Duration|Name)?\s*:/]],
  },
  {
    effect: "animated-text",
    why: "text split into words or letters that animate",
    all: [
      [/\.split\(\s*(?:""|''|" "|' '|``|\/\\s\+\/)\s*\)/, /Array\.from\(\s*(?:text|word|children|letters)\b/],
      [/\bmotion\.\w+/, /\buseAnimate\s*\(/, /\bstagger/i, /\bsetInterval\s*\(/, /\buseTransform\s*\(/],
    ],
  },
  {
    effect: "animated-text",
    why: "typing, rotating or scrambled text",
    all: [[/\btyp(?:ing|ewriter)/i, /\bWordRotate\b/, /\bTextAnimate\b/, /\bTextReveal\b/, /\bscramble/i, /\bHyperText\b/, /\bTextShimmer\b/, /\bSparklesText\b/]],
  },
  {
    effect: "animated-background",
    why: "a canvas drawn in an animation loop (particles, grids, shaders)",
    all: [[/<canvas\b/, /\bgetContext\s*\(/], [CANVAS_LOOP]],
    none: [THREE_IMPORT],
  },
  {
    effect: "animated-background",
    why: "named background effects",
    all: [[/\b(?:export\s+(?:const|function)\s+|<)(?:Particles|Meteors?|AnimatedBeam|BackgroundBeams\w*|AuroraBackground|RetroGrid|AnimatedGridPattern|FlickeringGrid|Ripple|WarpBackground|LightRays|ShootingStars|StarsBackground|Vortex|WavyBackground|BackgroundGradientAnimation)\b/]],
  },
  {
    effect: "animated-background",
    why: "animated background classes on a non-text layer",
    all: [[/\banimate-(?:aurora|meteor|grid|ripple|beam|gradient|background-position)\b/]],
    none: [TEXT_CLIP],
  },
  {
    effect: "hover-motion",
    why: "motion whileHover",
    all: [[/\bwhileHover\b/]],
  },
  {
    effect: "hover-motion",
    why: "hover transforms in Tailwind or CSS (not plain colour changes)",
    all: [[/(?:^|[\s"'`])(?:group-)?hover:(?:-?translate-[xy]-|scale-|-?rotate-|-?skew-)/, /:hover\s{0,20}\{[^}]{0,600}transform/]],
  },
  {
    effect: "hover-motion",
    why: "a glow or spotlight that follows the pointer",
    all: [[POINTER, /\bonMouseEnter\b/], [/radial-gradient\(/]],
    none: [/\bgetContext\s*\(/],
  },
  {
    effect: "count-up",
    why: "a formatted number written out as it animates, started when it comes into view",
    all: [
      [/\buseSpring\s*\(/, /\buseMotionValue\s*\(/, /\brequestAnimationFrame\s*\(/, /\banimate\s*\(/],
      [/\bIntl\.NumberFormat\b/, /\.toLocaleString\s*\(/],
      [/\.textContent\s*=/, /\bset(?:Count|Display|Value|Number|Current)\s*\(/],
      [/\buseInView\s*\(/, /\bIntersectionObserver\b/, /\bwhileInView\b/],
    ],
  },
  {
    effect: "count-up",
    why: "number ticker components",
    all: [[/\b(?:NumberTicker|CountUp|AnimatedNumber|SlidingNumber|NumberFlow)\b/]],
  },
  { effect: "count-up", why: "count-up libraries", packages: ["react-countup", "countup.js", "@number-flow/react"] },
  {
    effect: "page-transition",
    why: "AnimatePresence keyed on the route; a header that reads the path for its active link is not one",
    all: [
      [/\bAnimatePresence\b/],
      [/\busePathname\s*\(/, /\buseSelectedLayoutSegment\s*\(/],
      [/\bkey=\{\s*(?:pathname|path|segment|route|location\.pathname|router\.(?:pathname|asPath))\b/],
    ],
  },
  {
    effect: "page-transition",
    why: "view transitions between pages",
    all: [[/\bstartViewTransition\b/, /<ViewTransition\b/, /view-transition-name/]],
  },
  { effect: "page-transition", why: "view transition libraries", packages: ["next-view-transitions"] },
  {
    effect: "smooth-scroll",
    why: "Lenis or Locomotive smooth scrolling",
    all: [[/\bnew\s+Lenis\s*\(/, /\bReactLenis\b/, /\buseLenis\s*\(/, /\bLocomotiveScroll\b/]],
  },
  { effect: "smooth-scroll", why: "smooth scroll libraries", packages: ["lenis", "@studio-freight/lenis", "@studio-freight/react-lenis", "locomotive-scroll"] },
  {
    effect: "three-d",
    why: "three.js, react-three-fiber, cobe globes or Spline scenes",
    packages: ["three", "@react-three/fiber", "@react-three/drei", "cobe", "@splinetool/react-spline", "@splinetool/runtime"],
  },
];

/** `cobe@^0.6.4` → `cobe`; `@react-three/fiber@8` → `@react-three/fiber`. */
function packageName(spec: string): string {
  const trimmed = spec.trim();
  const at = trimmed.indexOf("@", trimmed.startsWith("@") ? 1 : 0);
  return at > 0 ? trimmed.slice(0, at) : trimmed;
}

function importedPackages(code: string): string[] {
  const names: string[] = [];
  for (const match of code.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"'./\n][^"'\n]{0,200})["']/g)) {
    const spec = match[1];
    const parts = spec.split("/");
    names.push(spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
  }
  return names;
}

/** Code beyond this length is not read: the patterns are for components, and reading time must stay bounded. */
const MAX_DETECT_CHARS = 300_000;

/** Block comments out, in one pass over the text; an unclosed `/*` is left as it is. */
function stripBlockComments(code: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = code.indexOf("/*", at);
    const close = open < 0 ? -1 : code.indexOf("*/", open + 2);
    if (close < 0) return out + code.slice(at);
    out += `${code.slice(at, open)} `;
    at = close + 2;
  }
}

/** Drops comments so a commented-out line never counts. Keeps `//` inside URLs. */
function stripComments(code: string): string {
  return stripBlockComments(code.slice(0, MAX_DETECT_CHARS)).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

function matches(signature: EffectSignature, code: string, packages: ReadonlySet<string>): boolean {
  if (signature.packages?.some((name) => packages.has(name))) return true;
  if (!signature.all?.length) return false;
  if (signature.none?.some((pattern) => pattern.test(code))) return false;
  return signature.all.every((group) => group.some((pattern) => pattern.test(code)));
}

/**
 * Effects in an item's own code, marked as found in the source: enabled, with
 * the effect's default strength. Deterministic and ordered by `SKETCH_EFFECT_IDS`.
 */
export function detectSourceEffects(
  source: Pick<LibraryItemSource, "files" | "dependencyFiles" | "npm">,
): SketchEffectState[] {
  const code = stripComments((source.files ?? []).map((file) => file.content ?? "").join("\n"));
  const packages = new Set<string>([
    ...(source.npm ?? []).map(packageName),
    ...importedPackages(code),
    ...(source.dependencyFiles ?? []).flatMap((file) => importedPackages(stripComments(file.content ?? ""))),
  ]);
  const found = new Set<SketchEffectId>();
  for (const signature of EFFECT_SIGNATURES) {
    if (!found.has(signature.effect) && matches(signature, code, packages)) found.add(signature.effect);
  }
  return SKETCH_EFFECT_IDS.filter((id) => found.has(id)).map((id) => ({ id, enabled: true, level: null, origin: "source" as const }));
}

/** Effects that are the whole point of an item, not a detail of a component. */
const PURE_EFFECTS = new Set<SketchEffectId>([
  "animated-background",
  "animated-text",
  "marquee",
  "count-up",
  "scroll-reveal",
  "page-transition",
  "smooth-scroll",
]);

const EFFECT_WORDS = new Set([
  "animate", "animated", "animation", "effect", "effects", "reveal", "fade", "blur", "particles", "beam", "beams",
  "aurora", "meteor", "meteors", "ripple", "shimmer", "shiny", "sparkles", "marquee", "ticker", "typing",
  "typewriter", "rotate", "scramble", "parallax", "tilt", "spotlight", "glow", "noise", "wave", "waves",
  "orbit", "orbiting", "confetti", "transition", "magnetic", "gradient", "background", "grid", "pattern",
]);

/** Things a visitor operates or reads as content; an item named for one is a component even when it moves. */
const CONTROL_WORDS = new Set([
  "button", "card", "cards", "form", "input", "nav", "navbar", "navigation", "menu", "dock", "table", "tabs",
  "carousel", "slider", "accordion", "select", "badge", "avatar", "list", "gallery", "toast", "tooltip",
  "popover", "globe", "map", "calendar", "checkbox", "progress",
]);

const SECTION_WORDS = new Set([
  "hero", "section", "sections", "features", "feature", "pricing", "footer", "header", "cta", "testimonials",
  "testimonial", "faq", "contact", "about", "team", "stats", "blog", "logos", "newsletter", "landing", "page",
  "showcase", "services", "steps", "timeline", "banner",
]);

// Not "lightbox": a lightbox gallery's grid is laid out on the page, only the enlarged view opens
// (K10 on #2281: as a modal, a gallery that never rendered read as "opens on demand", not missing).
const MODAL_WORDS = new Set(["dialog", "drawer", "sheet", "modal"]);

function nameWords(source: LibraryItemSource): string[] {
  return source.ref.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * A sensible part kind for a library item, from its type, name, paths and
 * code. Advisory: the caller's own kind is never overridden by it.
 */
export function suggestPartKind(source: LibraryItemSource): SketchPartKind {
  const type = (source.facts?.type ?? source.files?.[0]?.type ?? "").toLowerCase();
  const words = nameWords(source);
  const paths = (source.files ?? []).map((file) => file.path.toLowerCase());
  const code = (source.files ?? []).map((file) => file.content ?? "").join("\n");
  const block = type === "registry:block" || type === "registry:page" || paths.some((path) => /(?:^|\/)(?:blocks|sections)\//.test(path));

  const usesRecharts = (source.npm ?? []).some((name) => packageName(name) === "recharts") || /from\s+["']recharts["']/.test(code);
  if (words.includes("chart") || words.includes("charts") || paths.some((path) => /(?:^|\/)charts?\//.test(path))) return "chart";
  if (usesRecharts && !block) return "chart";

  if (words.some((word) => MODAL_WORDS.has(word))) return "modal";

  if (block || words.some((word) => SECTION_WORDS.has(word))) return "section";

  const effects = detectSourceEffects(source);
  const named = words.some((word) => EFFECT_WORDS.has(word));
  const control = words.some((word) => CONTROL_WORDS.has(word));
  if (!control && (named || effects.some((effect) => PURE_EFFECTS.has(effect.id)))) return "effect";
  return "component";
}
