import { describe, expect, it } from "vitest";
import { detectTruncationSign, hasBalancedDelimiters } from "./file-completeness";

describe("detectTruncationSign", () => {
  it("accepts a complete file", () => {
    const content = `export function Card({ title }: { title: string }) {\n  return <div className="card">{title}</div>;\n}\n`;
    expect(detectTruncationSign(content)).toBeNull();
  });

  it("reports a file that ends before its braces close", () => {
    const content = `export function Card() {\n  return (\n    <div className="card">`;
    expect(detectTruncationSign(content)).toBe("unbalanced_delimiters");
  });

  it.each([
    ["line comment", `export const a = 1;\n// ... rest of the file unchanged`],
    ["block comment", `export const a = 1;\n/* remaining code unchanged */`],
    ["bare ellipsis", `export const a = 1;\n...`],
  ])("reports an abbreviation marker at the end (%s)", (_label, content) => {
    expect(detectTruncationSign(content)).toBe("ellipsis_or_rest_unchanged_tail");
  });

  it("ignores delimiters inside strings, template literals and comments", () => {
    const content = [
      `const a = "{ [ (";`,
      "const b = `) ] }`;",
      `// { unbalanced on purpose`,
      `/* ( */`,
      `export const c = [a, b];`,
    ].join("\n");
    expect(hasBalancedDelimiters(content)).toBe(true);
  });
});
