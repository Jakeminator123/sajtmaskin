import { describe, expect, it } from "vitest";
import { normalizeUnicodeEscapes } from "./unicode-normalizer";

describe("normalizeUnicodeEscapes", () => {
  it("decodes leaked escapes for visible non-ASCII text", () => {
    const { output, summary } = normalizeUnicodeEscapes("<p>Kontakta oss p\\u00e5 telefon \\u2013 snabbt</p>");
    expect(output).toBe("<p>Kontakta oss på telefon – snabbt</p>");
    expect(summary).toEqual({ changed: true, replacements: 2 });
  });

  it("decodes a surrogate pair as one character", () => {
    const { output, summary } = normalizeUnicodeEscapes('const icon = "\\ud83d\\ude00";');
    expect(output).toBe('const icon = "😀";');
    expect(summary.replacements).toBe(1);
  });

  it.each([
    ['const s = "say \\u0022hi\\u0022";', "escaped double quote in a string literal"],
    ["const s = 'it\\u0027s';", "escaped single quote"],
    ['const s = "a\\u005cb";', "escaped backslash"],
    ['const s = "line\\u000anext";', "escaped newline in a one-line literal"],
    ["<p>\\u003cdiv\\u003e</p>", "angle brackets in JSX text"],
    ["const s = `\\u0024{x}`;", "dollar sign in a template literal"],
    ["const re = /[\\u2028\\u2029]/;", "line separators in a regex literal"],
    ['const s = "\\ud83d";', "lone surrogate"],
    ['const s = "\\\\u00e5";', "escaped backslash before u (literal text)"],
  ])("leaves %s untouched (%s)", (input) => {
    const { output, summary } = normalizeUnicodeEscapes(input);
    expect(output).toBe(input);
    expect(summary).toEqual({ changed: false, replacements: 0 });
  });
});
