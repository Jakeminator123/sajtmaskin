import { classifyAgentMessage, type AgentMessageKindInput } from "./agent-message-kind";
import { acceptedRegistryChoiceSchema, registryCustomerRequestSchema, registryImageRedactionsSchema, type AcceptedRegistryChoice } from "./registry-choice";
import { verifiedRegistryChoicesSchema, type VerifiedRegistryChoices } from "./registry-advice-receipt";
import { acceptedRegistryReferenceSchema, type AcceptedRegistryReference } from "./component-proposal";
import { componentIdSchema } from "./registry-item-id";

/** Suggested engineering references. The engine resolves available catalog entries. */
export interface AgentBuildReferences {
  files?: string[];
  packages?: string[];
  dossiers?: string[];
  variantId?: string;
  /**
   * B3: Alinas val ur kapabilitetskatalogen. Servern prövar varje id mot
   * katalogen och planeraren behandlar dem som begärda, med samma
   * uteslutningar och F2-mute som kundavsikten (`resolve-base.ts`).
   */
  capabilities?: string[];
  /**
   * B4: registerblock som förlaga. Motorn läser källan på servern
   * (`agent-component-seeds.server.ts`), så en licensierad källa aldrig
   * passerar kundens webbläsare.
   */
  components?: string[];
}

/**
 * Catalog choices per `start_build`. More are never cut: the order is
 * rejected (`agent_order_capacity`) and goes through the preparation instead.
 * The agent prompt states the same numbers.
 */
export const MAX_AGENT_CAPABILITIES = 6;
export const MAX_AGENT_COMPONENTS = 2;
/** Files, packages and dossiers per `start_build`. */
export const MAX_AGENT_REFERENCE_ENTRIES = 12;

/** Valid, unique entries per list, set only for a list over its cap. */
export type AgentBuildOverflow = Partial<Record<"files" | "packages" | "dossiers" | "capabilities" | "components", number>>;

export interface ParsedAgentBuildReferences {
  references: AgentBuildReferences | undefined;
  /** `null` when every list fits. Nothing is cut; the caller rejects the order. */
  overflow: AgentBuildOverflow | null;
}

export const AGENT_ORDER_CAPACITY_REASON = "agent_order_capacity";
/** Tool error for Alina when an order is larger than one quick build takes. */
export const AGENT_ORDER_CAPACITY_MESSAGE =
  "Beställningen är större än ett snabbt bygge tar. Lägg delarna i skissen och be kunden bekräfta.";

export interface AgentOrderCapacityRejection {
  reason: typeof AGENT_ORDER_CAPACITY_REASON;
  overflow: AgentBuildOverflow;
}

export interface AgentBuildOrder {
  originalCustomerPrompt: string;
  agentCustomerTurnId: string;
  agentActionId: string;
  references?: AgentBuildReferences;
  registryChoice?: AcceptedRegistryChoice;
  registryAdviceReceipt?: VerifiedRegistryChoices;
  registryCustomerRequest?: string;
  /** Addresses to omit from the model's copy after verifying the original signed request. */
  registryImageRedactions?: string[];
  /** Ett valt referensblock. Motorn hämtar källan på servern. */
  registryReference?: AcceptedRegistryReference;
}

export const AGENT_BUILD_ORDER_PART = "sajtagent-build-order";

