/**
 * Komponentförslag — Sajtagentens verktyg `propose_components` och det
 * serverlösta förslag som chattkortet och förslagsytan visar.
 *
 * Kontraktet: att visa eller avvisa ett förslag ger noll ändrade projektfiler
 * och noll nya sajtversioner. Först kundens klick på ett alternativ blir en
 * byggorder, antingen som verifierad installation (`registryChoice`, motorn
 * lägger in exakta filer) eller som referens (`registryReference`, motorn
 * hämtar källan på servern och bygger om den för sajten).
 *
 * Klientsäker modul: inga Node-importer. Serverdelen ligger i
 * `component-proposal.server.ts`.
 */
import { z } from "zod";
import { verifiedRegistryChoicesSchema } from "./registry-advice-receipt";
import { registrySourceRevisionSchema } from "./registry-choice";
import { componentIdSchema } from "./registry-item-id";

export { COMPONENT_PROPOSAL_NAMESPACES, componentIdSchema } from "./registry-item-id";

export const COMPONENT_PROPOSAL_SECTIONS = [
  "Hero", "Meny", "Priser", "FAQ", "Omdömen", "Kontakt",
  "Galleri", "CTA", "Navigering", "Sidfot", "Annat",
] as const;

export type ComponentProposalSection = (typeof COMPONENT_PROPOSAL_SECTIONS)[number];

export const COMPONENT_PROPOSAL_MAX_ITEMS = 4;
export const COMPONENT_PROPOSAL_MAX_QUERIES = 3;
/** Längsta anpassning kunden kan skicka med ett valt block. */
export const COMPONENT_CUSTOMIZATION_MAX_CHARS = 300;

/**
 * Kundens detaljönskemål för blocket ("tre staplar i blått, gult och vitt").
 * En rad utan citattecken som bryter ordertexten; tomt blir `undefined`.
 */
export function normalizeComponentCustomization(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").replace(/["“”]/g, "'").trim();
  return text ? text.slice(0, COMPONENT_CUSTOMIZATION_MAX_CHARS).trimEnd() : undefined;
}

const customizationSchema = z.string().min(1).max(COMPONENT_CUSTOMIZATION_MAX_CHARS)
  .refine((text) => normalizeComponentCustomization(text) === text);

export const componentRouteSchema = z.string().max(120)
  .regex(/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/);

export const componentPlacementSchema = z.strictObject({
  mode: z.enum(["replace", "after", "top", "bottom"]),
  anchor: z.string().trim().min(1).max(80).optional(),
});

export type ComponentPlacement = z.infer<typeof componentPlacementSchema>;

const candidateSchema = z.object({
  id: componentIdSchema,
  reason: z.string().trim().max(200).optional(),
});

/**
 * Åtgärdsblocket. Avsiktligt tolerant: okända nycklar släpps och ogiltiga
 * kandidater eller sökfraser faller bort i stället för att hela förslaget
 * avvisas. Det som måste finnas är kundens behov i klartext.
 */
export const proposeComponentsActionSchema = z.object({
  type: z.literal("propose_components"),
  need: z.string().trim().min(3).max(240),
  section: z.enum(COMPONENT_PROPOSAL_SECTIONS).catch("Annat"),
  route: componentRouteSchema.catch("/"),
  placement: componentPlacementSchema.optional().catch(undefined),
  /** Rå text från modellen; `normalizeComponentCustomization` avgör vad som följer med förslaget. */
  customization: z.string().max(2_000).optional().catch(undefined),
  candidates: z.array(z.unknown()).max(12).optional().catch(undefined).transform((entries) => {
    const valid = (entries ?? []).flatMap((entry) => {
      const parsed = candidateSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
    const unique = valid.filter((entry, index) => valid.findIndex((other) => other.id === entry.id) === index);
    return unique.length ? unique.slice(0, COMPONENT_PROPOSAL_MAX_ITEMS) : undefined;
  }),
  queries: z.array(z.unknown()).max(12).optional().catch(undefined).transform((entries) => {
    const valid = (entries ?? []).flatMap((entry) =>
      typeof entry === "string" && entry.trim().length >= 2 && entry.trim().length <= 120 ? [entry.trim()] : []);
    return valid.length ? [...new Set(valid)].slice(0, COMPONENT_PROPOSAL_MAX_QUERIES) : undefined;
  }),
});

export type OpenClawProposeComponentsAction = z.infer<typeof proposeComponentsActionSchema>;

export function parseProposeComponentsAction(value: unknown): OpenClawProposeComponentsAction | null {
  const parsed = proposeComponentsActionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const componentPreviewSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("image"), url: z.string().min(1).max(600) }),
  z.strictObject({ kind: z.literal("frame"), url: z.string().min(1).max(600) }),
  z.strictObject({ kind: z.literal("none") }),
]);

