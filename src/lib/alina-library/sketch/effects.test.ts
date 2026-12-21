import { describe, expect, it } from "vitest";
import type { LibraryItemSource } from "../contract";
import { EFFECT_SIGNATURES, detectSourceEffects, suggestPartKind } from "./effects";
import { SKETCH_EFFECT_IDS, type SketchEffectId } from "./model";

function item(
  content: string,
  options: { name?: string; registry?: string; type?: string; path?: string; npm?: string[]; dependencyFiles?: LibraryItemSource["dependencyFiles"] } = {},
): LibraryItemSource {
  const name = options.name ?? "item";
  return {
    ref: { registry: options.registry ?? "@test", name },
    facts: {
      exists: true, type: options.type ?? "registry:ui", description: null, fileCount: 1, files: [options.path ?? `ui/${name}.tsx`],
      dependencies: options.npm ?? [], registryDependencies: [], license: null, sourceUrl: null, compatibility: "unknown", compatibilityReasons: [],
    },
    files: [{ path: options.path ?? `ui/${name}.tsx`, content, type: options.type ?? "registry:ui" }],
    dependencyFiles: options.dependencyFiles ?? [],
    npm: options.npm ?? [],
    warnings: [],
  };
}

const found = (source: LibraryItemSource) => detectSourceEffects(source).map((effect) => effect.id);

/** Small snippets shaped like real registry items (motion, magicui, aceternity, motion-primitives patterns). */
const CASES: Array<[string, string, SketchEffectId[], { npm?: string[] }?]> = [
  ["scroll-linked parallax (motion)", `
    const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });
    const translateFirst = useTransform(scrollYProgress, [0, 1], [0, -200]);
    return <motion.div style={{ y: translateFirst }}><img src={src} /></motion.div>;`, ["scroll-parallax"]],
  ["GSAP ScrollTrigger scrub", `
    gsap.registerPlugin(ScrollTrigger);
    gsap.to(layer.current, { yPercent: -30, ease: "none", scrollTrigger: { trigger: root.current, scrub: true } });`, ["scroll-parallax"]],
  ["fixed background", `<section className="bg-fixed bg-cover bg-center" style={{ backgroundImage: \`url(\${src})\` }} />`, ["scroll-parallax"]],
  ["pointer tilt", `
    const x = useMotionValue(0); const y = useMotionValue(0);
    const rotateX = useTransform(y, [-0.5, 0.5], [10, -10]);
    const handleMouseMove = (e) => { x.set(e.clientX / width - 0.5); };
    return <motion.div onMouseMove={handleMouseMove} style={{ transform: useMotionTemplate\`perspective(1000px) rotateX(\${rotateX}deg)\` }} />;`, ["pointer-parallax"]],
  ["pointer-driven layers", `
    const mx = useMotionValue(0); const sx = useSpring(mx);
    const shift = useTransform(sx, [0, 1], [-20, 20]);
    return <div onPointerMove={(e) => mx.set(e.clientX / innerWidth)}><motion.img style={{ x: shift }} /></div>;`, ["pointer-parallax"]],
  ["whileInView entrance", `<motion.div initial={{ opacity: 0, y: 24 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} />`, ["scroll-reveal"]],
  ["useInView blur fade", `
    const inView = useInView(ref, { once: true, margin: "-50px" });
    return <motion.div ref={ref} initial="hidden" animate={inView ? "visible" : "hidden"} variants={{ hidden: { opacity: 0 }, visible: { opacity: 1 } }} />;`, ["scroll-reveal"]],
  ["sticky scroll story", `
    const [activeCard, setActiveCard] = useState(0);
    const { scrollYProgress } = useScroll({ container: ref });
    useMotionValueEvent(scrollYProgress, "change", (latest) => setActiveCard(Math.round(latest * 3)));
    return <div className="sticky top-10 hidden lg:block">{content[activeCard].image}</div>;`, ["scroll-story"]],
  ["GSAP pinning", `ScrollTrigger.create({ trigger: stage.current, pin: true, end: "+=2000" });`, ["scroll-story"]],
  ["marquee keyframes", `<div className="flex shrink-0 animate-marquee gap-(--gap) group-hover:[animation-play-state:paused]">{children}</div>`, ["marquee"]],
  ["marquee component in a block", `import { Marquee } from "@/components/ui/marquee";\nexport function Logos() { return <Marquee pauseOnHover>{logos}</Marquee>; }`, ["marquee"]],
  ["scroll velocity text", `
    const velocity = useVelocity(scrollY); const x = useTransform(baseX, (v) => \`\${wrap(-20, -45, v)}%\`);
    useAnimationFrame((t, delta) => baseX.set(baseX.get() + delta));
    return <motion.div style={{ x }}>{children}</motion.div>;`, ["marquee"]],
  ["shiny text", `<span className="animate-shiny-text bg-clip-text bg-no-repeat [background-position:0_0]">{children}</span>`, ["animated-text"]],
  ["letters that animate", `
    const letters = text.split("");
    return letters.map((letter, i) => <motion.span key={i} variants={item} transition={{ delay: i * stagger }}>{letter}</motion.span>);`, ["animated-text"]],
  ["typing animation", `export function TypingAnimation({ children }) { const [shown, setShown] = useState(""); useEffect(() => { const id = setInterval(() => setShown(children.slice(0, ++i)), 50); return () => clearInterval(id); }, []); }`, ["animated-text"]],
  ["particles on a canvas", `
    const canvasRef = useRef<HTMLCanvasElement>(null);
    useEffect(() => { const ctx = canvasRef.current?.getContext("2d"); const loop = () => { draw(ctx); frame = requestAnimationFrame(loop); }; loop(); }, []);
    window.addEventListener("mousemove", onMove);
    return <canvas ref={canvasRef} />;`, ["animated-background"]],
  ["a shader canvas that pauses off screen: a background, not a reveal", `
    const ctx = canvas.getContext("webgl"); const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
    const frame = () => { if (visible) render(); requestAnimationFrame(frame); };
    return <canvas className={ready ? "opacity-100" : "opacity-0"} />;`, ["animated-background"]],
  ["named background effect", `export const Meteors = ({ number = 20 }) => meteors.map((m) => <span className="animate-meteor absolute" />);`, ["animated-background"]],
  ["animated beam", `export const AnimatedBeam = ({ containerRef, fromRef, toRef }) => <svg><motion.linearGradient animate={{ x1: ["10%", "110%"] }} /></svg>;`, ["animated-background"]],
  ["whileHover cards", `<motion.div whileHover={{ y: -6, scale: 1.02 }} className="rounded-xl border" />`, ["hover-motion"]],
  ["Tailwind hover lift", `<a className="transition-transform hover:-translate-y-1 hover:shadow-lg">Läs mer</a>`, ["hover-motion"]],
  ["pointer spotlight", `
    const mouseX = useMotionValue(-200);
    return <div onMouseMove={(e) => mouseX.set(e.clientX)}><motion.div style={{ background: useMotionTemplate\`radial-gradient(200px circle at \${mouseX}px 50%, #fff2, transparent)\` }} /></div>;`, ["hover-motion"]],
  ["number ticker", `
    const motionValue = useMotionValue(0); const spring = useSpring(motionValue, { damping: 60 });
    const isInView = useInView(ref, { once: true });
    useEffect(() => spring.on("change", (latest) => { ref.current.textContent = Intl.NumberFormat("sv-SE").format(latest.toFixed(0)); }), [spring]);`, ["count-up"]],
  ["page transition on the route", `
    const pathname = usePathname();
    return <AnimatePresence mode="wait"><motion.main key={pathname} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>{children}</motion.main></AnimatePresence>;`, ["page-transition"]],
  ["view transitions", `document.startViewTransition(() => router.push(href));`, ["page-transition"]],
  ["lenis smooth scroll", `import { ReactLenis } from "lenis/react";\nexport function Smooth({ children }) { return <ReactLenis root>{children}</ReactLenis>; }`, ["smooth-scroll"]],
  ["three.js scene", `import { Canvas } from "@react-three/fiber";\nexport function Scene() { return <Canvas><mesh /></Canvas>; }`, ["three-d"]],
  ["cobe globe (not a canvas background)", `
    import createGlobe from "cobe";
    useEffect(() => { const globe = createGlobe(canvasRef.current, { onRender: (state) => { phi += 0.005; } }); }, []);
    return <canvas ref={canvasRef} onPointerDown={start} />;`, ["three-d"]],
];

