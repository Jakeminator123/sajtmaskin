/**
 * Serverdelen av komponentförslagen: en funktion utan modellanrop som löser
 * kandidater, förhandsvisning och signatur. Sajtagentens `propose_components`
 * och plusknappens reservsökning går båda hit, så samma behov ger samma kort
 * och samma order oavsett ingång.
 *
 * Funktionen läser bara. Den skriver varken projektfiler eller versioner.
 */
import { readRegistryInstallation } from "@/lib/sajtmaskin-registry/installation";
import { sajtmaskinPreviewFrameUrl } from "@/lib/sajtmaskin-registry/preview-url";
import {
  COMPONENT_PROPOSAL_MAX_ITEMS,
  componentProposalBindingText,
  componentProposalSchema,
  normalizeComponentCustomization,
  type ComponentPreview,
  type ComponentProposal,
  type ComponentProposalItem,
  type ComponentProposalSection,
  type OpenClawProposeComponentsAction,
} from "./component-proposal";
import { registryAdviceContentDigest, signRegistryAdviceReceipt } from "./registry-advice-receipt.server";
import { REGISTRY_CHOICES, type RegistryChoiceId } from "./registry-choice";

/** En post så som katalogen känner den, oberoende av register. */
export interface ComponentCatalogItem {
  id: string;
  title: string;
  description?: string;
  category?: string;
  imageUrl?: string | null;
}

/**
 * Katalogen som förslagen löses mot. Produktionsbindningen ligger i
 * `component-proposal-catalog.server.ts`; tester skickar in en egen.
 */
export interface ComponentCatalog {
  /** Exakt uppslag. `null` när posten saknas eller inte går att läsa. */
  read(id: string): Promise<ComponentCatalogItem | null>;
  /**
   * Rankad sökning, bäst först. Får aldrig kasta; tom lista vid avbrott.
   * `registries` begränsar till de registren (okända ger inga träffar).
   */
  search(query: string, options: { limit: number; registries?: readonly string[] }): Promise<ComponentCatalogItem[]>;
  /**
   * `false` när namnrymdens publicerade index inte gick att läsa (nere,
   * timeout): katalogen har då bara sin lokala reservlista, och ett id som
   * saknas där är inget svar. `true` för en namnrymd utan publicerat index.
   * Valfri: en katalog utan metoden räknas som läst.
   */
  indexRead?(namespace: string): Promise<boolean>;
}

/** Engelska sökord per sektion, eftersom registrens metadata är engelsk. */
const SECTION_QUERY: Record<ComponentProposalSection, string | null> = {
  Hero: "hero",
  Meny: "restaurant food menu",
  Priser: "pricing",
  FAQ: "faq",
  Omdömen: "testimonials",
  Kontakt: "contact",
  Galleri: "gallery",
  CTA: "cta",
  Navigering: "navbar",
  Sidfot: "footer",
  Annat: null,
};

export interface ResolveComponentProposalInput {
  chatId: string;
  proposalId: string;
  version: { id: string; filesRevision: string | null };
  action: OpenClawProposeComponentsAction;
  /** Kundens egna ord. Binds i signaturen för verifierade installationer. */
  customerRequest: string;
  catalog: ComponentCatalog;
  /** Tom sträng = ingen signering; då erbjuds bara referensvägen. */
  signingKey: string;
  /** Verifierad installation kräver en sparad designplan för versionen. */
  verifiedInstallAvailable: boolean;
}

export type ResolveComponentProposalResult =
  | { ok: true; proposal: ComponentProposal }
  | { ok: false; reason: "no_match" };

function verifiedChoicesFor(section: ComponentProposalSection): RegistryChoiceId[] {
  return (Object.keys(REGISTRY_CHOICES) as RegistryChoiceId[])
    .filter((id) => REGISTRY_CHOICES[id].section === section);
}

function isVerifiedChoice(id: string, section: ComponentProposalSection): id is RegistryChoiceId {
  return Object.hasOwn(REGISTRY_CHOICES, id) && REGISTRY_CHOICES[id as RegistryChoiceId].section === section;
}

