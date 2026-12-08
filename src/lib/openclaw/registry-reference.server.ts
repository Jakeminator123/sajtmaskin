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
 *
 * Kundens sida och placering är en del av ordern, inte en förhoppning:
 * instruktionen pekar ut sidans faktiska fil i den sparade versionen och säger
 * exakt var blocket ska in. Registry-add-promptens egna standardrader
 * ("längst ner på startsidan", "behåll allt innehåll") skulle annars säga
 * emot en order om att ersätta en sektion på en undersida.
 */
import { buildPromptSourceMessage } from "@/lib/builder/prompt-builder";
import { findAppRouterPageFiles } from "@/lib/gen/route-plan/path-utils";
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
 * Källan för ett accepterat referensblock, eller `null` när registret inte
 * lämnar någon källkod (okänt block, nätfel, timeout, docs-only-svar).
 * Läses före lås och krediter, så ett oläsbart block aldrig startar ett bygge.
 */
export async function readRegistryReferenceSource(
  reference: AcceptedRegistryReference,
  options: { signal?: AbortSignal; read?: RegistryReferenceSourceReader } = {},
): Promise<ShadcnRegistryItem | null> {
  return readRegistryItemSourceById(reference.itemId, options);
}

/** Samma läsning per register-id, för Alinas `view_component` och förlagor i `start_build` (B4). */
export async function readRegistryItemSourceById(
  itemId: string,
  options: { signal?: AbortSignal; read?: RegistryReferenceSourceReader } = {},
): Promise<ShadcnRegistryItem | null> {
  const namespace = componentNamespaceOf(itemId);
  if (!namespace) return null;
  const name = itemId.slice(namespace.length + 1);
  const timeout = AbortSignal.timeout(SOURCE_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let item: ShadcnRegistryItem | null;
  try {
    item = await (options.read ?? readSource)(namespace, name, signal);
  } catch {
    return null;
  }
  return item?.files?.some((file) => typeof file.content === "string" && file.content.trim()) ? item : null;
}

/** Sidfilen för orderns sida i den sparade versionen. `null` när sidan saknas eller är tvetydig. */
export function resolveRegistryReferencePagePath(
  reference: Pick<AcceptedRegistryReference, "route">,
  previousFiles: readonly { path: string }[],
): string | null {
  const pages = findAppRouterPageFiles(previousFiles, reference.route);
  return pages.length === 1 ? pages[0].path : null;
}

/** Kundens etikett som en rad promptdata: inga backticks, citattecken eller radbrytningar. */
function promptLabel(value: string): string {
  return value.replace(/[`"“”\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

const SECTION_NAMES: Record<AcceptedRegistryReference["section"], string | null> = {
  Hero: "hero", Meny: "menu", Priser: "pricing", FAQ: "FAQ", Omdömen: "testimonials", Kontakt: "contact",
  Galleri: "gallery", CTA: "call-to-action", Navigering: "navigation", Sidfot: "footer", Annat: null,
};

/**
 * Var blocket ska in, som en instruktion byggmodellen inte kan läsa på två
 * sätt: vilken sida (med filens sökväg när den finns) och vilket läge.
 */
export function registryReferencePlacementInstruction(
  reference: Pick<AcceptedRegistryReference, "route" | "section" | "placement">,
  pagePath: string | null,
): string {
  const { route, placement } = reference;
  const page = pagePath
    ? `the page for route ${route} (\`${pagePath}\`)`
    : `the page for route ${route}`;
  const scope = [
    `PLACEMENT (chosen by the customer, binding): work on ${page}.`,
    route === "/"
      ? "Do NOT add the block to any other route."
      : "Do NOT add the block to the homepage or to any other route.",
    ...(pagePath ? [] : [
      "That route has no page file in the current project: create it as an App Router page that follows the site's existing layout and navigation, and place the block there.",
    ]),
  ].join(" ");
  const anchor = placement?.anchor ? promptLabel(placement.anchor) : "";
  const sectionName = SECTION_NAMES[reference.section];
  const target = anchor
    ? `the existing section "${anchor}"`
    : sectionName ? `the existing ${sectionName} section` : "the most similar existing section";
  const labelHint = anchor
    ? ` "${anchor}" is the customer's name for that section: match it against the section's heading text, id or component name.`
    : "";
  const keepRest = "Keep ALL existing sections of the page intact and in their current order.";
  switch (placement?.mode) {
    case "replace":
      return `${scope} REPLACE ${target} on that page with this block: render the block at exactly that position and remove the old section's markup.${labelHint} Carry the old section's \`id\` anchor and the customer's facts (texts, prices, links) over to the block. Leave every other section of the page unchanged.`;
    case "after":
      return `${scope} Insert the block as a NEW SECTION IMMEDIATELY AFTER ${target} on that page.${labelHint} ${keepRest}`;
    case "top":
      return `${scope} Insert the block as a NEW SECTION at the very top of that page's content, before its first section and below the shared site header or navigation. ${keepRest}`;
    case "bottom":
      return `${scope} Insert the block as a NEW SECTION at the end of that page's content, after its last section and before the shared site footer. ${keepRest}`;
    default:
      return `${scope} Insert the block as a NEW SECTION where it fits best in that page's reading order. ${keepRest}`;
  }
}

export interface RegistryReferenceInstructions {
  /** Läggs sist i byggprompten, efter kundens order. */
  instructions: string;
  /** Sidfilen ordern gäller, när den finns i den sparade versionen. Fästs i filkontexten. */
  pagePath: string | null;
}

/**
 * Bygginstruktionen för ett accepterat referensblock mot den sparade
 * versionens filer: källan som förlaga, och kundens sida och placering som
 * bindande instruktion.
 */
export function buildRegistryReferenceInstructions(
  reference: AcceptedRegistryReference,
  item: ShadcnRegistryItem,
  previousFiles: readonly { path: string }[],
): RegistryReferenceInstructions {
  const namespace = componentNamespaceOf(reference.itemId) ?? "";
  const name = reference.itemId.slice(namespace.length + 1);
  const pagePath = resolveRegistryReferencePagePath(reference, previousFiles);
  const instructions = buildPromptSourceMessage(
    {
      kind: "shadcn-item", name, registry: namespace, title: reference.title, registryItem: item,
      placement: reference.placement?.mode === "replace" ? "replace-section" : reference.placement?.mode ?? "bottom",
      placementInstruction: registryReferencePlacementInstruction(reference, pagePath),
    },
    {
      placementLabel: `${reference.route}, ${describeComponentPlacement(reference.placement)}`,
      anchorLabel: reference.placement?.anchor ?? null,
    },
  ).message;
  return { instructions, pagePath };
}