/** Strip discarded source images from customer text and from unsigned engineering references. */
export function filterBuildOrderSourceImages(
  order: AgentBuildOrder | null | undefined,
  { filterText, omittedUrls }: { filterText: (text: string) => string; omittedUrls: readonly string[] },
): AgentBuildOrder | undefined {
  if (!order) return undefined;
  const { references, ...rest } = order;
  const keep = (value: string) => filterText(value) === value;
  // Filtering only removes entries, so an order that fit still fits here.
  const retained = references && parseAgentBuildReferences({
    files: references.files?.filter(keep),
    packages: references.packages?.filter(keep),
    dossiers: references.dossiers?.filter(keep),
    variantId: references.variantId && keep(references.variantId) ? references.variantId : undefined,
    // B3/B4: katalog- och register-id bär inga bildadresser, men de måste följa
    // med här; servern prövar dem igen (`parseAgentBuildReferences`, katalogen).
    capabilities: references.capabilities?.filter(keep),
    components: references.components?.filter(keep),
  }).references;
  const redactions = omittedUrls.filter((url) => order.registryCustomerRequest?.includes(url));
  const reference = order.registryReference;
  return {
    ...rest, originalCustomerPrompt: filterText(order.originalCustomerPrompt),
    // The server reconstructs this unsigned order from its fields. Redact the
    // same text as the message while preserving the item, route and placement.
    ...(reference && omittedUrls.length > 0 && { registryReference: {
      ...reference, title: filterText(reference.title),
      ...(reference.customization && { customization: filterText(reference.customization) }),
      ...(reference.placement?.anchor && { placement: {
        ...reference.placement, anchor: filterText(reference.placement.anchor),
      } }),
    } }),
    ...(retained && { references: retained }),
    ...(redactions.length > 0 && { registryImageRedactions: redactions }),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Invalid entries are filtered; valid ones are never cut (see `parseAgentBuildReferences`). */
function referenceList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.filter((item): item is string =>
    typeof item === "string" && item.trim().length > 0 && item.length <= 256,
  ).map((item) => item.trim());
  return entries.length ? [...new Set(entries)] : undefined;
}

/**
 * Alina's references for one `start_build`. Invalid ids are filtered as
 * before. A list over its cap is reported in `overflow` and kept whole, so the
 * caller rejects the order instead of building a silently cut one.
 */
export function parseAgentBuildReferences(value: unknown): ParsedAgentBuildReferences {
  const source = record(value);
  if (!source) return { references: undefined, overflow: null };
  const files = referenceList(source.files);
  const packages = referenceList(source.packages);
  const dossiers = referenceList(source.dossiers);
  const variantId = typeof source.variantId === "string" && source.variantId.length <= 128
    ? source.variantId.trim() : "";
  const capabilityIds = referenceList(source.capabilities)
    ?.map((id) => id.toLowerCase()).filter((id) => /^[a-z0-9][a-z0-9-]{1,63}$/.test(id));
  const capabilities = capabilityIds && [...new Set(capabilityIds)];
  const components = referenceList(source.components)
    ?.filter((id) => componentIdSchema.safeParse(id).success);
  if (!files && !packages && !dossiers && !variantId && !capabilities?.length && !components?.length) {
    return { references: undefined, overflow: null };
  }
  const overflow: AgentBuildOverflow = {};
  for (const [key, list, max] of [
    ["files", files, MAX_AGENT_REFERENCE_ENTRIES],
    ["packages", packages, MAX_AGENT_REFERENCE_ENTRIES],
    ["dossiers", dossiers, MAX_AGENT_REFERENCE_ENTRIES],
    ["capabilities", capabilities, MAX_AGENT_CAPABILITIES],
    ["components", components, MAX_AGENT_COMPONENTS],
  ] as const) {
    if (list && list.length > max) overflow[key] = list.length;
  }
  return {
    references: {
      ...(files && { files }),
      ...(packages && { packages }),
      ...(dossiers && { dossiers }),
      ...(variantId && { variantId }),
      ...(capabilities?.length && { capabilities }),
      ...(components?.length && { components }),
    },
    overflow: Object.keys(overflow).length > 0 ? overflow : null,
  };
}

/** A valid order, a capacity rejection, or `null` for an invalid order. */
export type AgentBuildOrderParse = { order: AgentBuildOrder } | { rejected: AgentOrderCapacityRejection } | null;

/**
 * Like `parseAgentBuildOrder`, but tells an order over a cap apart from an
 * invalid one. The engine's chat route answers it with 422
 * `agent_order_capacity` (`chat-message-stream/handler.ts`).
 */
export function parseAgentBuildOrderResult(value: unknown): AgentBuildOrderParse {
  const source = record(value);
  if (!source) return null;
  const { originalCustomerPrompt, agentCustomerTurnId, agentActionId } = source;
  if (typeof originalCustomerPrompt !== "string" || !originalCustomerPrompt.trim()
    || typeof agentCustomerTurnId !== "string" || !agentCustomerTurnId.trim() || agentCustomerTurnId.length > 200
    || typeof agentActionId !== "string" || !agentActionId.trim() || agentActionId.length > 200) return null;
  const { references, overflow } = parseAgentBuildReferences(source.references);
  const registryChoice = source.registryChoice === undefined
    ? undefined
    : acceptedRegistryChoiceSchema.safeParse(source.registryChoice);
  if (registryChoice?.success === false) return null;
  const registryAdviceReceipt = source.registryAdviceReceipt === undefined
    ? undefined
    : verifiedRegistryChoicesSchema.safeParse(source.registryAdviceReceipt);
  if (registryAdviceReceipt?.success === false) return null;
  const registryCustomerRequest = source.registryCustomerRequest === undefined
    ? undefined
    : registryCustomerRequestSchema.safeParse(source.registryCustomerRequest);
  if (registryCustomerRequest?.success === false) return null;
  const registryImageRedactions = registryImageRedactionsSchema.optional().safeParse(source.registryImageRedactions);
  if (!registryImageRedactions.success) return null;
  const registryReference = source.registryReference === undefined
    ? undefined
    : acceptedRegistryReferenceSchema.safeParse(source.registryReference);
  // Ett val är antingen en verifierad installation eller en referens, aldrig båda.
  if (registryReference?.success === false || (registryReference && registryChoice)) return null;
  if (overflow) return { rejected: { reason: AGENT_ORDER_CAPACITY_REASON, overflow } };
  return { order: {
    originalCustomerPrompt, agentCustomerTurnId, agentActionId,
    ...(references && { references }),
    ...(registryChoice?.success && { registryChoice: registryChoice.data }),
    ...(registryAdviceReceipt?.success && { registryAdviceReceipt: registryAdviceReceipt.data }),
    ...(registryCustomerRequest?.success && { registryCustomerRequest: registryCustomerRequest.data }),
    ...(registryImageRedactions.data?.length && { registryImageRedactions: registryImageRedactions.data }),
    ...(registryReference?.success && { registryReference: registryReference.data }),
  } };
}

/** An order over a cap is never cut: it is `null` here, like an invalid one. */
export function parseAgentBuildOrder(value: unknown): AgentBuildOrder | null {
  const parsed = parseAgentBuildOrderResult(value);
  return parsed && "order" in parsed ? parsed.order : null;
}

interface AgentOrderMessage extends AgentMessageKindInput {
  id: string;
  turnId?: string | null;
  originatingTurnId?: string | null;
  missionTurnId?: string | null;
}

/** Resolve the author of this action, including a file-read or a build continuation. */
export function resolveAgentBuildOrder(
  messages: readonly AgentOrderMessage[],
  actionId: string,
  references?: AgentBuildReferences,
): AgentBuildOrder | null {
  const index = messages.findIndex((message) => message.id === actionId && message.role === "assistant");
  if (index < 1) return null;
  const previous = messages.slice(0, index);
  const action = messages[index];
  const answered = action.turnId
    ? previous.find((turn) => turn.id === action.turnId && turn.role === "user")
    : previous.findLast((turn) => turn.role === "user");
  const originId = action.originatingTurnId ?? answered?.originatingTurnId ?? answered?.missionTurnId ?? answered?.id;
  const customer = previous.find((turn) =>
    turn.id === originId && turn.role === "user" && classifyAgentMessage(turn) === "chat",
  );
  return customer ? parseAgentBuildOrder({
    originalCustomerPrompt: customer.content, agentCustomerTurnId: customer.id, agentActionId: actionId, references,
  }) : null;
}

export function agentBuildOrderPart(order: AgentBuildOrder) {
  return { type: AGENT_BUILD_ORDER_PART, ...order };
}

/**
 * The row's prompt was written by Sajtagenten (or built from a registry choice)
 * and sent through the builder bridge. The chat shows such a row as a
 * collapsed system row: the customer typed the question, not this prompt.
 */
export function hasAgentBuildOrderPart(
  uiParts: ReadonlyArray<{ type?: string } | null | undefined> | null | undefined,
): boolean {
  return Boolean(uiParts?.some((part) => part?.type === AGENT_BUILD_ORDER_PART));
}

/** Only the coding prompt sees these suggestions. They cannot select or approve a provider. */
export function appendAgentBuildReferences(prompt: string, order: AgentBuildOrder | null): string {
  if (!order?.references) return prompt;
  return [prompt, "", "Alinas föreslagna kodreferenser (kontrollera mot vald variant, register och befintliga filer):",
    JSON.stringify(order.references)].join("\n");
}
