/**
 * Registersökning för Sajtagenten: `search_components`.
 *
 * `propose_components` låter servern ranka registren mot agentens sökfraser,
 * men agenten ser aldrig vad som kom tillbaka. Med `search_components` får
 * den träffarna framför sig innan den föreslår: klienten frågar förslags-
 * katalogen (ägarverifierat, utan modellanrop) och skickar tillbaka träffarna
 * som en intern tur `[Registerträffar] …`. Agenten väljer sedan exakta
 * register-id:n med skäl i ett `propose_components`.
 *
 * Ren läsning. Samma katalog som förslagsytan, så ett id agenten ser här går
 * alltid att slå upp där. Rundorna delar tak med `read_files` per kundfråga.
 *
 * Klientsäker modul: inga Node-importer.
 */
import { z } from "zod";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "./message-validation";
import { componentIdSchema } from "./registry-item-id";

export const COMPONENT_SEARCH_MAX_QUERIES = 3;
export const COMPONENT_SEARCH_MAX_HITS_PER_QUERY = 6;
/** Register som en sökning kan begränsas till (`registries`). */
export const COMPONENT_SEARCH_MAX_REGISTRIES = 6;
const QUERY_MAX_CHARS = 80;
const HIT_DESCRIPTION_MAX_CHARS = 140;
const REGISTRY_NAMESPACE = /^@[a-z0-9][a-z0-9_-]{0,63}$/u;

export const componentSearchRegistrySchema = z.string().regex(REGISTRY_NAMESPACE);

/** Prefix för den interna turen; `agent-message-kind.ts` visar den som statusrad. */
export const COMPONENT_SEARCH_TURN_PREFIX = "[Registerträffar]";

/**
 * Åtgärdsblocket. Tolerant som `propose_components`: ogiltiga sökfraser faller
 * bort, men minst en användbar måste finnas.
 */
export const searchComponentsActionSchema = z.object({
  type: z.literal("search_components"),
  queries: z.array(z.unknown()).max(12).transform((entries) => {
    const valid = entries.flatMap((entry) => {
      const text = typeof entry === "string" ? entry.replace(/\s+/g, " ").trim() : "";
      return text.length >= 2 && text.length <= QUERY_MAX_CHARS ? [text] : [];
    });
    return [...new Set(valid)].slice(0, COMPONENT_SEARCH_MAX_QUERIES);
  }).refine((queries) => queries.length > 0),
  /**
   * Valfritt: sök bara i dessa register ("@shadcn", "@tailark-oss" …). Servern
   * söker bara i påslagna register och säger vilka den hoppade över. Ett ensamt
   * namn och namn utan @ tas emot; en lång lista kortas i stället för att
   * kastas. Saknas användbara namn söker servern i alla påslagna register.
   */
  registries: z.union([z.string(), z.array(z.unknown())]).optional().catch(undefined).transform((value) => {
    const entries = typeof value === "string" ? [value] : (value ?? []).slice(0, 12);
    const valid = entries.flatMap((entry) => {
      const name = typeof entry === "string" ? entry.trim().toLowerCase() : "";
      const namespace = name.startsWith("@") ? name : `@${name}`;
      return REGISTRY_NAMESPACE.test(namespace) ? [namespace] : [];
    });
    const unique = [...new Set(valid)].slice(0, COMPONENT_SEARCH_MAX_REGISTRIES);
    return unique.length ? unique : undefined;
  }),
  reason: z.string().trim().max(200).optional().catch(undefined),
});

export type OpenClawSearchComponentsAction = z.infer<typeof searchComponentsActionSchema>;