/** Code that must NOT be marked. */
const NEGATIVES: Array<[string, string]> = [
  ["plain hover colours", `<a className="transition-colors hover:bg-muted hover:text-foreground">Om oss</a><button className="hover:underline" />`],
  ["scroll progress bar (scroll-linked, but no movement of content)", `const { scrollYProgress } = useScroll();\nreturn <motion.div className="fixed inset-x-0 top-0 h-px origin-left" style={{ scaleX: scrollYProgress }} />;`],
  ["dock magnification (pointer + rect fallback, no position output)", `
    const mouseX = useMotionValue(Infinity);
    const distance = useTransform(mouseX, (val) => { const bounds = ref.current?.getBoundingClientRect() ?? { x: 0, width: 0 }; return val - bounds.x - bounds.width / 2; });
    return <motion.div onMouseMove={(e) => mouseX.set(e.pageX)} style={{ width: useTransform(distance, [-150, 0, 150], [40, 60, 40]) }} />;`],
  ["a commented-out effect", `// <motion.div whileHover={{ scale: 1.1 }} />\n/* useScroll(); useTransform(); style={{ y }} */\nexport const Card = () => <div className="rounded-lg border" />;`],
  ["useInView without an entrance", `const inView = useInView(ref); useEffect(() => { if (inView) track("seen"); }, [inView]);`],
  ["a header with a mobile menu and an active link (reads the path, no page transition)", `
    const pathname = usePathname();
    return <header><a aria-current={pathname === "/" ? "page" : undefined} href="/">Start</a>
      <AnimatePresence>{open && <motion.nav key="menu" exit={{ height: 0 }} />}</AnimatePresence></header>;`],
  ["a sticky menu that marks the section in view (no scroll story)", `
    const [activeSection, setActiveSection] = useState("start");
    useEffect(() => { const observer = new IntersectionObserver((entries) => entries.forEach((entry) => entry.isIntersecting && setActiveSection(entry.target.id))); }, []);
    return <nav className="sticky top-0">{links.map((link) => <a data-active={link.id === activeSection} href={"#" + link.id} />)}</nav>;`],
];

