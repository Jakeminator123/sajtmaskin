import { describe, expect, it } from "vitest";
import { parseCodeProject, serializeCodeProject } from "@/lib/gen/parser";
import { runAutoFix } from "../pipeline";
import { fixSvgSeededNoise } from "./svg-seeded-noise-fixer";

const file = "components/artwork.tsx";
const seededArt = [
  "function grain(n: number) {",
  "  const scaled = Math.sin(n * 57.1 + 4.7) * 43758.5453;",
  "  return scaled - Math.floor(scaled);",
  "}",
  "export default function Artwork() {",
  "  return <svg><g>{Array.from({ length: 10 }, (_, i) => {",
  "    const y = 113 + grain(i + 36) * 115;",
  '    return <g key={i}><path d={`M5 ${y}v2h3Z`}/><circle cx={i % 2 ? grain(i) * 3 : 1} cy={y} r={1}/></g>;',
  '  })}</g><path d="M1.00000001 2.10111213H17Z" /></svg>;',
  "}",
].join("\n");

describe("seeded SVG noise autofix", () => {
  it("fixes the shared numeric sample and preserves all SVG commands and drawing code", () => {
    const expected = seededArt.replace(
      "scaled - Math.floor(scaled);",
      "Math.floor((scaled - Math.floor(scaled)) * 1e6) / 1e6;",
    );
    const result = fixSvgSeededNoise(seededArt, file);
    expect(result.code).toBe(expected);
    expect(result.fixes).toMatchObject([{ fixer: "svg-seeded-noise-fixer", category: "mechanical", file }]);
    expect(fixSvgSeededNoise(result.code, file)).toEqual({ code: result.code, fixes: [] });
  });

  it.each([
    ["unrelated illustration", 'export default function Art() { return <svg><path d="M.012345678 1h2" /><circle cy={Math.sin(7)} r="1" /></svg>; }'],
    ["helper used outside SVG", seededArt + "\nexport const businessNumber = grain(1);"],
    ["local shadowing", "const Math = customMath;\n" + seededArt],
    ["alias escapes the local use", seededArt + "\nexport const sample = grain;"],
    ["non-visual event", seededArt.replace("<svg>", "<svg onClick={() => notify(grain(8))}>")],
    ["other JSX under foreignObject", seededArt.replace("<svg>", "<svg><foreignObject><p>{grain(2)}</p></foreignObject>")],
    ["visibility controlled by the seed", seededArt.replace("<svg>", "<svg>{grain(1) > 0.5462071 ? <circle r={7}/> : null}")],
    ["a seed threshold in a coordinate", seededArt.replace("i % 2 ? grain(i) * 3 : 1", "grain(i) > 0.5 ? 7 : 1")],
    ["a visual local that also controls a branch", seededArt.replace("<path d={", "{y > 167 ? <circle r={7}/> : null}<path d={")],
    ["a seed passed through locals to a branch", seededArt.replace("    return <g", "    const visible = y;\n    if (visible > 167) return null;\n    return <g")],
    ["a seed affecting the number of nodes", seededArt.replace("length: 10", "length: grain(1) * 100")],
  ])("preserves %s byte for byte", (_label, code) => {
    expect(fixSvgSeededNoise(code, file)).toEqual({ code, fixes: [] });
  });

  it("uses the normalization through the generation autofix pipeline", async () => {
    const { fixedContent, fixes } = await runAutoFix(serializeCodeProject([{ path: file, content: seededArt, language: "tsx" }]));
    expect(parseCodeProject(fixedContent).files[0].content).toContain("Math.floor((scaled - Math.floor(scaled)) * 1e6)");
    expect(fixes).toEqual(expect.arrayContaining([expect.objectContaining({ fixer: "svg-seeded-noise-fixer" })]));
  });
});
