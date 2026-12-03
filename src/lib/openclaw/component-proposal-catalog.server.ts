/**
 * Produktionsbindningen av förslagskatalogen mot registren.
 *
 * `@sajtmaskin` läses i processen (samma kod som versionen kör), aldrig över
 * publik HTTP. Övriga register går genom registerdeskriptorn.
 */
import { buildRegistryItem } from "@/lib/sajtmaskin-registry/registry";
import type { ComponentCatalog, ComponentCatalogItem } from "./component-proposal.server";

const SAJTMASKIN_PREFIX = "@sajtmaskin/";

function readSajtmaskinItem(id: string): ComponentCatalogItem | null {
  const item = buildRegistryItem(id.slice(SAJTMASKIN_PREFIX.length));
  if (!item) return null;
  return {
    id,
    title: item.title ?? item.name,
    ...(item.description && { description: item.description }),
  };
}

export function createComponentCatalog(): ComponentCatalog {
  return {
    async read(id) {
      if (id.startsWith(SAJTMASKIN_PREFIX)) return readSajtmaskinItem(id);
      return null;
    },
    async search() {
      return [];
    },
  };
}
