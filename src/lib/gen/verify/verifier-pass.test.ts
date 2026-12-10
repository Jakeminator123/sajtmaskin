import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyVerifierSeverityMapping,
  checkMotionReduceTrap,
  checkNavigationPlaceholderActions,
  checkR3FClientBoundary,
  checkUnconfirmedContactFacts,
  UNCONFIRMED_CONTACT_FACT_FINDING_ID,
  checkUndefinedJsxSymbols,
  checkUseReducedMotionStub,
  applyFirstPassLlmAvailability,
  didVerifierLlmComplete,
  VERIFIER_LLM_UNAVAILABLE_FINDING_ID,
  verifierLlmUnavailableFinding,
  extractFilePathsFromVerifierFindings,
  formatVerifierFindingsAsFixerErrors,
  parseImportRepairRefsFromFinding,
  promoteForcedBlockingFindings,
  resolveVerifierProviderOptions,
  suppressTier3StrippedImportFindings,
  suppressValidInPageAnchorNavigationFindings,
  buildVerifierSystemPrompt,
} from "./verifier-pass";

// A prompt cannot be unit-tested for model behaviour. What can be pinned is
// that the review is told about the stage at all, and only in the stage where
// demo flows are the contract.
describe("buildVerifierSystemPrompt", () => {
  it.each([undefined, null, "design"])(
    "tells a design-stage review (%s) that labelled demo flows are expected",
    (stage) => {
      const prompt = buildVerifierSystemPrompt(stage);
      expect(prompt).toContain("Stage: DESIGN PREVIEW");
      expect(prompt).toContain("data-demo-only");
      // Real defects stay reportable in the same breath.
      expect(prompt).toContain("links whose target does not exist");
      expect(prompt).toContain("navigation-placeholder-actions");
    },
  );

  it("keeps the integration-stage review strict", () => {
    const prompt = buildVerifierSystemPrompt("integrations");
    expect(prompt).not.toContain("DESIGN PREVIEW");
    expect(prompt).not.toContain("data-demo-only");
    expect(prompt).toContain("navigation-placeholder-actions");
    expect(prompt).toContain("footer-dead-links");
  });
});

describe("promoteForcedBlockingFindings", () => {
  // F2 init has no server-verify backstop: a build-breaking finding the LLM
  // mis-buckets as `quality` never reaches `verifierBlockingFindings` and the
  // F2 gate (`isBuildBreakingFinding`) never sees it. The import-collision id
  // class must therefore be force-promoted (prod incident 2026-07-09 follow-up).
  it("promotes import-name-collision from quality to blocking", () => {
    const result = promoteForcedBlockingFindings({
      blocking: [],
      quality: [
        {
          id: "import-name-collision",
          detail:
            "app/api/assistant/route.ts imports Uint8Array from @/components/uint8-array but uses the global Uint8Array.",
        },
        { id: "design-quality", detail: "low contrast on the hero" },
      ],
    });
    expect(result.blocking).toEqual([
      expect.objectContaining({ id: "import-name-collision" }),
    ]);
    expect(result.quality).toEqual([
      expect.objectContaining({ id: "design-quality" }),
    ]);
  });

  it("promotes build-*-import ids from quality to blocking", () => {
    const result = promoteForcedBlockingFindings({
      blocking: [],
      quality: [
        { id: "build-invalid-import", detail: "openai() used with no import" },
        { id: "build-missing-import", detail: "no import for openai" },
      ],
    });
    expect(result.blocking).toHaveLength(2);
    expect(result.quality).toEqual([]);
  });

  it("still promotes the product-quality FORCE_BLOCKING_IDS and leaves other quality findings alone", () => {
    const result = promoteForcedBlockingFindings({
      blocking: [{ id: "undefined-jsx-symbol", detail: "x" }],
      quality: [
        { id: "navigation-placeholder-actions", detail: "hero CTA href is empty" },
        { id: "design-quality", detail: "spacing is uneven" },
      ],
    });
    expect(result.blocking).toEqual([
      expect.objectContaining({ id: "undefined-jsx-symbol" }),
      expect.objectContaining({ id: "navigation-placeholder-actions" }),
    ]);
    expect(result.quality).toEqual([
      expect.objectContaining({ id: "design-quality" }),
    ]);
  });
});

describe("applyVerifierSeverityMapping (SM-036)", () => {
  const nullPayload = {
    id: "newsletter-invalid-payload-runtime",
    detail:
      "app/api/newsletter-subscribe/route.ts POST: `payload.email` dereferences `null` when the valid JSON body is `null`, causing a 500 response.",
  };
  const unregisteredMember = {
    id: "newsletter-false-success",
    detail:
      "app/api/newsletter-subscribe/route.ts POST Mailchimp response handling: existing `unsubscribed` or `transactional` members can be reported as successfully subscribed without changing their status.",
  };
  const realBlocker = {
    id: "undefined-jsx-symbol",
    detail: "app/page.tsx: `<Link />` is used but `Link` is neither imported nor declared.",
  };

  it("moves the two prod edge-case id classes from blocking to quality", () => {
    const result = applyVerifierSeverityMapping({
      blocking: [nullPayload, unregisteredMember],
      quality: [],
    });
    expect(result.blocking).toEqual([]);
    expect(result.quality).toEqual([
      expect.objectContaining({ id: "newsletter-invalid-payload-runtime" }),
      expect.objectContaining({ id: "newsletter-false-success" }),
    ]);
  });

  it("keeps a real build-breaking finding blocking", () => {
    const result = applyVerifierSeverityMapping({
      blocking: [realBlocker, nullPayload],
      quality: [],
    });
    expect(result.blocking).toEqual([expect.objectContaining({ id: "undefined-jsx-symbol" })]);
    expect(result.quality).toEqual([
      expect.objectContaining({ id: "newsletter-invalid-payload-runtime" }),
    ]);
  });

  it("does not fail-open a FORCE_BLOCKING id even if it matches an advisory class", () => {
    const result = applyVerifierSeverityMapping({
      blocking: [],
      quality: [
        { id: "navigation-placeholder-actions", detail: "hero CTA href is empty" },
        { id: "import-name-collision", detail: "Uint8Array collision" },
      ],
    });
    expect(result.blocking.map((finding) => finding.id)).toEqual([
      "navigation-placeholder-actions",
      "import-name-collision",
    ]);
    expect(result.quality).toEqual([]);
  });

  it("does not fail-open unrelated ids that share an advisory substring", () => {
    const result = applyVerifierSeverityMapping({
      blocking: [
        { id: "payment-false-success", detail: "checkout reports paid on a failed charge" },
        {
          id: "webhook-invalid-payload-runtime",
          detail: "webhook handler crashes on a malformed body",
        },
        { id: "checkout-null-payload", detail: "checkout route dereferences a null body" },
      ],
      quality: [],
    });
    expect(result.blocking.map((finding) => finding.id)).toEqual([
      "payment-false-success",
      "webhook-invalid-payload-runtime",
      "checkout-null-payload",
    ]);
    expect(result.quality).toEqual([]);
  });
});