describe("detectSourceEffects", () => {
  it.each(CASES)("%s", (_name, code, expected, options) => {
    expect(found(item(code, options))).toEqual(expected);
  });

  it.each(NEGATIVES)("does not mark %s", (_name, code) => {
    expect(found(item(code))).toEqual([]);
  });

  it("marks effects as found in the source: on, default strength, ordered by the effect list", () => {
    const effects = detectSourceEffects(item(`
      <motion.div whileHover={{ scale: 1.05 }} initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} />
      <div className="animate-marquee" />`));
    expect(effects).toEqual([
      { id: "scroll-reveal", enabled: true, level: null, origin: "source" },
      { id: "marquee", enabled: true, level: null, origin: "source" },
      { id: "hover-motion", enabled: true, level: null, origin: "source" },
    ]);
  });

  it("reads packages from the npm list and from imports in dependency files, but code only from the item's own files", () => {
    expect(found(item("export const Shell = ({ children }) => children;", { npm: ["lenis@^1.1.0", "@react-three/fiber@8"] })))
      .toEqual(["smooth-scroll", "three-d"]);
    const withDependency = item("export const Block = () => <Scene />;", {
      dependencyFiles: [
        { item: "@test/scene", path: "ui/scene.tsx", content: `import * as THREE from "three";\n<motion.div whileHover={{ y: -4 }} />` },
      ],
    });
    expect(found(withDependency)).toEqual(["three-d"]);
  });

  it("reads the code after a block comment that is never closed, and nothing beyond its length limit", () => {
    expect(found(item(`/* a note without an end\n<motion.div whileHover={{ scale: 1.1 }} />`))).toEqual(["hover-motion"]);
    const padding = "const filler = 1;\n".repeat(20_000);
    expect(found(item(`${padding}<motion.div whileHover={{ scale: 1.1 }} />`))).toEqual([]);
  });

  it("keeps every signature tied to a known effect and gives it something to match", () => {
    for (const signature of EFFECT_SIGNATURES) {
      expect(SKETCH_EFFECT_IDS).toContain(signature.effect);
      expect(Boolean(signature.all?.length || signature.packages?.length)).toBe(true);
      expect(signature.why.length).toBeGreaterThan(5);
    }
  });
});

describe("suggestPartKind", () => {
  it.each([
    ["a chart by name", item("export function Chart() {}", { name: "chart-area-default", type: "registry:block" }), "chart"],
    ["a recharts component", item(`import { AreaChart } from "recharts";`, { name: "sales-overview" }), "chart"],
    ["a dialog", item("export function Dialog() {}", { name: "dialog" }), "modal"],
    ["a drawer", item("export function FamilyDrawer() {}", { name: "family-drawer" }), "modal"],
    // K10 on #2281: the grid is on the page, only the enlarged view opens.
    ["a lightbox gallery", item("export function GalleryLightbox() {}", { name: "gallery-lightbox" }), "component"],
    ["a lightbox gallery block", item("export default function Gallery() {}", { name: "lightbox-gallery-02", type: "registry:block" }), "section"],
    ["a block", item("export default function Page() {}", { name: "login-03", type: "registry:block" }), "section"],
    ["a dashboard block that uses recharts", item(`import { AreaChart } from "recharts";`, { name: "dashboard-01", type: "registry:block" }), "section"],
    ["a hero by name", item("<section />", { name: "hero-parallax" }), "section"],
    ["a marquee", item(`<div className="animate-marquee" />`, { name: "marquee" }), "effect"],
    ["a background effect", item(`export const Meteors = () => null;`, { name: "meteors" }), "effect"],
    ["a text effect", item(`<span className="animate-shiny-text bg-clip-text" />`, { name: "animated-shiny-text" }), "effect"],
    ["a button with an effect", item(`<button className="animate-shimmer" />`, { name: "shimmer-button" }), "component"],
    ["a card with a hover glow", item(`<div onMouseMove={m} style={{ background: "radial-gradient(#fff, #000)" }} />`, { name: "magic-card" }), "component"],
    ["a plain component", item("export function Badge() {}", { name: "status-badge" }), "component"],
  ])("%s", (_name, source, kind) => {
    expect(suggestPartKind(source)).toBe(kind);
  });
});
