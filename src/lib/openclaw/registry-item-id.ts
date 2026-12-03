import { z } from "zod";

/**
 * Register vars poster får förekomma i Sajtagentens förslag och i en signerad
 * kvittens. Låst mot registerdeskriptorn i `component-proposal.test.ts`.
 */
export const COMPONENT_PROPOSAL_NAMESPACES = [
  "@sajtmaskin",
  "@shadcn",
  "@shadcnblocks",
  "@tailark-oss",
] as const;

export type ComponentProposalNamespace = (typeof COMPONENT_PROPOSAL_NAMESPACES)[number];

const COMPONENT_ID = new RegExp(`^(?:${COMPONENT_PROPOSAL_NAMESPACES.join("|")})/[a-z0-9][a-z0-9-]{0,80}$`);

/** `@register/namn` för en post i ett tillåtet register. */
export const componentIdSchema = z.string().regex(COMPONENT_ID);

export function componentNamespaceOf(id: string): ComponentProposalNamespace | null {
  return COMPONENT_PROPOSAL_NAMESPACES.find((namespace) => id.startsWith(`${namespace}/`)) ?? null;
}
