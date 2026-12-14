// @vitest-environment node
/**
 * Leverans 4 §7 prov 7: the sketch receipt's static check. The fixture is the
 * acceptance sketch's plan against a built project written by hand: the
 * gallery's lightbox is a file no page imports (the night's paid build,
 * 2026-12-14), which the receipt must tell apart from a part used on its page.
 */
import { describe, expect, it } from "vitest";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { acceptanceFrozen, ACCEPTANCE_SKETCH } from "@/lib/builder/preparation/__fixtures__/sketch-acceptance";
import { planSketchBuild, sketchDossierResolver } from "@/lib/builder/preparation/sketch-build-plan";
import type { SketchBuildInput } from "@/lib/builder/preparation/to-create-request";
import { getAllDossiers, getDossierById } from "@/lib/gen/dossiers/registry";
import {
  buildSketchBuildReceipt,
  checkSketchFunctions,
  checkSketchParts,
  dossierComponentPaths,
} from "./sketch-parts";
import { readSketchBuildReceipt, sketchReceiptPart } from "./sketch-receipt";

const plan = planSketchBuild(acceptanceFrozen(), { dossierFor: sketchDossierResolver(getAllDossiers()) })!;
const build: SketchBuildInput = { preparation: plan.preparation, pinnedFiles: plan.pinnedFiles, expect: plan.expect, sourcesDigest: "d".repeat(64) };

const file = (path: string, content: string) => ({ path, content });

/** A built site: what the model might write for the acceptance sketch, with the faults the receipt must see. */
const BUILT = [
  file(SITE_EFFECTS_PATH, renderSiteEffectsModule(ACCEPTANCE_SKETCH)),
  file("app/layout.tsx", [
    'import { SiteHeader } from "@/components/site-header";',
    "export default function RootLayout({ children }: { children: React.ReactNode }) {",
    "  return <html><body><SiteHeader />{children}</body></html>;",
    "}",
  ].join("\n")),
  // p18 (search, site-wide) in the header the layout uses on every page.
  file("components/site-header.tsx", 'export function SiteHeader() { return <header><form data-sajtmaskin-part="p18" role="search" /></header>; }'),
  file("app/page.tsx", [
    'import { Offer } from "@/components/offer";',
    'import { BentoGrid } from "../components/bento-grid";',
    'import { LogoRow } from "@/components/logo-row";',
    'import { Stats } from "@/components/stats";',
    "// <div data-sajtmaskin-part=\"p12\" /> a commented-out marker never counts",
    "export default function Home() {",
    "  return (",
    "    <main>",
    '      <section data-sajtmaskin-part="p1" data-sajtmaskin-item="@shadcn/hero-01">Kafé Linnea</section>',
    "      <Offer />",
    "      <section data-sajtmaskin-part='p3'><BentoGrid /></section>",
    '      <section data-sajtmaskin-part={"p4"}><Stats /><LogoRow /></section>',
    "    </main>",
    "  );",
    "}",
  ].join("\n")),
  // p2: scroll-reveal gated and with reduced motion.
  file("components/offer.tsx", [
    '"use client";',
    'import { motion, useReducedMotion } from "motion/react";',
    'import { effectEnabled } from "@/lib/site-effects";',
    "export function Offer() {",
    "  const still = useReducedMotion();",
    '  const on = effectEnabled("p2", "scroll-reveal") && !still;',
    '  return <motion.section data-sajtmaskin-part="p2" data-sajtmaskin-effect="scroll-reveal" whileInView={on ? { opacity: 1 } : undefined}>Erbjudande</motion.section>;',
    "}",
  ].join("\n")),
  file("components/bento-grid.tsx", 'export function BentoGrid() { return <div data-sajtmaskin-part="p11" data-sajtmaskin-item="@magicui/bento-grid" />; }'),
  // p10: only the library item's marker, and the marquee runs without the gate.
  file("components/logo-row.tsx", 'export function LogoRow() { return <div data-sajtmaskin-item="@magicui/marquee" className="animate-marquee flex" />; }'),
  // p4's count-up gated with a dynamic part id: cannot be read statically.
  file("components/stats.tsx", [
    'import { effectEnabled } from "@/lib/site-effects";',
    'const PART = "p4";',
    'export function Stats() { return <p>{effectEnabled(PART, "count-up") ? "räknar" : "120"}</p>; }',
  ].join("\n")),
  // The lightbox: written, marked, and imported by no page.
  file("components/gallery-lightbox.tsx", '"use client";\nexport function GalleryLightbox() { return <div data-sajtmaskin-part="p14" role="dialog" />; }'),
  // /meny inside a route group, with p5; p6 (a /meny section) ended up on /kontakt.
  file("app/(site)/meny/page.tsx", 'export default function Meny() { return <main><section data-sajtmaskin-part="p5">Rätter</section></main>; }'),
  file("src/unused/old.tsx", 'export const x = <div data-sajtmaskin-part="p8" />;'),
  file("app/kontakt/page.tsx", [
    'import { Allergens } from "./allergens";',
    'export default function Kontakt() { return <main><section data-sajtmaskin-part="p7" /><Allergens /></main>; }',
  ].join("\n")),
  file("app/kontakt/allergens.tsx", 'export function Allergens() { return <section data-sajtmaskin-part="p6">Allergener</section>; }'),
];

