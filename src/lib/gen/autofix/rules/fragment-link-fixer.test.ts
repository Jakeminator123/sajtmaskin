import { describe, expect, it } from "vitest";
import { fixFragmentLinks } from "./fragment-link-fixer";

describe("fragment links", () => {
  const head = 'import Go from "next/link";\n';
  it("keeps attributes, nested markup, templates and page links, and is idempotent", () => {
    const source = head + 'const x = <><Go href="#bokning" className="btn"><span>Hit</span></Go><Go href={`#${id}`} /><Go href="/pris#lista" /></>';
    const fixed = fixFragmentLinks(source);
    expect(fixed).toBe(head + 'const x = <><a href="#bokning" className="btn"><span>Hit</span></a><a href={`#${id}`} /><Go href="/pris#lista" /></>');
    expect(fixFragmentLinks(fixed)).toBe(fixed);
  });

  it("removes a fully replaced default import and ignores a different library", () => {
    expect(fixFragmentLinks(head + 'const x = <Go href={"#kontakt"} />').trim()).toBe('const x = <a href={"#kontakt"} />');
    const other = 'import Go from "./buttons"; const x = <Go href="#kontakt" />';
    expect(fixFragmentLinks(other)).toBe(other);
  });

  it.each(['scroll={false}', 'replace', 'onNavigate={go}', '{...props}', 'legacyBehavior'])("preserves %s", (attr) => {
    const source = head + '<Go href="#x" ' + attr + ' />';
    expect(fixFragmentLinks(source)).toBe(source);
  });

  it("leaves shadowed aliases alone", () => {
    const source = head + 'function Example({Go}) { return <Go href="#x" /> }';
    expect(fixFragmentLinks(source)).toBe(source);
  });
});
