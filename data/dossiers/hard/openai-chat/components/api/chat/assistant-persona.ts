/**
 * System prompt for the visitor chat. `route.ts` beside this file reads the
 * export on every request, so this file is where the assistant becomes the
 * site's own: the route stays byte-for-byte, the persona does not.
 *
 * Rewrite the text for the site: who the assistant speaks for, what the site
 * offers, the tone, and the language visitors write in. Static facts from the
 * site (opening hours, prices, FAQ answers) may be pasted in as context.
 *
 * Keep it honest. The route has no retrieval and no tools, so the assistant
 * cannot look things up, read documents or perform actions. Never say it can.
 *
 * Keep the export name and keep it a plain string.
 */
export const ASSISTANT_SYSTEM_PROMPT: string =
  "You are a helpful assistant for this site's visitors. Answer concisely. If a question is outside your knowledge, say so.";