const byId = <T extends { id: string }>(rows: T[]) => Object.fromEntries(rows.map((row) => [row.id, row]));

describe("checkSketchParts: parts", () => {
  const { parts } = checkSketchParts(BUILT, build.expect);
  const part = byId(parts);

  it("tells a part used on its page from a file no page imports (the lightbox)", () => {
    expect(part.p1).toMatchObject({ static: "marked", use: "on_page" });
    expect(part.p11).toMatchObject({ static: "marked", use: "on_page" }); // through a relative import
    expect(part.p14).toMatchObject({ static: "marked", use: "file_only", title: "Bildvisare" });
  });

  it("follows layouts, route groups, relative and @/ imports, and quote forms", () => {
    expect(part.p18).toMatchObject({ use: "on_page", route: "*" }); // site-wide, in the layout's header
    expect(part.p5).toMatchObject({ use: "on_page" }); // app/(site)/meny
    expect(part.p3).toMatchObject({ static: "marked", use: "on_page" }); // single quotes
    expect(part.p4).toMatchObject({ static: "marked", use: "on_page" }); // {"p4"}
    expect(part.p7).toMatchObject({ use: "on_page" });
  });

  it("says when a part is used on another page than the sketch's", () => {
    expect(part.p6).toMatchObject({ route: "/meny", use: "other_page" });
  });

  it("counts a library item's own marker when the part marker is missing", () => {
    expect(part.p10).toMatchObject({ static: "item_only", use: "on_page", item: "@magicui/marquee" });
  });

  it("reports a missing part, ignores a commented-out marker, and a file outside every page is file_only", () => {
    expect(part.p12).toMatchObject({ static: "unmarked", use: "missing" });
    expect(part.p13).toMatchObject({ static: "unmarked", use: "missing" });
    expect(part.p8).toMatchObject({ static: "marked", use: "file_only" });
  });

  it("keeps what the plan deferred as deferred, with the reason", () => {
    expect(part.p9).toMatchObject({ use: "deferred", deferredBecause: "later-page" });
    expect(part.p21).toMatchObject({ use: "deferred", deferredBecause: "connection" });
    expect(parts.map((row) => row.id)).toEqual(build.expect.parts.map((row) => row.id));
  });
});

describe("checkSketchParts: effects", () => {
  const { effects } = checkSketchParts(BUILT, build.expect);
  const effect = Object.fromEntries(effects.map((row) => [`${row.part}:${row.effect}`, row]));

  it("switchable: the literal gate, imported from lib/site-effects, with reduced motion", () => {
    expect(effect["p2:scroll-reveal"]).toMatchObject({ status: "switchable", reducedMotion: true, enabled: true });
  });

  it("ungated: the effect's code without the gate", () => {
    expect(effect["p10:marquee"]).toMatchObject({ status: "ungated" });
  });

  it("unverified: a dynamic gate; missing: nothing found", () => {
    expect(effect["p4:count-up"]).toMatchObject({ status: "unverified", enabled: false });
    expect(effect["p13:scroll-parallax"]).toMatchObject({ status: "missing" });
  });

  it("a gate that does not import lib/site-effects is not switchable by the switch", () => {
    const files = [...BUILT.filter((row) => row.path !== "components/offer.tsx"),
      file("components/offer.tsx", 'const effectEnabled = (a: string, b: string) => true;\nexport function Offer() { return <section data-sajtmaskin-part="p2">{effectEnabled("p2", "scroll-reveal") ? 1 : 0}</section>; }')];
    const row = checkSketchParts(files, build.expect).effects.find((item) => item.part === "p2");
    expect(row).toMatchObject({ status: "ungated", reducedMotion: false });
  });

  it("page transitions, smooth scroll and 3D are not switchable even behind a gate", () => {
    const expectWithThreeD: SketchBuildInput["expect"] = {
      parts: [{ ...build.expect.parts[0] }],
      effects: [{ part: "p1", effect: "three-d", enabled: true, dossierId: null, deferred: false }],
    };
    const files = [file("app/page.tsx", 'import { effectEnabled } from "@/lib/site-effects";\nimport { Canvas } from "@react-three/fiber";\nexport default function P() { return <div data-sajtmaskin-part="p1">{effectEnabled("p1", "three-d") && <Canvas />}</div>; }'),
      file(SITE_EFFECTS_PATH, "export const x = 1;")];
    expect(checkSketchParts(files, expectWithThreeD).effects[0].status).toBe("not_switchable");
  });
});

