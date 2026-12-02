// @vitest-environment node

import { describe, expect, it } from "vitest";
import { serializeCodeProject } from "@/lib/gen/parser";
import { validateGeneratedCode } from "./validate-syntax";

describe("validateGeneratedCode for App Router entries", () => {
  it.each(["app/page.js", "src/app/layout.js", "components/kontakt.js"])("accepts JSX in %s", async (path) => {
    const content = serializeCodeProject([
      { path, language: "js", content: "export default function Page() { return <main>Hej</main>; }" },
    ]);
    expect(await validateGeneratedCode(content)).toMatchObject({ valid: true, errors: [] });
  });

  it.each(["app/page.js", "src/app/page.jsx"])("rejects TypeScript syntax in %s", async (path) => {
    const content = serializeCodeProject([
      { path, language: "jsx", content: "export default function Page(): string { return 'Hej'; }" },
    ]);
    const result = await validateGeneratedCode(content);
    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({ file: path }));
  });
});
