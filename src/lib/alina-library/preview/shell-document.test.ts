import { describe, expect, it } from "vitest";
import { getBaselinePackagePins } from "@/lib/gen/export/project-scaffold";
import { PREVIEW_MESSAGE } from "./protocol";
import {
  buildPreviewShellDocument,
  buildPreviewShellScript,
  PREVIEW_PACKAGE_PINS,
  PREVIEW_TAILWIND_URL,
} from "./shell-document";

describe("preview shell document", () => {
  it("pins exactly the customer-project baseline versions", () => {
    const baseline = getBaselinePackagePins();
    for (const [name, version] of Object.entries(PREVIEW_PACKAGE_PINS)) {
      expect({ name, version }).toEqual({ name, version: baseline[name] });
    }
  });

  it("is a static document: Tailwind before the runtime, no import map until the runtime injects one", () => {
    const html = buildPreviewShellDocument();
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).not.toContain('type="importmap"');
    expect(html).not.toContain('type="module"');
    expect(html.indexOf(PREVIEW_TAILWIND_URL)).toBeGreaterThan(0);
    expect(html.indexOf(PREVIEW_TAILWIND_URL)).toBeLessThan(html.indexOf("<script>("));
    expect(html).toContain('<style type="text/tailwindcss" id="sm-theme">');
    expect(html).toContain('<style id="sm-motion-off" media="not all">');
    expect(html).toContain('<div id="sm-root"');
    // One inline runtime script, closed exactly once.
    expect(html.match(/<\/script>/g)).toHaveLength(2);
  });

  it("produces a runtime script that compiles and carries the protocol names", () => {
    const script = buildPreviewShellScript();
    expect(() => new Function(script)).not.toThrow();
    for (const type of Object.values(PREVIEW_MESSAGE)) expect(script).toContain(type);
    expect(script).toContain("https://esm.sh/sucrase@3.35.1");
  });
});
