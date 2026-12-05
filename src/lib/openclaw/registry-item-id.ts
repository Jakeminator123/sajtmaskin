import { z } from "zod";
import type shadcnConfig from "../../../components.json";
import { MAX_REGISTRY_ITEM_NAME_CHARS, OFFICIAL_REGISTRY, registryDescriptorsFor } from "@/lib/shadcn/registry-descriptors";

export type ComponentProposalNamespace = typeof OFFICIAL_REGISTRY | keyof typeof shadcnConfig.registries;

/** Förslag och signerade kvittenser använder samma register och miljö som katalogen. */
export const COMPONENT_PROPOSAL_NAMESPACES: readonly ComponentProposalNamespace[] =
  registryDescriptorsFor("propose")
    .map(({ namespace }) => namespace as ComponentProposalNamespace)
    .concat(OFFICIAL_REGISTRY)
    .sort();

const COMPONENT_ID = new RegExp(
  `^(?:${COMPONENT_PROPOSAL_NAMESPACES.join("|")})/[a-z0-9][a-z0-9-]{0,${MAX_REGISTRY_ITEM_NAME_CHARS - 1}}$`,
);

/** `@register/namn` för en post i ett tillåtet register. */
export const componentIdSchema = z.string().regex(COMPONENT_ID);

export function componentNamespaceOf(id: string): ComponentProposalNamespace | null {
  return COMPONENT_PROPOSAL_NAMESPACES.find((namespace) => id.startsWith(`${namespace}/`)) ?? null;
}
