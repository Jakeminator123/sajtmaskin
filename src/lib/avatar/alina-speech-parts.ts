/**
 * The scene's own split of a reply into speech requests (`speechParts` in
 * `public/video/alina/presenter-v2/SCEN/studio.js`): markdown links become
 * their text, `*_`#` go, whitespace collapses, and a text over 450 characters
 * is split at the last sentence end (or space) before the limit. The scene
 * posts each part to `/api/alina/speech` on its own, so the campaign page's
 * speech route (H30 PR B) compares a request with these parts. Locked to the
 * shipped scene in `alina-scene.test.ts`.
 *
 * Client-safe: no imports.
 */
export function alinaSpeechParts(text: string): string[] {
  let remaining = text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const parts: string[] = [];
  while (remaining.length > 450) {
    const head = remaining.slice(0, 450);
    const stops = [...head.matchAll(/[.!?](?=\s)/g)];
    const sentence = stops.at(-1)?.index;
    const space = head.lastIndexOf(" ");
    const end = sentence !== undefined ? sentence + 1 : space > 0 ? space : head.length;
    parts.push(remaining.slice(0, end).trim());
    remaining = remaining.slice(end).trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}