export type ComponentPreview = z.infer<typeof componentPreviewSchema>;

/**
 * `verified`: Sajtmaskins egna block; motorn installerar exakta, signerade
 * filer och modellen ändrar bara sidan. `reference`: källan är förlaga och
 * motorn bygger om den för sajten i en vanlig byggtur.
 */
export const componentInstallModeSchema = z.enum(["verified", "reference"]);

export const componentProposalItemSchema = z.strictObject({
  id: componentIdSchema,
  title: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
  reason: z.string().max(200).optional(),
  category: z.string().max(60).optional(),
  installMode: componentInstallModeSchema,
  preview: componentPreviewSchema,
  sourceRevision: registrySourceRevisionSchema.optional(),
});

export type ComponentProposalItem = z.infer<typeof componentProposalItemSchema>;

/** Kundens egna val i förslagsytan utöver vilket block: plats och anpassning. */
export interface ComponentProposalAdjustments {
  /** Placeringen som stod i ytan vid valet. `undefined` = där blocket passar bäst. */
  placement: ComponentPlacement | undefined;
  /** Kundens anpassning av blocket, redan normaliserad. Tom = ingen. */
  customization?: string;
}

export function sameComponentPlacement(a: ComponentPlacement | undefined, b: ComponentPlacement | undefined): boolean {
  return (a?.mode ?? null) === (b?.mode ?? null) && (a?.anchor ?? null) === (b?.anchor ?? null);
}

/**
 * En verifierad installation byter ut sidans motsvarande sektion på plats.
 * Den kan därför bara bära en placering som betyder just det: ingen angiven
 * plats, eller "i stället för".
 */
export function verifiedInstallCanHonorPlacement(placement: ComponentPlacement | undefined): boolean {
  return !placement || placement.mode === "replace";
}

/**
 * Hur ett alternativ läggs in med kundens justeringar. En verifierad
 * installation lägger in exakta, signerade filer i stället för sidans
 * motsvarande sektion och fyller dem med kundens egna ord; den kan varken
 * anpassas eller läggas på en annan plats. Blocket används därför som
 * förlaga, och byggs om efter kundens ord, när:
 *
 * - kunden har skrivit om anpassningen,
 * - platsen som står i ytan är "överst", "längst ner" eller "efter", också
 *   när den är agentens orörda förslag (den exakta installationen skulle
 *   annars tyst ersätta en sektion i stället), eller
 * - kunden själv har pekat ut en annan sektion att ersätta än den förslaget
 *   gällde.
 *
 * Agentens orörda utkast till anpassning räknas inte som en ändring: kunden
 * har då inte bett om något utöver sin fråga, som den exakta installationen
 * redan bär. Sidan följer med i båda vägarna och påverkar inte valet; en
 * ersättning utan sektionsnamn betyder sidans motsvarande sektion.
 */
export function effectiveInstallMode(
  item: Pick<ComponentProposalItem, "installMode">,
  proposal: Pick<ComponentProposal, "placement" | "customization">,
  adjustments: ComponentProposalAdjustments | undefined,
): ComponentProposalItem["installMode"] {
  if (item.installMode !== "verified") return item.installMode;
  const placement = adjustments ? adjustments.placement : proposal.placement;
  if (!verifiedInstallCanHonorPlacement(placement)) return "reference";
  if (!adjustments) return "verified";
  const rewritten = (adjustments.customization ?? "") !== (proposal.customization ?? "");
  const otherSection = Boolean(placement?.anchor) && !sameComponentPlacement(placement, proposal.placement);
  return rewritten || otherSection ? "reference" : "verified";
}

