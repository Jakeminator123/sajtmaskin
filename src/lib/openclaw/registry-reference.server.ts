/**
 * Referensvägen för ett valt registerblock.
 *
 * Kunden har valt ett block i förslagsytan som saknar verifierad
 * installation. Motorn läser då blockets källa på servern (registernyckeln
 * lämnar aldrig servern) och lägger den som förlaga efter kundens order, med
 * samma registry-add-prompt som manuell insättning från Bläddra.
 *
 * Går källan inte att läsa byggs ingenting: kunden valde en bestämd förlaga
 * och ska inte få något annat under samma namn.
 */
import { buildPromptSourceMessage } from "@/lib/builder/prompt-builder";
import { readRegistryItemSource } from "@/lib/shadcn/community-registry-fetch";
import { OFFICIAL_REGISTRY } from "@/lib/shadcn/registry-descriptors";
import { fetchRegistryItemWithOptions } from "@/lib/shadcn/registry-service";
import type { ShadcnRegistryItem } from "@/lib/shadcn/registry-types";
import { describeComponentPlacement, type AcceptedRegistryReference } from "./component-proposal";
import { componentNamespaceOf } from "./registry-item-id";

const SOURCE_TIMEOUT_MS = 8_000;

export type RegistryReferenceSourceReader = (
  namespace: string,
  name: string,
  signal: AbortSignal,
) => Promise<ShadcnRegistryItem | null>;

const readSource: RegistryReferenceSourceReader = (namespace, name, signal) =>
  namespace === OFFICIAL_REGISTRY
    ? fetchRegistryItemWithOptions(name, undefined, { signal })
    : readRegistryItemSource(namespace, name, { signal });

/**
 * Bygginstruktionen för ett accepterat referensblock, eller `null` när
 * registret inte lämnar någon källkod (okänt block, nätfel, timeout,
 * docs-only-svar).
 */
export async function readRegistryReferenceInstructions(
  reference: AcceptedRegistryReference,
  options: { signal?: AbortSignal; read?: RegistryReferenceSourceReader } = {},
): Promise<string | null> {
  const namespace = componentNamespaceOf(reference.itemId);
  if (!namespace) return null;
  const name = reference.itemId.slice(namespace.length + 1);
  const timeout = AbortSignal.timeout(SOURCE_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let item: ShadcnRegistryItem | null;
  try {
    item = await (options.read ?? readSource)(namespace, name, signal);
  } catch {
    return null;
  }
  if (!item?.files?.some((file) => typeof file.content === "string" && file.content.trim())) return null;
  return buildPromptSourceMessage(
    { kind: "shadcn-item", name, registry: namespace, title: reference.title, registryItem: item },
    {
      placementLabel: `${reference.route}, ${describeComponentPlacement(reference.placement)}`,
      anchorLabel: reference.placement?.anchor ?? null,
    },
  ).message;
}
