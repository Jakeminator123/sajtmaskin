/**
 * The order text a start from a confirmed revision builds (L2 PR C): the
 * customer's own text, then a labelled block with what they confirmed in their
 * own words (`basis.requirements`). The server's brief reads only the order
 * text, so the requirements travel there. The capacity check at confirmation
 * (`capacity.ts`, transport `init-choices`) counts this same text, so the start
 * never builds on a cut one. Without requirements the text is the prompt
 * unchanged, and so is its capacity report. Pure and client-safe.
 */
import type { PreparationBasisV1 } from "./types";

export const PREPARED_REQUIREMENTS_HEADING = "Kundens krav ur det bekräftade byggunderlaget";

const bullets = (items: readonly string[]) => items.map((item) => `- ${item}`);

/** The customer's requirements as labelled sections, or `null` when there are none. */
export function formatPreparedRequirements(requirements: PreparationBasisV1["requirements"]): string | null {
  const sections = [
    requirements.goals.length > 0 && ["Mål:", ...bullets(requirements.goals)],
    requirements.tone && [
      "Ton (ett tillägg: det valda uttrycket och den valda stilen gäller vid konflikt):",
      ...bullets([requirements.tone]),
    ],
    requirements.include.length > 0 && [
      "Ska med (innehåll på sajten; funktioner kommer bara från valda byggblock):",
      ...bullets(requirements.include),
    ],
    requirements.exclude.length > 0 && [
      "Ska inte med (gäller inte de valda byggblocken):",
      ...bullets(requirements.exclude),
    ],
  ].filter((section): section is string[] => Array.isArray(section));
  if (sections.length === 0) return null;
  return [`${PREPARED_REQUIREMENTS_HEADING}:`, ...sections.map((lines) => lines.join("\n"))].join("\n\n");
}

/** The confirmed order text with the requirements block; the prompt itself when there are none. */
export function preparedOrderText(basis: Pick<PreparationBasisV1, "prompt" | "requirements">): string {
  const block = formatPreparedRequirements(basis.requirements);
  return block ? `${basis.prompt.trim()}\n\n${block}` : basis.prompt;
}