const TRAP_CLASS = `motion-reduce` + `:hidden`;

describe("checkMotionReduceTrap", () => {
  it("verifier flags motion-reduce:hidden on Canvas", () => {
    const findings = checkMotionReduceTrap([
      {
        path: "components/Scene.tsx",
        content: [
          'import { Canvas } from "@react-three/fiber";',
          "export function Scene() {",
          `  return <Canvas className="${TRAP_CLASS} h-screen w-full"><mesh /></Canvas>;`,
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("motion-reduce-canvas-trap");
    expect(findings[0]?.detail).toContain("motion-reduce trap");
    expect(findings[0]?.detail).toContain("components/Scene.tsx");
  });

  it("accepts Canvas when a motion-safe: counterpart class is present", () => {
    const findings = checkMotionReduceTrap([
      {
        path: "components/Scene.tsx",
        content:
          `<Canvas className="${TRAP_CLASS} motion-safe:block h-screen"><mesh /></Canvas>`,
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("flags fixed full-screen overlays that hide under reduced motion", () => {
    const findings = checkMotionReduceTrap([
      {
        path: "components/Background.tsx",
        content:
          `<div className="fixed inset-0 pointer-events-none ${TRAP_CLASS}">` +
          `<Canvas /></div>`,
      },
    ]);
    expect(findings.some((f) => f.id === "motion-reduce-overlay-trap")).toBe(true);
  });

  it("ignores files without the trap class", () => {
    const findings = checkMotionReduceTrap([
      { path: "components/Hero.tsx", content: '<Canvas className="h-screen" />' },
      { path: "lib/util.ts", content: "export const x = 1;" },
    ]);
    expect(findings).toEqual([]);
  });

  it("ignores non-tsx/jsx files even when the literal substring appears", () => {
    const findings = checkMotionReduceTrap([
      { path: "app/globals.css", content: `.bad { /* ${TRAP_CLASS} */ }` },
    ]);
    expect(findings).toEqual([]);
  });
});

describe("checkUseReducedMotionStub", () => {
  it("flags a useReducedMotion hook whose body is `return {}` (autofix stub shape)", () => {
    const findings = checkUseReducedMotionStub([
      {
        path: "hooks/use-reduced-motion.tsx",
        content: [
          "export function useReducedMotion(..._args: unknown[]) {",
          "  return {};",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("use-reduced-motion-stub");
    expect(findings[0]?.detail).toContain("hooks/use-reduced-motion.tsx");
    expect(findings[0]?.detail).toContain("truthy");
  });

  it("flags a useReducedMotion stub whose body is `return null`", () => {
    const findings = checkUseReducedMotionStub([
      {
        path: "hooks/use-reduced-motion.ts",
        content: "export function useReducedMotion(): null { return null; }",
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("use-reduced-motion-stub");
  });

  it("accepts the canonical baseline matchMedia hook", () => {
    const findings = checkUseReducedMotionStub([
      {
        path: "hooks/use-reduced-motion.ts",
        content: [
          '"use client";',
          'import { useEffect, useState } from "react";',
          'const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";',
          "export function useReducedMotion(): boolean {",
          "  const [reduced, setReduced] = useState(false);",
          "  useEffect(() => {",
          '    if (typeof window === "undefined") return;',
          "    const query = window.matchMedia(REDUCED_MOTION_QUERY);",
          "    setReduced(query.matches);",
          "  }, []);",
          "  return reduced;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("accepts a framer-motion re-export wrapper", () => {
    const findings = checkUseReducedMotionStub([
      {
        path: "hooks/use-reduced-motion.tsx",
        content: [
          'import { useReducedMotion as useFramerReducedMotion } from "framer-motion";',
          "export function useReducedMotion() {",
          "  return useFramerReducedMotion();",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("ignores files that do not mention useReducedMotion", () => {
    const findings = checkUseReducedMotionStub([
      { path: "components/header.tsx", content: "export function Header() { return null; }" },
    ]);
    expect(findings).toEqual([]);
  });
});

describe("checkR3FClientBoundary", () => {
  it("flags React Three Fiber Canvas in files without use client", () => {
    const findings = checkR3FClientBoundary([
      {
        path: "components/scene.tsx",
        content: [
          'import { Canvas } from "@react-three/fiber";',
          "export function Scene() {",
          "  return <Canvas><mesh /></Canvas>;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("r3f-client-boundary");
    expect(findings[0]?.detail).toContain("components/scene.tsx");
  });

  it("accepts R3F Canvas in client components", () => {
    const findings = checkR3FClientBoundary([
      {
        path: "components/scene.tsx",
        content: [
          '"use client";',
          'import { Canvas } from "@react-three/fiber";',
          "export function Scene() {",
          "  return <Canvas><mesh /></Canvas>;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });
});

describe("checkUndefinedJsxSymbols", () => {
  it("flags a capitalised JSX tag that is neither imported nor declared (Cuboid regression)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import { Canvas } from "@react-three/fiber";',
          "export default function Page() {",
          "  return (",
          "    <Canvas>",
          "      <Cuboid args={[1, 1, 1]} />",
          "    </Canvas>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("undefined-jsx-symbol");
    expect(findings[0]?.detail).toContain("app/page.tsx");
    expect(findings[0]?.detail).toContain("<Cuboid");
  });

  it("does NOT flag DOM interfaces used as type-generic arguments (prod cc10e7de v1/v5/v8)", () => {
    // The exact prod pattern that failed three versions: a correct
    // `FormEvent<HTMLFormElement>` type annotation — no JSX misuse anywhere.
    // The scan previously matched `<HTMLFormElement>` inside the generic and
    // emitted an unfixable `undefined-jsx-symbol` blocker.
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/contact-form.tsx",
        content: [
          '"use client";',
          'import type { FormEvent } from "react";',
          "export function ContactForm() {",
          "  async function handleSubmit(event: FormEvent<HTMLFormElement>) {",
          "    event.preventDefault();",
          "  }",
          "  return <form onSubmit={handleSubmit}><input name='email' /></form>;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("does NOT flag capitalised names in other type-generic positions", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/widget.tsx",
        content: [
          'import type { ChangeEvent } from "react";',
          "export async function helper(): Promise<Response> {",
          '  return fetch("/api");',
          "}",
          "export function Widget() {",
          "  const onChange = (e: ChangeEvent<HTMLInputElement>) => e.target.value;",
          "  return <input onChange={onChange} />;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("still flags REAL DOM-interface JSX misuse (belt-and-suspenders behind dom-builtin-jsx-fixer)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/broken.tsx",
        content: [
          "export function Broken() {",
          "  return <HTMLFormElement onSubmit={() => {}}><input /></HTMLFormElement>;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("undefined-jsx-symbol");
    expect(findings[0]?.detail).toContain("<form>");
  });

  it("gives a precise lowercase-tag hint for DOM-interface tags (no react-three noise)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/contact-form.tsx",
        content: [
          "export default function ContactForm() {",
          "  return (",
          "    <HTMLFormElement onSubmit={() => {}}>",
          "      <input name='email' />",
          "    </HTMLFormElement>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain("<form>");
    expect(findings[0]?.detail).toContain("DOM interface");
    // The misleading react-three hint must NOT appear for a plain DOM tag.
    expect(findings[0]?.detail.toLowerCase()).not.toContain("boxgeometry");
    expect(findings[0]?.detail).not.toContain("@react-three/drei");
  });

  it("omits the react-three hint for undefined symbols in non-R3F files", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: ["export default function Page() {", "  return <FancyWidget />;", "}"].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain("<FancyWidget");
    expect(findings[0]?.detail.toLowerCase()).not.toContain("boxgeometry");
    expect(findings[0]?.detail).not.toContain("@react-three/drei");
  });

  it("keeps the react-three hint for a mesh-only R3F child (parent owns Canvas)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/scene-content.tsx",
        content: [
          "export default function SceneContent() {",
          "  return (",
          "    <group>",
          "      <mesh>",
          "        <Cuboid args={[1, 1, 1]} />",
          "        <meshStandardMaterial color='hotpink' />",
          "      </mesh>",
          "    </group>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain("<Cuboid");
    // No `<Canvas>` and no @react-three import in THIS file, but the R3F
    // intrinsics (<group>/<mesh>/<meshStandardMaterial>) still qualify it.
    expect(findings[0]?.detail).toContain("@react-three/drei");
  });

  it("keeps the react-three hint for undefined symbols in files that actually use R3F", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/scene.tsx",
        content: [
          'import { Canvas } from "@react-three/fiber";',
          "export default function Scene() {",
          "  return (",
          "    <Canvas>",
          "      <Cuboid args={[1, 1, 1]} />",
          "    </Canvas>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain("@react-three/drei");
  });

  it("accepts components that are imported via named / default / namespace imports", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import React from "react";',
          'import Hero from "@/components/hero";',
          'import { Canvas } from "@react-three/fiber";',
          'import { Box as DreiBox } from "@react-three/drei";',
          'import * as Icons from "lucide-react";',
          "export default function Page() {",
          "  return (",
          "    <>",
          "      <Hero />",
          "      <Canvas>",
          "        <DreiBox />",
          "      </Canvas>",
          "      <Icons.Rocket />",
          "    </>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("accepts components declared inside the file (function, const, class)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          "function LocalHero() { return <h1>hi</h1>; }",
          "const LocalBadge = () => <span>new</span>;",
          "class LocalCard extends React.Component { render() { return <div />; } }",
          "export default function Page() {",
          "  return (",
          "    <main>",
          "      <LocalHero />",
          "      <LocalBadge />",
          "      <LocalCard />",
          "    </main>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("accepts components introduced via array destructuring (useState / tuple returns)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import { useState } from "react";',
          'import InitialCard from "@/components/initial-card";',
          "export default function Page() {",
          "  const [Card, setCard] = useState(InitialCard);",
          "  return <Card />;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("handles array destructuring with holes, defaults, and rest elements", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import DefaultCard from "@/components/default-card";',
          "export default function Page() {",
          "  const [, Second = DefaultCard, ...Rest] = [null, DefaultCard];",
          "  return (",
          "    <>",
          "      <Second />",
          "      <Rest />",
          "    </>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  // Prod 2026-08-13 Offertlyftet chat 759ad7e2: scaffold `stats-card.tsx`
  // binds the glyph via `function StatsCard({ icon: Icon }: Props)` and
  // renders `<Icon />`. Alias collection covered `const { icon: Icon } =`
  // but not function-parameter destructure, so F2 flagged a false
  // `undefined-jsx-symbol` blocker.
  it("does NOT flag a JSX tag bound via function-parameter object destructure alias (scaffold StatsCard)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/stats-card.tsx",
        content: [
          "type Props = { icon: React.ComponentType<{ className?: string }> };",
          "export function StatsCard({ icon: Icon }: Props) {",
          '  return <Icon className="h-4 w-4" />;',
          "}",
        ].join("\n"),
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("does NOT flag a JSX tag bound via arrow-function parameter object destructure alias", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/stats-card.tsx",
        content: [
          "type Props = { icon: React.ComponentType<{ className?: string }> };",
          'const StatsCard = ({ icon: Icon }: Props) => <Icon className="h-4 w-4" />;',
        ].join("\n"),
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("still flags a genuinely undeclared JSX tag next to a param-destructure alias", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/stats-card.tsx",
        content: [
          "type Props = { icon: React.ComponentType<{ className?: string }> };",
          "export function StatsCard({ icon: Icon }: Props) {",
          "  return (",
          "    <div>",
          "      <Icon />",
          "      <Foo />",
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("undefined-jsx-symbol");
    expect(findings[0]?.detail).toContain("<Foo");
  });

  // Nested object patterns used to abort the whole destructure body, so a
  // sibling alias (`icon: Icon` next to `nested: { x }`) was never registered.
  it("registers a top-level param-destructure alias beside a nested sibling", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/stats-card.tsx",
        content: [
          "type Props = { icon: React.ComponentType<{ className?: string }>; nested: { x: number } };",
          "export function StatsCard({ icon: Icon, nested: { x } }: Props) {",
          "  return <Icon data-x={x} />;",
          "}",
        ].join("\n"),
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("flags <Icon /> in a sibling function that does not bind the param alias", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "components/cards.tsx",
        content: [
          "function A({ icon: Icon }: Props) { return <Icon />; }",
          "function B() { return <Icon />; }",
        ].join("\n"),
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("undefined-jsx-symbol");
    expect(findings[0]?.detail).toContain("<Icon");
  });

  it("ignores undefined-looking symbols that only appear inside comments or strings", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          "// Usage example: <NotImported />",
          "/* Another example: <AlsoNotImported /> */",
          'const hint = "Avoid <MissingSymbol />";',
          "export default function Page() { return <div>ok</div>; }",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("skips non-JSX files entirely", () => {
    const findings = checkUndefinedJsxSymbols([
      { path: "src/lib/util.ts", content: "export const x = 1; // <Cuboid />" },
      { path: "app/globals.css", content: "body { color: red; }" },
    ]);

    expect(findings).toEqual([]);
  });

  it("bails safely when the file uses React.lazy / createElement (dynamic components)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import React from "react";',
          'const DynamicThing = React.lazy(() => import("./thing"));',
          "export default function Page() { return <DynamicThing /> }",
        ].join("\n"),
      },
    ]);

    expect(findings).toEqual([]);
  });

  it("handles namespaced JSX (Foo.Bar) by checking only the root symbol", () => {
    const missing = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          "export default function Page() {",
          "  return <Menu.Item />;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(missing).toHaveLength(1);
    expect(missing[0]?.detail).toContain("<Menu");

    const present = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import { Menu } from "@headlessui/react";',
          "export default function Page() {",
          "  return <Menu.Item />;",
          "}",
        ].join("\n"),
      },
    ]);

    expect(present).toEqual([]);
  });

  // SAJ-33 regressionsskydd (2026-04-22 audit) ──────────────────────────

  it("does NOT flag TS generic type params in .tsx (`function f<T>()`)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/hooks.tsx",
        content: [
          "export function useBox<T>(value: T): T { return value; }",
          "export function useRecord<K extends string, V>(k: K, v: V) {",
          "  return { [k]: v };",
          "}",
          "export class Store<TData> { read(): TData { return null as TData; } }",
          "export interface Bag<T, U = string> { value: T; label: U }",
          "export type Pair<A, B> = { a: A; b: B };",
          "export const useArrow = <TItem,>(item: TItem) => item;",
          "export default function Page() { return <div>ok</div>; }",
        ].join("\n"),
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("no longer bails on the whole file for a custom `lazy(` that is not React.lazy", () => {
    // Utan fixen: hela filen skippades så `<Missing />` missades. Nu ska den
    // flaggas eftersom `lazy(` här kommer från ett eget util-bibliotek.
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import { lazy as lazyRetry } from "@/lib/my-utils";',
          "const noop = lazyRetry(() => null);",
          "export default function Page() { return <Missing />; }",
        ].join("\n"),
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain("<Missing");
  });

  it("still bails safely when `lazy` is imported from react (React.lazy-equivalent)", () => {
    const findings = checkUndefinedJsxSymbols([
      {
        path: "app/page.tsx",
        content: [
          'import { lazy } from "react";',
          'const Dyn = lazy(() => import("./dyn"));',
          "export default function Page() { return <Dyn /> }",
        ].join("\n"),
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("caps total findings so a badly-formed file cannot flood the repair prompt", () => {
    const content = [
      "export default function Page() {",
      "  return (",
      "    <>",
      ...Array.from({ length: 30 }, (_, i) => `      <Bogus${i} />`),
      "    </>",
      "  );",
      "}",
    ].join("\n");
    const findings = checkUndefinedJsxSymbols([{ path: "app/page.tsx", content }], {
      maxFindings: 5,
    });
    expect(findings).toHaveLength(5);
  });
});

describe("parseImportRepairRefsFromFinding", () => {
  it("parses missing-imports-runtime `uses X` details into file+symbol refs", () => {
    expect(
      parseImportRepairRefsFromFinding({
        id: "missing-imports-runtime",
        detail: "app/page.tsx: uses `toast` but does not import it.",
      }),
    ).toEqual([{ file: "app/page.tsx", symbol: "toast" }]);
  });

  it("returns [] for a genuinely unknown finding class", () => {
    expect(
      parseImportRepairRefsFromFinding({
        id: "navigation-placeholder-actions",
        detail: "app/page.tsx: uses `toast` but the CTA href is empty.",
      }),
    ).toEqual([]);
  });

  it("does not parse the DOM-interface undefined-jsx wording (owned by dom-builtin-jsx-fixer)", () => {
    expect(
      parseImportRepairRefsFromFinding({
        id: "undefined-jsx-symbol",
        detail:
          "app/kontakt/page.tsx: `<HTMLFormElement />` is a DOM interface type, not a JSX component. Replace it with the lowercase HTML tag `<form>` and keep the same props/children. Do NOT import a library or introduce a new component to satisfy `HTMLFormElement`.",
      }),
    ).toEqual([]);
  });

  it("parses a Next route-group path so the catalog can see the file", () => {
    expect(
      parseImportRepairRefsFromFinding({
        id: "missing-imports-runtime",
        detail: "app/(marketing)/page.tsx: uses `toast` but does not import it.",
      }),
    ).toEqual([{ file: "app/(marketing)/page.tsx", symbol: "toast" }]);
  });

  it("parses a route-group path with a directory after the group", () => {
    expect(
      parseImportRepairRefsFromFinding({
        id: "missing-imports-runtime",
        detail: "app/(marketing)/contact/page.tsx: uses `toast` but does not import it.",
      }),
    ).toEqual([{ file: "app/(marketing)/contact/page.tsx", symbol: "toast" }]);
  });

  it("still extracts the inner path from parenthetical prose, not a paren-stained segment", () => {
    expect(
      parseImportRepairRefsFromFinding({
        id: "missing-imports-runtime",
        detail: "(see app/page.tsx) uses `toast` but does not import it.",
      }),
    ).toEqual([{ file: "app/page.tsx", symbol: "toast" }]);
  });

  it("does not treat a bare route-group parenthetical as a file path", () => {
    expect(
      parseImportRepairRefsFromFinding({
        id: "missing-imports-runtime",
        detail: "the group (marketing)/page.tsx uses `toast` but does not import it.",
      }),
    ).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// SAJ-61 P0/c5: structured fixer errors + file-path extraction
// ─────────────────────────────────────────────────────────────────────────

describe("formatVerifierFindingsAsFixerErrors", () => {
  it("splits build-breaking-missing-imports bullets into one fixer line per file", () => {
    const detail = [
      "Multiple files use symbols that are not imported, causing TypeScript/build failures:",
      "- components/site-header.tsx: uses `useReducedMotion()` but does not import it from `@/hooks/use-reduced-motion`.",
      "- components/floating-cta.tsx: uses `motion.aside` but does not import `motion` from `framer-motion`.",
      "- app/spel/page.tsx: type `Benefit` references `LucideIcon` but `LucideIcon` is not imported from `lucide-react`.",
    ].join("\n");

    const lines = formatVerifierFindingsAsFixerErrors({
      blocking: [{ id: "build-breaking-missing-imports", detail }],
    });

    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/components\/site-header\.tsx:1:1 \[verifier:build-breaking-missing-imports\]/);
    expect(lines[0]).toContain("useReducedMotion");
    expect(lines[1]).toMatch(/components\/floating-cta\.tsx:1:1 \[verifier:build-breaking-missing-imports\]/);
    expect(lines[2]).toMatch(/app\/spel\/page\.tsx:1:1 \[verifier:build-breaking-missing-imports\]/);
  });

  it("falls back to the legacy single-line format when there are no bullets", () => {
    const lines = formatVerifierFindingsAsFixerErrors({
      blocking: [
        { id: "missing-required-files", detail: "Generated project lacks app/page.tsx" },
      ],
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[verifier:missing-required-files]");
    expect(lines[0]).toContain("Generated project lacks app/page.tsx");
  });

  it("preserves the inline-path detection used today (no synthesized prefix)", () => {
    const lines = formatVerifierFindingsAsFixerErrors({
      blocking: [
        {
          id: "navigation-placeholder-actions",
          detail: "components/site-header.tsx: CTA `<Button />` lacks an href",
        },
      ],
    });
    expect(lines).toHaveLength(1);
    // The detail already starts with a path:line-shape, so the formatter
    // must not synthesize an extra `verifier:1:1 ` prefix in front of it.
    expect(lines[0]).not.toMatch(/^verifier:1:1/);
    expect(lines[0]).toContain("[verifier:navigation-placeholder-actions]");
    expect(lines[0]).toContain("components/site-header.tsx:");
  });
});

describe("suppressValidInPageAnchorNavigationFindings", () => {
  it("does not block game controls that point to an existing in-page area", () => {
    const findings = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail:
              'app/spel/page.tsx: "Starta spelet" and "Omstarta spelet" use href="#spelomrade".',
          },
        ],
        quality: [],
      },
      [
        {
          path: "app/spel/page.tsx",
          content: [
            "export default function SpelPage() {",
            '  return <section id="spelomrade">spel</section>;',
            "}",
          ].join("\n"),
        },
      ],
    );

    expect(findings.blocking).toEqual([]);
    expect(findings.quality).toEqual([]);
  });

  it("accepts prose verifier details that describe href without an equals sign", () => {
    const findings = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail:
              'app/spel/page.tsx: "Starta spelet" points to href "#spelomrade" in the game area.',
          },
        ],
        quality: [],
      },
      [
        {
          path: "app/spel/page.tsx",
          content: [
            "export default function SpelPage() {",
            '  return <section id="spelomrade">spel</section>;',
            "}",
          ].join("\n"),
        },
      ],
    );

    expect(findings.blocking).toEqual([]);
  });

  it("accepts scoped package-style paths when validating in-page hash navigation", () => {
    const findings = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail:
              '@myorg/components/Hero.tsx: "Start" uses href="#hero-start".',
          },
        ],
        quality: [],
      },
      [
        {
          path: "@myorg/components/Hero.tsx",
          content: [
            "export function Hero() {",
            '  return <section id="hero-start">start</section>;',
            "}",
          ].join("\n"),
        },
      ],
    );

    expect(findings.blocking).toEqual([]);
  });

  it("does not force Terra for a submit CTA on a /api/contact form", () => {
    const findings = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail:
              "components/contact-form.tsx: submit button in the contact form has no href.",
          },
        ],
        quality: [],
      },
      [
        {
          path: "components/contact-form.tsx",
          content: [
            'export function ContactForm() {',
            '  const send = () => fetch("/api/contact", { method: "POST" });',
            '  return <form action="/api/contact" onSubmit={send}><button type="submit">Skicka</button></form>;',
            "}",
          ].join("\n"),
        },
      ],
    );

    expect(findings.blocking).toEqual([]);
  });

  it("keeps a broken sibling form submit even when the same file has a /api/contact form", () => {
    const contactAndNewsletter = [
      "export function ContactAndNewsletter() {",
      "  return (",
      "    <>",
      '      <form action="/api/contact">',
      '        <button type="submit">Skicka</button>',
      "      </form>",
      "      <form>",
      '        <button type="submit">Prenumerera</button>',
      "      </form>",
      "    </>",
      "  );",
      "}",
    ].join("\n");

    const kept = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail:
              "components/contact-form.tsx: newsletter submit button has no action or handler.",
          },
        ],
        quality: [],
      },
      [{ path: "components/contact-form.tsx", content: contactAndNewsletter }],
    );
    expect(kept.blocking).toHaveLength(1);
    expect(kept.blocking[0]?.detail).toContain("newsletter");

    const suppressed = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail:
              "components/contact-form.tsx: submit button in the contact form has no href.",
          },
        ],
        quality: [],
      },
      [{ path: "components/contact-form.tsx", content: contactAndNewsletter }],
    );
    expect(suppressed.blocking).toEqual([]);
  });

  it("keeps a dead sibling button even when the same file has a /api/contact form", () => {
    const findings = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail:
              'components/contact-form.tsx: "Boka möte" button has no href or onClick.',
          },
        ],
        quality: [],
      },
      [
        {
          path: "components/contact-form.tsx",
          content: [
            "export function ContactForm() {",
            "  return (",
            '    <form action="/api/contact">',
            '      <button type="submit">Skicka</button>',
            "    </form>",
            '    <button type="button">Boka möte</button>',
            "  );",
            "}",
          ].join("\n"),
        },
      ],
    );

    expect(findings.blocking).toHaveLength(1);
    expect(findings.blocking[0]?.detail).toContain("Boka möte");
  });

  it("still blocks a dead href on a page that is not a contact integration", () => {
    const findings = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail: 'app/page.tsx: hero CTA uses href="#".',
          },
        ],
        quality: [],
      },
      [
        {
          path: "app/page.tsx",
          content: 'export default function Page() { return <a href="#">Läs mer</a>; }',
        },
      ],
    );

    expect(findings.blocking).toHaveLength(1);
  });

  it("keeps hash navigation findings when the target id is missing", () => {
    const findings = suppressValidInPageAnchorNavigationFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail: 'app/spel/page.tsx: "Starta spelet" uses href="#spelomrade".',
          },
        ],
        quality: [],
      },
      [
        {
          path: "app/spel/page.tsx",
          content: "export default function SpelPage() { return <main />; }",
        },
      ],
    );

    expect(findings.blocking).toHaveLength(1);
  });
});

describe("suppressTier3StrippedImportFindings", () => {
  // Prod 2026-07-22 → 07-29: samma fynd på app/api/contact/route.ts vecka
  // efter vecka. F2 strippar `resend` med flit, verifier läser det som en bugg
  // och LLM-fixaren rapporterar `still-failing` varje gång — den får inte
  // lägga tillbaka importen.
  it("drops a missing tier-3 SDK import in F2 — the guard removed it on purpose", () => {
    const findings = suppressTier3StrippedImportFindings(
      {
        blocking: [
          {
            id: "missing-imports",
            detail:
              "app/api/contact/route.ts constructs `new Resend(apiKey)` but does not import Resend from \"resend\".",
          },
        ],
        quality: [],
      },
      { stage: "design" },
    );

    expect(findings.blocking).toEqual([]);
  });

  it("drops it även när detaljen bara namnger symbolen, inte modulen", () => {
    const findings = suppressTier3StrippedImportFindings(
      {
        blocking: [
          {
            id: "missing-import",
            detail: "app/api/contact/route.ts uses `new Resend(apiKey)` but has no `Resend` import.",
          },
        ],
        quality: [],
      },
      { stage: "design" },
    );

    expect(findings.blocking).toEqual([]);
  });

  it("keeps the finding in F3 — there the SDK is installed and a missing import is real", () => {
    const findings = suppressTier3StrippedImportFindings(
      {
        blocking: [
          {
            id: "missing-import-stripe",
            detail:
              "app/api/checkout-session/route.ts uses `new Stripe(secretKey)` but has no `import Stripe from \"stripe\"`.",
          },
        ],
        quality: [],
      },
      { stage: "integrations" },
    );

    expect(findings.blocking).toHaveLength(1);
  });

  it("keeps non-tier-3 missing imports in F2 — zod and next/server must still be fixed", () => {
    const findings = suppressTier3StrippedImportFindings(
      {
        blocking: [
          {
            id: "missing-imports-nextresponse-zod",
            detail:
              "app/api/contact-request/route.ts uses NextResponse.json and z.object but imports for `next/server` and `zod` are missing.",
          },
        ],
        quality: [],
      },
      { stage: "design" },
    );

    expect(findings.blocking).toHaveLength(1);
  });

  it("keeps a finding that mixes a tier-3 SDK with a real non-tier-3 import error", () => {
    const findings = suppressTier3StrippedImportFindings(
      {
        blocking: [
          {
            id: "missing-imports",
            detail:
              "app/api/contact/route.ts is missing imports: `Resend` from `resend` and `z` from `zod`.",
          },
        ],
        quality: [],
      },
      { stage: "design" },
    );

    // Dropping this wholesale would take the legitimate zod error with it.
    expect(findings.blocking).toHaveLength(1);
  });

  it("leaves findings that are not about imports alone, even when they name an SDK", () => {
    const findings = suppressTier3StrippedImportFindings(
      {
        blocking: [
          {
            id: "navigation-placeholder-actions",
            detail: 'app/page.tsx: <Button> for `stripe` checkout uses href="#".',
          },
        ],
        quality: [],
      },
      { stage: "design" },
    );

    expect(findings.blocking).toHaveLength(1);
  });
});

describe("checkNavigationPlaceholderActions", () => {
  it("flags placeholder hrefs deterministically", () => {
    const findings = checkNavigationPlaceholderActions([
      {
        path: "components/hero.tsx",
        content: 'export function Hero(){ return <a href="#">Boka demo</a>; }',
      },
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("navigation-placeholder-actions");
    expect(findings[0]?.detail).toContain("components/hero.tsx");
  });

  it("accepts in-page hash targets when the id exists in the same file", () => {
    const findings = checkNavigationPlaceholderActions([
      {
        path: "app/page.tsx",
        content:
          'export default function Page(){ return <main><a href="#menu">Meny</a><section id="menu" /></main>; }',
      },
    ]);

    expect(findings).toEqual([]);
  });
});

describe("checkUnconfirmedContactFacts (H09)", () => {
  const footer = (body: string) => ({
    path: "components/site-footer.tsx",
    content: `export function SiteFooter(){ return <footer>${body}</footer>; }`,
  });

  it("reports invented and placeholder contact details as an advisory finding", () => {
    const findings = checkUnconfirmedContactFacts(
      [footer('<a href="mailto:hello@example.com">Mejla</a> <a href="mailto:info@eriksbygg.se">info@eriksbygg.se</a> <a href="tel:018123456">018-12 34 56</a>')],
      ["Eriks Bygg, snickare i Uppsala"],
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe(UNCONFIRMED_CONTACT_FACT_FINDING_ID);
    expect(findings[0]?.detail).toContain("components/site-footer.tsx");
    expect(findings[0]?.detail).toContain('"hello@example.com"');
    expect(findings[0]?.detail).toContain('"info@eriksbygg.se"');
    expect(findings[0]?.detail).toMatch(/018/);
  });

  it("keeps the customer's ordered values, in any formatting, and the business-facts module", () => {
    const order = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +46 18 12 34 56 och mejl atelje@example.org.";
    const findings = checkUnconfirmedContactFacts(
      [
        footer('<a href="tel:+4618123456">018-12 34 56</a> <a href="mailto:atelje@example.org">atelje@example.org</a> <a href="tel:0701234567">070-123 45 67</a>'),
        { path: "lib/business-facts.ts", content: 'export const businessFacts = { contact: { phone: "070-123 45 67" } };' },
      ],
      [order],
    );
    expect(findings).toEqual([]);
  });

  it("ignores dates, prices, opening hours, image names and server-only files", () => {
    const findings = checkUnconfirmedContactFacts(
      [
        footer('<p>Öppet 08.00-17.00</p><p>Från 1 299 000 kr</p><time>2024-03-12</time><img src="/logo@2x.png" />'),
        { path: "app/api/contact/route.ts", content: 'const from = "onboarding@resend.dev";' },
        { path: "lib/send.ts", content: '"use server";\nconst from = "noreply@eriksbygg.se";' },
      ],
      [""],
    );
    expect(findings).toEqual([]);
  });

  // Each value below read as a dialable number before the scan skipped
  // non-contact text; the first three came from scaffold and dossier files.
  it.each([
    ["a wave SVG viewBox", '<svg viewBox="0 0 1440 320" preserveAspectRatio="none"><path fill="currentColor" /></svg>'],
    ["SVG path data", '<svg><path d="M0 0 1440 320 L0 320Z" /></svg>'],
    ["SVG polygon points", '<svg><polygon points="0 0 1440 0 0 320" /></svg>'],
    ["an SVG transform matrix", '<g transform="matrix(0 0 1440 320 0 0)" />'],
    ["a viewBox default prop", 'export function Logo({ viewBox = "0 0 100 100" }) { return <svg viewBox={viewBox} />; }'],
    ["a viewBox example in a comment", '/** The logo\'s own viewBox, e.g. "0 0 120 40". */'],
    ["a transparent hex colour", '<ShaderBackground colorBack="#00000000" />'],
    ["a phone field placeholder", '<input type="tel" placeholder="070-123 45 67" />'],
    ["an e-mail field placeholder", '<input type="email" placeholder="namn@exempel.se" />'],
    ["a label followed by a date", "<li>Nyhetsbrev V-07 (2026-02-14)</li>"],
  ])("does not report %s as a contact detail", (_label, body) => {
    expect(checkUnconfirmedContactFacts([footer(body)], ["Eriks Bygg, snickare i Uppsala"])).toEqual([]);
  });

  it("still reports an invented number next to SVG geometry and form placeholders", () => {
    const findings = checkUnconfirmedContactFacts(
      [footer('<svg viewBox="0 0 1440 320" /><input type="tel" placeholder="070-123 45 67" /><a href="tel:018123456">018-12 34 56</a>')],
      ["Eriks Bygg, snickare i Uppsala"],
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain('"018123456"');
    expect(findings[0]?.detail).not.toMatch(/1440|070-123/);
  });

  // Owner decision 2026-11-20: a visibly labelled sample value is allowed.
  const labelledBlock = [
    '<p className="text-xs uppercase tracking-wide text-muted-foreground">Exempel på öppettider och kontaktuppgifter – byt till era egna</p>',
    '      <a href="tel:+46701234567" className="text-lg font-semibold underline-offset-4 hover:underline">070-123 45 67</a>',
    '      <a href="mailto:hej@exempelfirma.se" className="text-lg font-semibold underline-offset-4 hover:underline">hej@exempelfirma.se</a>',
  ].join("\n");

  it.each([
    ["an inline label", "<p>Exempel: 070-123 45 67</p>"],
    ["the prompt's one-line label above a phone and an e-mail", labelledBlock],
    ["a label inside the link", '<a href="tel:0701234567">Exempel: 070-123 45 67</a>'],
    ["t.ex.", "<p>Mobilnummer, t.ex. 070-123 45 67</p>"],
    ["e.g.", "<p>Mobile number, e.g. +46 70 123 45 67</p>"],
    ["an English label on a placeholder address", "<p>Example: hello@example.com</p>"],
  ])("does not report a contact detail labelled as an example: %s", (_label, body) => {
    expect(checkUnconfirmedContactFacts([footer(body)], ["Eriks Bygg, snickare i Uppsala"])).toEqual([]);
  });

  it("still reports an unlabelled contact detail further away in the same file", () => {
    const about = "<section><h2>Om oss</h2><p>Vi har byggt altaner, kök och badrum i Uppsala sedan 1998 och tar hand om hela projektet från ritning till slutbesiktning.</p></section>";
    const findings = checkUnconfirmedContactFacts(
      [footer(`${labelledBlock}\n${about}\n<a href="tel:018123456">018-12 34 56</a>`)],
      ["Eriks Bygg, snickare i Uppsala"],
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain('"018123456"');
    expect(findings[0]?.detail).not.toMatch(/070|hej@exempelfirma\.se/);
  });

  it("does not read an e-mail domain as an example label", () => {
    const findings = checkUnconfirmedContactFacts(
      [footer('<a href="mailto:info@exempel.se">info@exempel.se</a> <a href="tel:018123456">018-12 34 56</a>')],
      ["Eriks Bygg, snickare i Uppsala"],
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain('"info@exempel.se"');
    expect(findings[0]?.detail).toContain('"018123456"');
  });

  // A label must be visible: comments, identifiers, domains and longer words
  // ahead of an invented number do not label it.
  it.each([
    ["a line comment", { path: "lib/contact.ts", content: '// Example contact data\nexport const contact = { phone: "018-12 34 56" };' }],
    ["a block comment", { path: "lib/contact.ts", content: '/* Example contact data */\nexport const contact = { phone: "018-12 34 56" };' }],
    ["a JSX comment", footer('{/* Exempel */}<a href="tel:018123456">018-12 34 56</a>')],
    ["«exempelvis» in prose", footer("<p>Vi bygger exempelvis kök och badrum. Ring 018-12 34 56</p>")],
    ["an identifier", footer("<ul>{exampleLinks.map((link) => <li key={link}>{link}</li>)}</ul><p>Ring 018-12 34 56</p>")],
    ["a domain in a string", { path: "app/page.tsx", content: 'const site = "example.com";\nexport default function Page(){ return <p>Ring 018-12 34 56</p>; }' }],
  ])("still reports a number after an invisible example marker: %s", (_label, file) => {
    const findings = checkUnconfirmedContactFacts([file], ["Eriks Bygg, snickare i Uppsala"]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toMatch(/018/);
  });

  it.each([
    ["after a JSX comment", '{/* Kontakt */}<p>Exempel: 070-123 45 67</p>'],
    ["after a visible URL on the label's line", '<p>\n  Läs mer på https://eriksbygg.se. Exempel på nummer:\n  <a href="tel:0701234567">070-123 45 67</a>\n</p>'],
    ["that ends a sentence", '<p>Numret nedan är ett exempel.</p>\n<a href="tel:0701234567">070-123 45 67</a>'],
  ])("does not report a contact detail with a visible example label %s", (_label, body) => {
    expect(checkUnconfirmedContactFacts([footer(body)], ["Eriks Bygg, snickare i Uppsala"])).toEqual([]);
  });

  // H18: a `/*` inside a literal used to pair with the next JSX comment and
  // remove the visible label between them.
  const pageAfterLiteral = (literal: string, marker: string, label: string) => ({
    path: "app/page.tsx",
    content: [
      `const SERVICE_GLOB = ${literal};`,
      "export default function Page() {",
      "  return (",
      "    <section>",
      `      <p>${label}</p>`,
      `      {/* ${marker} */}`,
      '      <a href="tel:0701234567">070-123 45 67</a>',
      "    </section>",
      "  );",
      "}",
    ].join("\n"),
  });

  it.each([
    ["a string", '"/tjanster/*"'],
    ["a single-quoted string", "'/tjanster/*'"],
    ["a template literal", "`/tjanster/*`"],
  ])("keeps a visible example label after %s that holds /* (H18)", (_label, literal) => {
    const file = pageAfterLiteral(literal, "Kontakt", "Exempel på kontaktuppgifter – byt till era egna");
    expect(checkUnconfirmedContactFacts([file], ["Eriks Bygg, snickare i Uppsala"])).toEqual([]);
  });

  it("still removes a JSX comment marker after a literal that holds /* (H18)", () => {
    const file = pageAfterLiteral('"/tjanster/*"', "Exempel", "Kontakt");
    const findings = checkUnconfirmedContactFacts([file], ["Eriks Bygg, snickare i Uppsala"]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toMatch(/070/);
  });
});

describe("extractFilePathsFromVerifierFindings", () => {
  it("extracts unique file paths referenced inside blocking findings", () => {
    const detail = [
      "- components/site-header.tsx: uses `useReducedMotion()` but does not import it from `@/hooks/use-reduced-motion`.",
      "- components/floating-cta.tsx: uses `motion.aside` but does not import `motion` from `framer-motion`.",
      "- components/floating-cta.tsx: also uses `useReducedMotion()` without import.",
    ].join("\n");

    const files = extractFilePathsFromVerifierFindings({
      blocking: [{ id: "build-breaking-missing-imports", detail }],
    });

    expect(files.sort()).toEqual([
      "components/floating-cta.tsx",
      "components/site-header.tsx",
    ]);
  });

  it("extracts scoped package-style paths referenced inside blocking findings", () => {
    const files = extractFilePathsFromVerifierFindings({
      blocking: [
        {
          id: "build-error",
          detail:
            "@myorg/components/Hero.tsx: missing export used by app/page.tsx",
        },
      ],
    });

    expect(files.sort()).toEqual([
      "@myorg/components/Hero.tsx",
      "app/page.tsx",
    ]);
  });

  it("ignores version-like and dotfile tokens", () => {
    const detail = [
      "Build failed at 1.2.3 caused by app/page.tsx",
      "(see .env.local for misconfigured variables)",
    ].join(" ");

    const files = extractFilePathsFromVerifierFindings({
      blocking: [{ id: "build-error", detail }],
    });

    expect(files).toEqual(["app/page.tsx"]);
  });

  it("returns an empty list when no file paths are referenced", () => {
    const files = extractFilePathsFromVerifierFindings({
      blocking: [{ id: "design-quality", detail: "Hero section is empty" }],
    });
    expect(files).toEqual([]);
  });

  it("regression: extracts paths from EVERY blocking entry, not only the first (no /g lastIndex leak)", () => {
    // The shared `/g` regex previously kept its `lastIndex` between
    // findings, so paths near the start of the second `detail` could
    // be silently skipped. Two findings here, with the second one's
    // first path appearing well before the offset where iteration on
    // the first detail stopped — both must show up in the result.
    const firstDetail = [
      "Multiple files use symbols that are not imported, causing TypeScript/build failures:",
      "- components/site-header.tsx: uses `useReducedMotion()` but does not import it.",
      "- components/floating-cta.tsx: uses `motion.aside` but does not import `motion` from `framer-motion`.",
      "- components/home-hero.tsx: uses `useReducedMotion()` and multiple `motion.*` elements without imports.",
      "- components/turtle-game.tsx: uses `useReducedMotion()` and multiple `motion.div` elements.",
    ].join("\n");
    const secondDetail = [
      "app/spel/page.tsx: type `Benefit` references `LucideIcon` but it is not imported from `lucide-react`.",
    ].join("\n");

    const files = extractFilePathsFromVerifierFindings({
      blocking: [
        { id: "build-breaking-missing-imports", detail: firstDetail },
        { id: "build-breaking-missing-imports", detail: secondDetail },
      ],
    });

    expect(files.sort()).toEqual([
      "app/spel/page.tsx",
      "components/floating-cta.tsx",
      "components/home-hero.tsx",
      "components/site-header.tsx",
      "components/turtle-game.tsx",
    ]);
  });

  it("is idempotent across repeated invocations (no shared state leak)", () => {
    const findings = {
      blocking: [
        { id: "build-error", detail: "components/foo.tsx: missing import" },
      ],
    };
    const a = extractFilePathsFromVerifierFindings(findings);
    const b = extractFilePathsFromVerifierFindings(findings);
    expect(a).toEqual(b);
    expect(a).toEqual(["components/foo.tsx"]);
  });
});

describe("resolveVerifierProviderOptions", () => {
  // These cases check the effort. The manifest's Fast tier for the verifier is
  // covered in src/lib/ai-models/workload-service-tier.test.ts.
  beforeEach(() => vi.stubEnv("OPENAI_SERVICE_TIER", "default"));
  afterEach(() => vi.unstubAllEnvs());

  it("sends manifest effort for gpt-5.6 when thinking is off (no reasoningSummary)", () => {
    expect(
      resolveVerifierProviderOptions({
        modelId: "gpt-5.6-luna",
        thinking: false,
        reasoningEffort: "low",
      }),
    ).toEqual({ openai: { reasoningEffort: "low" } });
  });

  it("disables Anthropic thinking but keeps explicit effort", () => {
    expect(
      resolveVerifierProviderOptions({
        modelId: "claude-opus-4.8",
        thinking: false,
        reasoningEffort: "low",
      }),
    ).toEqual({
      anthropic: { thinking: { type: "disabled" }, effort: "low" },
    });
  });

  it("falls back to the model minimum, never `none`, on GPT-6.1 Sol", () => {
    expect(resolveVerifierProviderOptions({ modelId: "gpt-6.1-sol", thinking: false })).toEqual({
      openai: { reasoningEffort: "low" },
    });
    expect(
      resolveVerifierProviderOptions({
        modelId: "gpt-6.1-sol",
        thinking: false,
        reasoningEffort: "none",
      }),
    ).toEqual({ openai: { reasoningEffort: "low" } });
    expect(resolveVerifierProviderOptions({ modelId: "gpt-6.1-terra", thinking: false })).toEqual({
      openai: { reasoningEffort: "none" },
    });
  });

  it("aliases gpt-5.3-codex and clamps none to Sol's low", () => {
    expect(
      resolveVerifierProviderOptions({
        modelId: "gpt-5.3-codex",
        thinking: false,
        reasoningEffort: "none",
      }),
    ).toEqual({ openai: { reasoningEffort: "low" } });
  });

  it("omits OpenAI providerOptions for unregistered models when thinking is off", () => {
    expect(
      resolveVerifierProviderOptions({
        modelId: "gpt-5.4",
        thinking: false,
        reasoningEffort: "low",
      }),
    ).toBeUndefined();
  });
});

describe("didVerifierLlmComplete", () => {
  it("treats an explicit completed receipt as authoritative", () => {
    expect(didVerifierLlmComplete({ llmAvailability: "completed" })).toBe(true);
  });

  it("keeps legacy mocks without a receipt as completed (back-compat)", () => {
    expect(didVerifierLlmComplete({})).toBe(true);
  });

  it("is fail-closed on provider failure or an intentional skip", () => {
    expect(didVerifierLlmComplete({ llmAvailability: "unavailable" })).toBe(false);
    expect(didVerifierLlmComplete({ llmAvailability: "skipped" })).toBe(false);
  });
});

describe("applyFirstPassLlmAvailability", () => {
  it("stamps a receipt when the first-pass LLM review failed and scanners were empty", () => {
    expect(applyFirstPassLlmAvailability({ llmAvailability: "unavailable" }, [])).toEqual([
      verifierLlmUnavailableFinding(),
    ]);
    expect(applyFirstPassLlmAvailability({ llmAvailability: "unavailable" }, [])[0]?.id).toBe(
      VERIFIER_LLM_UNAVAILABLE_FINDING_ID,
    );
  });

  it("keeps kill-switch / no-key skipped as empty so operators can disable the LLM review", () => {
    expect(applyFirstPassLlmAvailability({ llmAvailability: "skipped" }, [])).toEqual([]);
  });

  it("does not invent a receipt when the LLM completed or the mock omits availability", () => {
    expect(applyFirstPassLlmAvailability({ llmAvailability: "completed" }, [])).toEqual([]);
    expect(applyFirstPassLlmAvailability({}, [])).toEqual([]);
  });

  it("does not replace real first-pass blockers", () => {
    const existing = [{ id: "navigation-placeholder-actions", detail: "cta" }];
    expect(applyFirstPassLlmAvailability({ llmAvailability: "unavailable" }, existing)).toBe(
      existing,
    );
  });
});
