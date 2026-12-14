/**
 * The acceptance sketch (Leverans 4 §7, prov 1): 4 pages, 9 sections,
 * 3 components, 7 soft functions (one without a dossier), 4 effects and
 * 1 hard connection. Built through the sketch's own operations, so it keeps
 * every rule of the workbench. Test-only.
 *
 * The gallery's lightbox (`gallery-lightbox`) sits inside the gallery section
 * on purpose: in the night's paid build (2026-12-14) a clicked lightbox was
 * installed as a file but used on no page, and the verifier passed it. The
 * plan names the page and section it must be used on.
 */
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import type { FrozenPreparation, PreparationBasisV1 } from "../types";

export const ACCEPTANCE_SKETCH = buildSketch([
  { op: "add_route", path: "/meny", title: "Meny" },
  { op: "add_route", path: "/kontakt", title: "Kontakt" },
  { op: "add_route", path: "/om-oss", title: "Om oss" },
  // Start page: 4 sections
  { op: "add_part", kind: "section", title: "Hero", slot: "start", source: { registry: "@shadcn", name: "hero-01" } }, // p1
  { op: "add_part", kind: "section", title: "Erbjudande" }, // p2
  { op: "add_part", kind: "section", title: "Galleri" }, // p3
  { op: "add_part", kind: "section", title: "Omdömen" }, // p4
  // /meny: 2 sections
  { op: "add_part", kind: "section", title: "Rätter", route: "/meny" }, // p5
  { op: "add_part", kind: "section", title: "Allergener", route: "/meny" }, // p6
  // /kontakt: 2 sections
  { op: "add_part", kind: "section", title: "Kontaktformulär", route: "/kontakt", slot: "kontakt" }, // p7
  { op: "add_part", kind: "section", title: "Hitta hit", route: "/kontakt" }, // p8
  // /om-oss: 1 section (over the page limit)
  { op: "add_part", kind: "section", title: "Vårt team", route: "/om-oss", note: "Fyra personer med bild." }, // p9
  // 3 components
  { op: "add_part", kind: "component", title: "Logotyper", parentId: "p4", source: { registry: "@magicui", name: "marquee" }, effects: [{ id: "marquee", origin: "source" }] }, // p10
  { op: "add_part", kind: "component", title: "Bildrutnät", parentId: "p3", source: { registry: "@magicui", name: "bento-grid" } }, // p11
  { op: "add_part", kind: "component", title: "Karta", parentId: "p8" }, // p12
  // 4 effects: scroll-reveal and count-up put on sections, parallax as its own part, marquee in the logo row's code
  { op: "set_effect", partId: "p2", effect: "scroll-reveal", enabled: true },
  { op: "set_effect", partId: "p4", effect: "count-up", enabled: false },
  { op: "add_part", kind: "effect", title: "Parallax", parentId: "p1", effects: [{ id: "scroll-parallax", level: 0.4 }] }, // p13
  // 7 soft functions: 6 with a catalogue dossier, 1 an effect capability built from the text (no invented ids)
  { op: "add_part", kind: "capability", title: "Bildvisare", capabilityId: "gallery-lightbox", parentId: "p3" }, // p14
  { op: "add_part", kind: "capability", title: "Karusell", capabilityId: "carousel", parentId: "p4" }, // p15
  { op: "add_part", kind: "capability", title: "Karta på sidan", capabilityId: "map-display", parentId: "p8" }, // p16
  { op: "add_part", kind: "capability", title: "Djup vid muspekaren", capabilityId: "pointer-parallax", parentId: "p7" }, // p17
  { op: "add_part", kind: "capability", title: "Sök", capabilityId: "site-search" }, // p18
  { op: "add_part", kind: "capability", title: "Kakor", capabilityId: "cookie-consent" }, // p19
  { op: "add_part", kind: "capability", title: "Ljust och mörkt", capabilityId: "theme-toggle" }, // p20
  // 1 hard connection
  { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true }, // p21
  { op: "set_tokens", tokens: { mode: "dark", primary: "#0f766e", radius: "lg", fontHeading: "Playfair Display" } },
], "Kafé Linnea");

export const ACCEPTANCE_DIGEST = "a".repeat(64);

export function acceptanceBasis(overrides: Partial<PreparationBasisV1> = {}): PreparationBasisV1 {
  return {
    version: 1,
    entry: "lab",
    prompt: "Kafé Linnea i Lund: frukost, lunch och fika.",
    choices: { ...DEFAULT_INIT_BUILD_CHOICES, buildTarget: "website", siteType: "landing" },
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals: [], tone: null, include: [], exclude: [] },
    suggestions: [],
    factSuggestions: { registerAddress: null },
    sketch: ACCEPTANCE_SKETCH,
    ...overrides,
  };
}

export function acceptanceFrozen(overrides: Partial<PreparationBasisV1> = {}): FrozenPreparation {
  return {
    id: `prep:${"b".repeat(64)}`,
    revision: 4,
    digest: ACCEPTANCE_DIGEST,
    confirmationDigest: "c".repeat(64),
    basis: acceptanceBasis(overrides),
    facts: { business: null, lastSetAt: null },
    capacity: { transport: "init-choices", items: [], digest: "d".repeat(64) },
    confirmedAt: "2026-12-14T10:00:00.000Z",
  };
}
