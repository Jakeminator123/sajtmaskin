import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assessCustomerRender, createCustomerRenderPlan } from "./customer-render-evidence";
import { createCustomerMotionPlan, type CustomerMotionEvidence } from "./customer-motion-contract";
import { assessMotionLibrarySource, readRequestedMotionLibrary } from "./customer-motion-library";

describe("explicit customer motion orders", () => {
  it("binds the Lyktrutan order to the price link and distinguishes visible focus from animation", () => {
    const prompt = "Förfina bara huvudlänken Se priser. När pekaren förs över den ska en diskret mässingsfärgad ljusreflex svepa över länken en gång på ungefär en halv sekund. Den ska kunna spela igen när pekaren lämnar och kommer tillbaka. Behåll en synlig fokusmarkering, låt länken fortsätta gå till prislistan och ge en stilla reflex vid reducerad rörelse.";
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true });
    expect(plan).toMatchObject({
      checks: [], unsupported: false,
      motion: { target: "price_anchor", route: "/", repeat: true, sweep: true,
        focus: "visible", preserveAnchor: true, reducedMotion: true },
    });
    const base = { plan, observations: [], startRoute: "/" };
    const motion: CustomerMotionEvidence = { target: "price_anchor", route: "/", hover: "observed",
      repeat: "observed", focus: "observed", reducedMotion: "observed", anchor: "observed" };
    expect(assessCustomerRender({ ...base, motion }).status).toBe("passed");
    expect(assessCustomerRender(base).status).toBe("unverified");
    expect(assessCustomerRender({ ...base, motion: { ...motion, hover: "contradicted" } }).status).toBe("mismatch");
  });

  it("limits the probe to a named brand or price link and observes keyboard motion only if requested", () => {
    expect(createCustomerMotionPlan("Ge headerloggan skimmer vid hover och skimmer vid fokus på /om."))
      .toMatchObject({ target: "brand", focus: "animated" });
    expect(createCustomerMotionPlan("Ta bort skimmer på loggan vid hover.")).toBeUndefined();
    expect(createCustomerMotionPlan("Gör loggan i ett modernt snitt så den glimmrar till när man drar musen över den."))
      .toMatchObject({ target: "brand" });
    expect(createCustomerMotionPlan("Loggan ska inte glimra när jag drar musen över den.")).toBeUndefined();
    expect(createCustomerMotionPlan("Lägg till skimmer när man hovrar.")).toBeUndefined();
  });

  it("checks Lyktrutan's conditional Framer Motion order on the exact source revision", () => {
    const fixtures = "src/lib/gen/eval/fixtures/byggkvalitet/versions";
    const baselineFilesJson = readFileSync(`${fixtures}/eb14afa7-08c9-4b9c-9e0d-0b1364f8ace0.json`, "utf8");
    const framerFilesJson = readFileSync(`${fixtures}/5ff9cae5-c068-46a6-b4cf-d92d7a6d496a.json`, "utf8");
    const prompt = "Ge länken Se priser en ljusreflex vid hover. Använd framer-motion för den här effekten om paketet redan finns i projektet, annars CSS, och installera inga npm-paket.";
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true });
    expect(plan.motionLibrary).toBe("if_installed");
    const input = { requirement: plan.motionLibrary!, motion: plan.motion!, baselineFilesJson };
    // The dependency already exists in v2. Carrying along its manifest alone
    // does not establish that the generated v3 effect uses it.
    const cssOnlyFiles = JSON.parse(baselineFilesJson) as Array<{ path: string; content: string }>;
    const filesJson = JSON.stringify(cssOnlyFiles.map((file) => file.path === "app/globals.css"
      ? { ...file, content: file.content + "\na:hover::after { animation: shimmer 0.5s; }" } : file));
    expect(assessMotionLibrarySource({ ...input, filesJson })).toBe("mismatch");
    expect(assessMotionLibrarySource({ ...input, filesJson: framerFilesJson })).toBe("unverified");
    const motion: CustomerMotionEvidence = { target: "price_anchor", route: "/", hover: "observed",
      repeat: "unobserved", focus: "unobserved", reducedMotion: "unobserved", anchor: "unobserved" };
    expect(assessCustomerRender({ plan, observations: [], startRoute: "/", motion, motionLibrary: "mismatch" }))
      .toMatchObject({ status: "mismatch", behaviors: [
        { kind: "motion", status: "passed" }, { kind: "framer_motion", status: "mismatch" },
      ] });
    expect(assessCustomerRender({ plan, observations: [], startRoute: "/", motion, motionLibrary: "unverified" }).status).toBe("unverified");
    expect(assessCustomerRender({ plan, observations: [], startRoute: "/", motionLibrary: "passed" }).status).toBe("unverified");
    expect(assessMotionLibrarySource({ ...input, filesJson, baselineFilesJson: undefined })).toBe("unverified");
    expect(assessMotionLibrarySource({ ...input, filesJson,
      baselineFilesJson: JSON.stringify([{ path: "package.json", content: '{"dependencies":{}}' }]) })).toBe("not_required");
    expect(assessMotionLibrarySource({ ...input, filesJson: JSON.stringify([...cssOnlyFiles,
      { path: "components/unused.tsx", content: 'import { motion } from "framer-motion"; export default () => <motion.a whileHover="sweep">Se priser</motion.a>;' },
    ]) })).toBe("unverified");
  });

  it("attributes a price shimmer to a hover-driven moving gradient, including when CSS can shimmer on its own", () => {
    const motion = createCustomerMotionPlan("Ge länken Se priser en ljusreflex som sveper vid hover.")!;
    const input = { requirement: "required" as const, motion };
    const files = (hover: string, keyframes = '["-80%", "80%"]', duration = 0.5) => JSON.stringify([
      { path: "package.json", content: '{"dependencies":{"framer-motion":"^12"}}' },
      { path: "app/globals.css", content: "a:hover::after { animation: shimmer 0.5s; }" },
      { path: "app/page.tsx", content: `import { motion } from "framer-motion";
        const reflection = "absolute bg-[linear-gradient(90deg,transparent,white,transparent)]";
        const variants = { rest: { x: "-80%" }, sweep: { x: ${keyframes}, transition: { duration: ${duration} } } };
        export default function Page() {
          return <motion.a href="#priser" initial="rest" animate="rest" whileHover=${hover}>
            Se priser
            <span aria-hidden="true"><motion.span className={reflection} variants={variants} /></span>
          </motion.a>;
        }` },
    ]);
    const assess = (filesJson: string) => assessMotionLibrarySource({ ...input, filesJson });
    expect(assess(files('"sweep"'))).toBe("passed");
    expect(assess(files("{{ scale: 1 }}"))).toBe("unverified");
    expect(assess(files('"sweep"', '["-80%", "-80%"]'))).toBe("unverified");
    expect(assess(files('"sweep"', '["-80%", "80%"]', 0))).toBe("unverified");
    expect(assess(files('{true ? undefined : "sweep"}'))).toBe("unverified");
  });

  it.each([
    ["Använd Framer Motion.", "required"],
    ["Använd Framer Motion eller CSS.", undefined],
    ["Använd Framer Motion om du vill.", undefined],
    ["Använd gärna Framer Motion.", undefined],
    ["Du kan använda Framer Motion.", undefined],
    ["Använd inte Framer Motion.", undefined],
  ])("reads the technology clause %s", (prompt, expected) => {
    expect(readRequestedMotionLibrary(prompt)).toBe(expected);
  });
});