function previewFor(item: ComponentCatalogItem): ComponentPreview {
  if (item.id.startsWith("@sajtmaskin/")) {
    return { kind: "frame", url: sajtmaskinPreviewFrameUrl(item.id.slice("@sajtmaskin/".length)) };
  }
  return item.imageUrl ? { kind: "image", url: item.imageUrl } : { kind: "none" };
}

function clip(value: string | undefined, max: number): string | undefined {
  const text = value?.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export async function resolveComponentProposal(
  input: ResolveComponentProposalInput,
): Promise<ResolveComponentProposalResult> {
  const { action, catalog, version } = input;
  const reasons = new Map((action.candidates ?? []).map(({ id, reason }) => [id, reason]));
  const ordered = new Map<string, ComponentCatalogItem>();
  const add = (item: ComponentCatalogItem | null | undefined) => {
    if (item && !ordered.has(item.id) && ordered.size < COMPONENT_PROPOSAL_MAX_ITEMS) ordered.set(item.id, item);
  };

  if (action.candidates?.length) {
    // Förslaget visar de alternativ som agenten valde efter sin jämförelse.
    const named = await Promise.all(action.candidates.map(({ id }) => catalog.read(id).catch(() => null)));
    named.forEach(add);
  } else {
    // Ett sökuppdrag utan namngivna val får använda katalogens reservsökning.
    const verified = await Promise.all(
      verifiedChoicesFor(action.section).map((id) => catalog.read(id).catch(() => null)),
    );
    verified.forEach(add);

    const sectionQuery = SECTION_QUERY[action.section];
    const queries = new Set([...(action.queries ?? []), ...(sectionQuery ? [sectionQuery] : []), action.need]);
    for (const query of queries) {
      if (ordered.size >= COMPONENT_PROPOSAL_MAX_ITEMS) break;
      const hits = await catalog.search(query, { limit: COMPONENT_PROPOSAL_MAX_ITEMS * 2 }).catch(() => []);
      hits.forEach(add);
    }
  }

  if (ordered.size === 0) return { ok: false, reason: "no_match" };

  const canSign = Boolean(input.signingKey);
  const items: ComponentProposalItem[] = [...ordered.values()].map((item) => {
    const installation = canSign && input.verifiedInstallAvailable && version.filesRevision &&
      isVerifiedChoice(item.id, action.section)
      ? readRegistryInstallation(item.id)
      : null;
    const reason = clip(reasons.get(item.id), 200);
    const description = clip(item.description, 400);
    return {
      id: item.id,
      title: isVerifiedChoice(item.id, action.section)
        ? REGISTRY_CHOICES[item.id].title
        : clip(item.title, 160) ?? item.id,
      ...(description && { description }),
      ...(reason && { reason }),
      ...(item.category && { category: item.category.slice(0, 60) }),
      installMode: installation ? "verified" : "reference",
      preview: previewFor(item),
      ...(installation && { sourceRevision: installation.sourceRevision }),
    };
  });

  const customization = normalizeComponentCustomization(action.customization);
  const core = {
    proposalId: input.proposalId,
    versionId: version.id,
    filesRevision: version.filesRevision,
    need: action.need,
    section: action.section,
    route: action.route,
    ...(action.placement && { placement: action.placement }),
    ...(customization && { customization }),
    items,
  };
  const receipt = canSign
    ? signRegistryAdviceReceipt(
        { chatId: input.chatId, assistantMessageId: input.proposalId },
        componentProposalBindingText(core),
        {
          versionId: version.id,
          filesRevision: version.filesRevision,
          itemIds: items.map((item) => item.id),
          installation: {
            sourceRevisions: Object.fromEntries(
              items.flatMap((item) => (item.sourceRevision ? [[item.id, item.sourceRevision]] : [])),
            ),
            customerRequestDigest: registryAdviceContentDigest(input.customerRequest),
          },
        },
        input.signingKey,
      )
    : undefined;

  const proposal = componentProposalSchema.parse({ ...core, ...(receipt && { receipt }) });
  return { ok: true, proposal };
}