export function parseSearchComponentsAction(value: unknown): OpenClawSearchComponentsAction | null {
  const parsed = searchComponentsActionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const componentSearchHitSchema = z.strictObject({
  id: componentIdSchema,
  title: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
  category: z.string().max(60).optional(),
  /** `verified` = Sajtmaskins eget block med exakt installation; annars förlaga. */
  installMode: z.enum(["verified", "reference"]),
});

export type ComponentSearchHit = z.infer<typeof componentSearchHitSchema>;

export const componentSearchResultSchema = z.strictObject({
  query: z.string().min(1).max(QUERY_MAX_CHARS),
  hits: z.array(componentSearchHitSchema).max(COMPONENT_SEARCH_MAX_HITS_PER_QUERY),
});

export type ComponentSearchResult = z.infer<typeof componentSearchResultSchema>;

export function parseComponentSearchResults(value: unknown): ComponentSearchResult[] | null {
  const parsed = z.array(componentSearchResultSchema).max(COMPONENT_SEARCH_MAX_QUERIES).safeParse(value);
  return parsed.success ? parsed.data : null;
}

const TURN_INTRO =
  `${COMPONENT_SEARCH_TURN_PREFIX} Här är registrens träffar för dina sökfraser. ` +
  "Välj de två till fyra som bäst passar kundens behov och svara med propose_components: " +
  "lägg deras exakta id i candidates med ett kort skäl till kunden, och kundens detaljönskemål " +
  "(antal, färger, texter) i customization. Använd bara id:n ur listan.";

function clip(text: string | undefined, max: number): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

function hitLine(hit: ComponentSearchHit): string {
  const parts = [
    hit.id,
    clip(hit.title, 80),
    ...(hit.category ? [hit.category] : []),
    hit.installMode === "verified" ? "eget block som kan installeras exakt" : "förlaga som byggs om",
    ...(hit.description ? [clip(hit.description, HIT_DESCRIPTION_MAX_CHARS)] : []),
  ];
  return `- ${parts.join(" | ")}`;
}

/**
 * Den interna turen modellen får tillbaka. Raderna är korta och antalet är
 * begränsat av schemat, så turen ryms under chat-transportens tak per
 * meddelande; klippningen sist är bara ett skydd och låses av ett test.
 */
export function buildComponentSearchTurn(
  results: readonly ComponentSearchResult[],
  options: { ignoredRegistries?: readonly string[] } = {},
): string {
  const ignored = options.ignoredRegistries?.length
    ? `Inte påslagna i Sajtmaskin, så sökningen hoppade över dem: ${options.ignoredRegistries.join(", ")}. ` +
      "Föreslå inga block därifrån."
    : null;
  const total = results.reduce((sum, result) => sum + result.hits.length, 0);
  if (total === 0) {
    return [`${COMPONENT_SEARCH_TURN_PREFIX} Inga träffar i registren för ${results
      .map((result) => `"${result.query}"`).join(", ") || "sökfraserna"}.`, ignored,
    "Pröva en gång till med kortare engelska ord för blocktypen (till exempel \"bar chart\", \"pricing\", \"timeline\") " +
      "eller utan registries, eller säg rakt ut att registren saknar ett passande block och erbjud ett vanligt bygge."]
      .filter(Boolean).join(" ");
  }
  const sections = results.map((result) =>
    result.hits.length
      ? [`Sökfras "${result.query}":`, ...result.hits.map(hitLine)].join("\n")
      : `Sökfras "${result.query}": inga träffar.`);
  return [TURN_INTRO, ...(ignored ? [ignored] : []), ...sections].join("\n\n").slice(0, OPENCLAW_CHAT_MAX_CONTENT_CHARS);
}

/** Svarets `ignoredRegistries`: bara giltiga registernamn, annars inget. */
export function parseIgnoredRegistries(value: unknown): string[] {
  const parsed = z.array(componentSearchRegistrySchema).max(COMPONENT_SEARCH_MAX_REGISTRIES).safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** Beskedet när katalogen inte gick att nå: agenten får föreslå med sökfraser i stället. */
export function buildComponentSearchUnavailableTurn(): string {
  return `${COMPONENT_SEARCH_TURN_PREFIX} Registren gick inte att söka i just nu. ` +
    "Svara med propose_components och lägg dina sökfraser i queries, så slår servern upp blocken åt kunden.";
}

/** Beskedet när det delade rundtaket för uppslag är nått och agenten bad om en sökning till. */
export function buildComponentSearchLimitTurn(): string {
  return `${COMPONENT_SEARCH_TURN_PREFIX} Gränsen för uppslag per fråga är nådd. ` +
    "Svara nu med propose_components utifrån träffarna du redan har fått, eller säg att registren saknar ett passande block.";
}
