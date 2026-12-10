/**
 * Klientens två steg för ett komponentförslag: hämta det serverlösta förslaget
 * och, först när kunden valt ett alternativ, skicka ordern till buildern.
 *
 * Delas av Sajtagentens kort och plusknappens förslagsyta. Hämtningen är ren
 * läsning; bara `acceptComponentProposalItem` leder till ett bygge.
 */
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { AgentBuildOrder } from "@/lib/openclaw/agent-build-order";
import type { OpenClawBuilderTarget } from "@/lib/openclaw/builder-target";
import {
  acceptedRegistryReferenceSchema,
  componentRouteSchema,
  effectiveInstallMode,
  normalizeComponentCustomization,
  parseComponentProposal,
  registryReferenceCustomerOrder,
  type ComponentProposal,
  type ComponentProposalAdjustments,
  type ComponentProposalItem,
  type OpenClawProposeComponentsAction,
} from "@/lib/openclaw/component-proposal";
import {
  buildComponentSearchTurn,
  buildComponentSearchUnavailableTurn,
  parseComponentSearchResults,
  parseIgnoredRegistries,
} from "@/lib/openclaw/component-search";
import {
  buildRegistryDirectoryTurn,
  buildRegistryDirectoryUnavailableTurn,
  parseRegistryDirectorySearch,
} from "@/lib/openclaw/registry-directory-search";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "@/lib/openclaw/message-validation";
import { buildComponentSourceUnavailableTurn } from "@/lib/openclaw/component-source";
import { REFINE_PROPOSAL_PREFIX } from "@/lib/openclaw/registry-advice";
import {
  acceptedRegistryChoiceSchema,
  registryChoiceBaseSchema,
  registryChoiceCustomerOrder,
  type RegistryChoiceBase,
} from "@/lib/openclaw/registry-choice";
import { describeRejectedOutcome, sendViaBuilderBridge } from "./builder-send";

export type ComponentProposalBase = RegistryChoiceBase & { routes: string[] };

export type ComponentProposalFetchResult =
  | { ok: true; proposal: ComponentProposal; base: ComponentProposalBase | null }
  | { ok: false; reason: "no_match" | "stale_version" | "unavailable"; message: string };

const FETCH_MESSAGES = {
  no_match: "Inget block i registren matchade behovet. Beskriv det på ett annat sätt eller bläddra själv.",
  stale_version: "Sajten har en nyare version. Be om ett nytt förslag från den senaste versionen.",
  unavailable: "Förslagen gick inte att hämta just nu. Försök igen om en stund.",
} as const;

function failed(reason: keyof typeof FETCH_MESSAGES): ComponentProposalFetchResult {
  return { ok: false, reason, message: FETCH_MESSAGES[reason] };
}

function parseBase(value: unknown): ComponentProposalBase | null {
  const base = registryChoiceBaseSchema.safeParse(value);
  const routes = (value as { routes?: unknown } | null)?.routes;
  if (!base.success || !Array.isArray(routes)) return null;
  const valid = routes.filter((route): route is string => componentRouteSchema.safeParse(route).success);
  return valid.length ? { ...base.data, routes: valid } : null;
}

export async function requestComponentProposal(input: {
  chatId: string;
  versionId: string;
  proposalId: string;
  customerRequest: string;
  action: OpenClawProposeComponentsAction;
  signal?: AbortSignal;
}): Promise<ComponentProposalFetchResult> {
  try {
    const response = await fetch(`${engineChatBaseUrl(input.chatId)}/component-proposals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: input.signal,
      body: JSON.stringify({
        proposalId: input.proposalId,
        versionId: input.versionId,
        customerRequest: input.customerRequest.slice(0, OPENCLAW_CHAT_MAX_CONTENT_CHARS),
        action: input.action,
      }),
    });
    const data = (await response.json().catch(() => null)) as
      | { ok?: unknown; error?: unknown; proposal?: unknown; base?: unknown }
      | null;
    if (response.status === 409) return failed("stale_version");
    if (!response.ok || !data) return failed("unavailable");
    if (data.ok !== true) return failed(data.error === "no_match" ? "no_match" : "unavailable");
    const proposal = parseComponentProposal(data.proposal);
    if (!proposal || proposal.proposalId !== input.proposalId || proposal.versionId !== input.versionId) {
      return failed("unavailable");
    }
    return { ok: true, proposal, base: parseBase(data.base) };
  } catch {
    return failed("unavailable");
  }
}

/**
 * Sajtagentens `search_components`: hämta registerträffarna och formatera den
 * interna turen agenten får tillbaka. Kastar aldrig; ett avbrott ger beskedet
 * att agenten ska föreslå med sökfraser i stället.
 */
export async function requestComponentSearchTurn(
  chatId: string,
  queries: readonly string[],
  options: { registries?: readonly string[]; signal?: AbortSignal } = {},
): Promise<string> {
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/component-search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: options.signal,
      body: JSON.stringify({ queries, ...(options.registries?.length ? { registries: options.registries } : {}) }),
    });
    const data = (await response.json().catch(() => null)) as
      { ok?: unknown; results?: unknown; ignoredRegistries?: unknown } | null;
    const results = response.ok && data?.ok === true ? parseComponentSearchResults(data.results) : null;
    return results
      ? buildComponentSearchTurn(results, { ignoredRegistries: parseIgnoredRegistries(data?.ignoredRegistries) })
      : buildComponentSearchUnavailableTurn();
  } catch {
    return buildComponentSearchUnavailableTurn();
  }
}

/**
 * Alinas `search_registries`: shadcn-katalogens register som matchar
 * sökfraserna, som intern tur. Kastar aldrig.
 */
export async function requestRegistryDirectoryTurn(
  chatId: string,
  queries: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/registry-directory`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ queries }),
    });
    const data = (await response.json().catch(() => null)) as { ok?: unknown; search?: unknown } | null;
    const search = response.ok && data?.ok === true ? parseRegistryDirectorySearch(data.search) : null;
    return search ? buildRegistryDirectoryTurn(search) : buildRegistryDirectoryUnavailableTurn();
  } catch {
    return buildRegistryDirectoryUnavailableTurn();
  }
}