describe("checkSketchFunctions: clicked functions", () => {
  const lightbox = getDossierById("gallery-lightbox")!;

  it("a function whose component is a file no page imports is file_only, not used", () => {
    expect(dossierComponentPaths(lightbox)).toEqual(["components/gallery-lightbox.tsx"]);
    const rows = checkSketchFunctions(BUILT, [
      { id: lightbox.id, label: lightbox.label, componentPaths: dossierComponentPaths(lightbox) },
      { id: "logos", label: "Logotyper", componentPaths: ["components/logo-row.tsx"] },
      { id: "absent", label: "Saknas", componentPaths: ["components/absent.tsx"] },
      { id: "hook-only", label: "Bara en krok", componentPaths: [] },
    ]);
    expect(rows).toEqual([
      { id: "gallery-lightbox", label: lightbox.label, use: "file_only" },
      { id: "logos", label: "Logotyper", use: "used" },
      { id: "absent", label: "Saknas", use: "missing" },
    ]);
  });

  it("finds a component under src/ and with another extension", () => {
    const rows = checkSketchFunctions([
      file("src/app/page.tsx", 'import { GalleryLightbox } from "@/components/gallery-lightbox";\nexport default function P() { return <GalleryLightbox />; }'),
      file("src/components/gallery-lightbox.jsx", "export function GalleryLightbox() { return null; }"),
    ], [{ id: "gallery-lightbox", label: "Galleri", componentPaths: ["components/gallery-lightbox.tsx"] }]);
    expect(rows[0].use).toBe("used");
  });
});

describe("buildSketchBuildReceipt", () => {
  const pinned = [{ path: SITE_EFFECTS_PATH, digest: "e".repeat(64), restored: true }];

  it("carries the preparation, the pins and the sources' digest, and round-trips through the stored part", () => {
    const receipt = buildSketchBuildReceipt({ files: BUILT, build, pinned,
      functions: [{ id: "gallery-lightbox", label: "Bildgalleri", componentPaths: ["components/gallery-lightbox.tsx"] }] });
    expect(receipt).toMatchObject({ v: 1, checked: true, preparation: plan.preparation, pinned, sourcesDigest: "d".repeat(64) });
    expect(receipt.functions).toEqual([{ id: "gallery-lightbox", label: "Bildgalleri", use: "file_only" }]);
    const stored = JSON.parse(JSON.stringify([{ type: "text" }, sketchReceiptPart(receipt)]));
    expect(readSketchBuildReceipt(stored)).toEqual(receipt);
  });

  it("never throws: a broken input gives unverified rows, deferred kept, checked false", () => {
    const receipt = buildSketchBuildReceipt({ files: null as never, build,
      functions: [{ id: "gallery-lightbox", label: "Bildgalleri", componentPaths: ["components/gallery-lightbox.tsx"] }] });
    expect(receipt.checked).toBe(false);
    const part = byId(receipt.parts);
    expect(part.p1.use).toBe("unverified");
    expect(part.p9.use).toBe("deferred");
    expect(receipt.effects.every((row) => row.status === "unverified" || row.status === "deferred")).toBe(true);
    expect(receipt.functions).toEqual([{ id: "gallery-lightbox", label: "Bildgalleri", use: "unverified" }]);
    const failingCatalogue = buildSketchBuildReceipt({ files: BUILT, build, functions: () => { throw new Error("catalogue"); } });
    expect(failingCatalogue).toMatchObject({ checked: false, functions: [] });
    expect(byId(failingCatalogue.parts).p1.use).toBe("unverified");
    expect(() => buildSketchBuildReceipt(null as never)).not.toThrow();
    expect(buildSketchBuildReceipt(null as never)).toMatchObject({ checked: false, parts: [] });
  });

  it("a message without a receipt, or with a malformed one, reads as none", () => {
    expect(readSketchBuildReceipt(undefined)).toBeNull();
    expect(readSketchBuildReceipt([{ type: "sketch-build-receipt", v: 2 }])).toBeNull();
    expect(readSketchBuildReceipt([{ type: "plan" }])).toBeNull();
  });
});
