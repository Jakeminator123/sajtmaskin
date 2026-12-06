import { describe, expect, it } from "vitest";
import { detectTruncationSign } from "./file-completeness";

describe("detectTruncationSign", () => {
  it("accepts a complete file", () => {
    const content = `export function Card({ title }: { title: string }) {\n  return <div className="card">{title}</div>;\n}\n`;
    expect(detectTruncationSign({ path: "card.tsx", content })).toBeNull();
  });

  it("reports a file that ends before its braces close", () => {
    const content = `export function Card() {\n  return (\n    <div className="card">`;
    expect(detectTruncationSign({ path: "card.tsx", content })).toBe("invalid_syntax");
  });

  it.each([
    ["line comment", `export const a = 1;\n// ... rest of the file unchanged`],
    ["block comment", `export const a = 1;\n/* remaining code unchanged */`],
    ["bare ellipsis", `export const a = 1;\n...`],
  ])("reports an abbreviation marker at the end (%s)", (_label, content) => {
    expect(detectTruncationSign({ path: "card.tsx", content })).toBe("ellipsis_or_rest_unchanged_tail");
  });

  it("accepts delimiters inside literals, regular expressions and comments", () => {
    const content = [
      `const a = "{ [ (";`,
      "const b = `) ] }`;",
      `// { unbalanced on purpose`,
      `/* ( */`,
      `export const c = [a, b, /[{(]/];`,
    ].join("\n");
    expect(detectTruncationSign({ path: "card.ts", content })).toBeNull();
  });

  it.each([
    ["app/page.js", "export default () => <main>Text</main>;"],
    ["tsconfig.json", '{ "files": [ /* comment */ ] }'],
    ["public/text.md", "Example..."],
    ["app/page.tsx", "export default () => <main>What remains...</main>;"],
  ])("accepts valid syntax and prose in %s", (path, content) => {
    expect(detectTruncationSign({ path, content })).toBeNull();
  });

  it.each([
    ["app/page.tsx", "export default () => <main>Unclosed"],
    ["lib/data.ts", 'export const text = "unclosed'],
    ["app/globals.css", "main { display: grid;"],
    ["package.json", '{"dependencies": {'],
  ])("reports an incomplete %s", (path, content) => {
    expect(detectTruncationSign({ path, content })).toBe("invalid_syntax");
  });
});