/** B4: blockets källa (eller, för ett licensierat block, dess uppbyggnad) som intern tur. */
export async function requestComponentSourceTurn(chatId: string, id: string, signal?: AbortSignal): Promise<string> {
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/component-source`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ id }),
    });
    const data = (await response.json().catch(() => null)) as { ok?: unknown; turn?: unknown } | null;
    if (response.ok && data?.ok === true && typeof data.turn === "string" && data.turn.trim()) return data.turn;
  } catch {
    // faller till beskedet nedan
  }
  return buildComponentSourceUnavailableTurn(id);
}

/**
 * Kundens begäran om andra förslag, som en fråga till Sajtagenten. Prefixet
 * läses som en jämförelse av `registryAdviceKind` oavsett kundens ord efter det,
 * så turen aldrig bär byggmedgivande.
 */
export const REFINE_AGENT_BUSY_MESSAGE =
  "Alina svarar på något annat just nu. Försök igen när hon är klar.";

export function refineComponentProposalMessage(description: string): string {
  return `${REFINE_PROPOSAL_PREFIX} ${description.replace(/\s+/g, " ").trim()}`;
}

/**
 * Sidor som går att välja. En verifierad installation kräver en sida ur den
 * sparade designplanen; därför går planens sidor före agentens gissning.
 */
export function componentProposalRoutes(
  proposal: Pick<ComponentProposal, "route">,
  base: Pick<ComponentProposalBase, "routes"> | null,
): string[] {
  if (!base?.routes.length) return [proposal.route];
  return base.routes.includes(proposal.route)
    ? [proposal.route, ...base.routes.filter((route) => route !== proposal.route)]
    : [...base.routes];
}

export async function acceptComponentProposalItem(input: {
  proposal: ComponentProposal;
  item: ComponentProposalItem;
  route: string;
  /** Utelämnat = förslagets egen placering och ingen anpassning. */
  adjustments?: ComponentProposalAdjustments;
  base: ComponentProposalBase | null;
  target: OpenClawBuilderTarget;
  /** Agentens order för kundturen. Plusknappen saknar en och låter förslaget stå för identiteten. */
  order: AgentBuildOrder | null;
  customerRequest: string;
  isCancelled?: () => boolean;
  /**
   * Buildern har tagit emot valet och börjat bygga. Löftet löser först när
   * hela bygget är över, så en yta som väntar på det låser sig i minuter.
   */
  onAccepted?: () => void;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { proposal, item, route, base, target } = input;
  const identity = {
    agentCustomerTurnId: input.order?.agentCustomerTurnId ?? proposal.proposalId,
    agentActionId: proposal.proposalId,
  };

  const placement = input.adjustments ? input.adjustments.placement : proposal.placement;
  const customization = normalizeComponentCustomization(input.adjustments?.customization);

  let prompt: string;
  let buildOrder: AgentBuildOrder;
  if (effectiveInstallMode(item, proposal, input.adjustments) === "verified") {
    const choice = acceptedRegistryChoiceSchema.safeParse({
      versionId: base?.versionId,
      filesRevision: base?.filesRevision,
      planRevision: base?.planRevision,
      itemId: item.id,
      route,
      section: proposal.section,
      ...(item.sourceRevision && { sourceRevision: item.sourceRevision }),
    });
    if (!choice.success || !proposal.receipt) {
      return { ok: false, error: "Blocket går inte att installera exakt från den här versionen. Be om ett nytt förslag." };
    }
    prompt = registryChoiceCustomerOrder(choice.data);
    buildOrder = {
      ...identity,
      originalCustomerPrompt: prompt,
      registryChoice: choice.data,
      registryAdviceReceipt: proposal.receipt,
      registryCustomerRequest: input.customerRequest.slice(0, OPENCLAW_CHAT_MAX_CONTENT_CHARS),
    };
  } else {
    const reference = acceptedRegistryReferenceSchema.safeParse({
      itemId: item.id,
      title: item.title,
      section: proposal.section,
      route,
      ...(placement && { placement }),
      ...(customization && { customization }),
    });
    if (!reference.success) return { ok: false, error: "Blockvalet kunde inte läsas. Be om ett nytt förslag." };
    prompt = registryReferenceCustomerOrder(reference.data);
    buildOrder = { ...identity, originalCustomerPrompt: prompt, registryReference: reference.data };
  }

  let accepted = false;
  const result = await sendViaBuilderBridge(prompt, {
    expectedTarget: target,
    buildOrder,
    isCancelled: input.isCancelled,
    carrySourceImages: false,
    onAccepted: () => {
      accepted = true;
      input.onAccepted?.();
    },
  });
  const rejection = result.ok ? describeRejectedOutcome(result.outcome, accepted) : result.error;
  return rejection ? { ok: false, error: rejection } : { ok: true };
}