export const componentProposalIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);

export const componentProposalSchema = z.strictObject({
  /** Samma id som assistentmeddelandet (eller plusknappens försök) som bar förslaget. */
  proposalId: componentProposalIdSchema,
  versionId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
  filesRevision: z.string().regex(/^[a-f0-9]{32}$/).nullable(),
  need: z.string().min(1).max(240),
  section: z.enum(COMPONENT_PROPOSAL_SECTIONS),
  route: componentRouteSchema,
  placement: componentPlacementSchema.optional(),
  /** Agentens utkast till anpassning. Kunden kan skriva om det i förslagsytan före valet. */
  customization: customizationSchema.optional(),
  items: z.array(componentProposalItemSchema).min(1).max(COMPONENT_PROPOSAL_MAX_ITEMS),
  /**
   * Serverns signatur över chatt, förslag, version, filrevision, alternativ
   * och kundens ord. Saknas när signeringsnyckeln inte är konfigurerad; då
   * finns bara referensvägen.
   */
  receipt: verifiedRegistryChoicesSchema.optional(),
});

export type ComponentProposal = z.infer<typeof componentProposalSchema>;

export function parseComponentProposal(value: unknown): ComponentProposal | null {
  const parsed = componentProposalSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Det som signaturen binder utöver id:n: var blocket ska hamna och hur. */
export function componentProposalBindingText(
  proposal: Pick<ComponentProposal, "need" | "section" | "route" | "placement" | "items">,
): string {
  return JSON.stringify([
    "component-proposal-v1",
    proposal.need,
    proposal.section,
    proposal.route,
    proposal.placement ? [proposal.placement.mode, proposal.placement.anchor ?? null] : null,
    proposal.items.map((item) => [item.id, item.installMode, item.sourceRevision ?? null]),
  ]);
}

export function describeComponentPlacement(placement: ComponentPlacement | undefined): string {
  if (!placement) return "där den passar bäst på sidan";
  const anchor = placement.anchor ? ` ”${placement.anchor}”` : "";
  switch (placement.mode) {
    case "replace":
      return anchor ? `i stället för sektionen${anchor}` : "i stället för den befintliga sektionen";
    case "after":
      return anchor ? `direkt efter sektionen${anchor}` : "efter den befintliga sektionen";
    case "top":
      return "överst på sidan";
    case "bottom":
      return "längst ner på sidan";
  }
}

/**
 * En referens som kunden har valt. Motorn hämtar källan på servern; klienten
 * skickar bara id och placering.
 */
export const acceptedRegistryReferenceSchema = z.strictObject({
  itemId: componentIdSchema,
  title: z.string().min(1).max(160),
  section: z.enum(COMPONENT_PROPOSAL_SECTIONS),
  route: componentRouteSchema,
  placement: componentPlacementSchema.optional(),
  /** Kundens anpassning av förlagan, så som den stod i förslagsytan vid valet. */
  customization: customizationSchema.optional(),
});

export type AcceptedRegistryReference = z.infer<typeof acceptedRegistryReferenceSchema>;

/** Kundens order i klartext för ett valt referensblock. Servern kräver exakt den här texten. */
export function registryReferenceCustomerOrder(reference: AcceptedRegistryReference): string {
  const where = describeComponentPlacement(reference.placement);
  const section = reference.section === "Annat" ? "" : ` som ${reference.section.toLowerCase()}`;
  const customization = reference.customization
    ? `Anpassa blocket så här: "${reference.customization}". `
    : "";
  return `Lägg in blocket "${reference.title}"${section} på ${reference.route}, ${where}. ${customization}` +
    "Använd blocket som förlaga: behåll sajtens typografi, palett och befintliga fakta, och lämna resten av sidan orörd.";
}
