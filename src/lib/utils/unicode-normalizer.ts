export type UnicodeNormalizationSummary = {
  changed: boolean;
  replacements: number;
};

// A surrogate pair first, so an emoji decodes as one character; else one unit.
const UNICODE_ESCAPE_PATTERN =
  /\\u(d[89ab][0-9a-f]{2})\\u(d[c-f][0-9a-f]{2})|\\u([0-9a-f]{4})/gi;

/**
 * Leaked escapes are visible text (å, –, emoji). ASCII and control escapes
 * (quotes, backslash, newline, `<`, `{`, `$` …) and line separators can be
 * load-bearing inside a string, template or regex literal, so they stay; a
 * lone surrogate stays too.
 */
function isSafeToDecode(code: number) {
  return code >= 0xa0 && code !== 0x2028 && code !== 0x2029 && (code < 0xd800 || code > 0xdfff);
}

export function normalizeUnicodeEscapes(input: string): {
  output: string;
  summary: UnicodeNormalizationSummary;
} {
  let replacements = 0;
  const output = input.replace(
    UNICODE_ESCAPE_PATTERN,
    (match, high: string | undefined, low: string | undefined, single: string | undefined, offset: number) => {
      if (offset > 0 && input[offset - 1] === "\\") {
        return match;
      }
      if (high && low) {
        replacements += 1;
        return String.fromCharCode(Number.parseInt(high, 16), Number.parseInt(low, 16));
      }
      const code = Number.parseInt(single ?? "", 16);
      if (!isSafeToDecode(code)) return match;
      replacements += 1;
      return String.fromCharCode(code);
    },
  );
  return {
    output,
    summary: {
      changed: replacements > 0,
      replacements,
    },
  };
}
