import { posix } from "node:path";
import { omitSourceImageUrls } from "./source-page";
import type { Message, Version } from "@/lib/db/chat-repository/types";
import { AGENT_BUILD_ORDER_PART, parseAgentBuildOrder, type AgentBuildOrder } from "./agent-build-order";
import { readVersionDesignPlan } from "@/lib/builder/design-plan";
import {
  installationPathKey, matchesKnownLegacyMenuInstallation, readRegistryInstallation,
} from "@/lib/sajtmaskin-registry/installation";
import type { CodeFile } from "@/lib/gen/parser";
import { readVersionRegistrySourceParts } from "@/lib/gen/context/version-registry-source";
import { extractAppRoutePathsFromFilePaths } from "@/lib/gen/route-plan/path-utils";
import { registryAdviceContentDigest, verifyRegistryAdviceReceipt } from "./registry-advice-receipt.server";
import {
  acceptedRegistryChoiceSchema,
  registryChoiceBaseSchema,
  resolveRegistryChoiceRoutes,
  type AcceptedRegistryChoice,
  type RegistryChoiceBase,
} from "./registry-choice";

type RegistryInstallation = NonNullable<ReturnType<typeof readRegistryInstallation>>;

export interface AcceptedRegistryBlock extends RegistryInstallation {
  choice: AcceptedRegistryChoice;
  pagePath: string;
  entryImport: string;
  customerRequest?: string;
  previousRegistrySourceParts?: Array<Record<string, unknown>>;
}

type RegistryChoiceAnchor = RegistryChoiceBase & { routes: string[] };

export async function readRegistryChoiceBase(
  chatId: string,
  version: Version | undefined,
  messages: readonly Message[],
): Promise<RegistryChoiceAnchor | null> {
  const filesRevision = version?.files_revision;
  if (!version || version.chat_id !== chatId || !filesRevision) return null;
  const message = messages.find((entry) =>
    entry.id === version.message_id && entry.chat_id === chatId && entry.role === "assistant",
  );
  const designPlan = version.message_id === null && version.lifecycle_stage === "integrations"
    ? await import("@/lib/db/chat-repository/versions").then(({ readStoredVersionDesignPlan }) =>
        readStoredVersionDesignPlan(chatId, version.id, filesRevision))
    : readVersionDesignPlan(message?.ui_parts, version.id);
  if (!designPlan) return null;
  const base = registryChoiceBaseSchema.safeParse({
    versionId: version.id,
    filesRevision,
    planRevision: designPlan.revision,
  });
  const routes = resolveRegistryChoiceRoutes(designPlan.routes);
  return base.success && routes.length ? { ...base.data, routes } : null;
}

export function readRegistryChoicePreviousSourceParts(
  version: Version | undefined,
  versions: readonly Version[],
  messages: readonly Message[],
): Array<Record<string, unknown>> {
  if (!version?.files_revision) return [];
  const parent = version.message_id === null && version.lifecycle_stage === "integrations"
    ? versions.find((candidate) => candidate.id === version.parent_version_id &&
        candidate.chat_id === version.chat_id && candidate.lifecycle_stage === "design" &&
        candidate.version_number < version.version_number && candidate.files_revision === version.files_revision)
    : undefined;
  const source = parent ?? version;
  const message = messages.find((entry) =>
    entry.id === source.message_id && entry.chat_id === source.chat_id && entry.role === "assistant",
  );
  return readVersionRegistrySourceParts(message?.ui_parts, source.id)
    .filter((part) => part.filesRevision === version.files_revision)
    .map((part) => ({ ...part, versionId: version.id }));
}

export function wasRegistryChoiceSubmitted(messages: readonly Message[], order: AgentBuildOrder): boolean {
  return messages.some((message) => message.role === "user" && Array.isArray(message.ui_parts) &&
    message.ui_parts.some((part: unknown) => {
      if (!part || typeof part !== "object" || !("type" in part) || part.type !== AGENT_BUILD_ORDER_PART) return false;
      const submitted = parseAgentBuildOrder(part);
      return submitted?.registryChoice !== undefined &&
        (submitted.agentActionId === order.agentActionId || submitted.agentCustomerTurnId === order.agentCustomerTurnId);
    }));
}

export function hasVerifiedRegistryChoice(chatId: string, order: AgentBuildOrder, gatewayToken: string): boolean {
  const { agentActionId, registryAdviceReceipt, registryChoice, registryCustomerRequest } = order;
  if (!registryChoice ||
      !verifyRegistryAdviceReceipt(registryAdviceReceipt, { chatId, assistantMessageId: agentActionId }, gatewayToken) ||
      registryAdviceReceipt.versionId !== registryChoice.versionId ||
      registryAdviceReceipt.filesRevision !== registryChoice.filesRevision ||
      !registryAdviceReceipt.itemIds.includes(registryChoice.itemId)) return false;
  const { installation } = registryAdviceReceipt;
  if (!installation) return registryChoice.section === "Meny" && !registryChoice.sourceRevision && !registryCustomerRequest;
  return Boolean(registryChoice.sourceRevision &&
    installation.sourceRevisions[registryChoice.itemId] === registryChoice.sourceRevision &&
    registryCustomerRequest && registryAdviceContentDigest(registryCustomerRequest) === installation.customerRequestDigest);
}

function resolveRegistryPagePath(route: string, files: readonly CodeFile[]): string | null {
  const matches = files.filter(({ path }) =>
    /^(?:src\/)?app\/(?:[^/]+\/)*page\.[tj]sx$/.test(path) &&
    extractAppRoutePathsFromFilePaths([path]).includes(route),
  );
  return matches.length === 1 ? matches[0].path : null;
}

const CUSTOMER_PROPS = {
  Meny: "Use the actual dishes, prices and category labels already in the project or explicitly ordered by the customer.",
  Hero: "Populate title and available description, CTA links and product details from the site's existing hero or the customer request. Preserve its anchor id. Include optional highlights and the optional product preview only when the customer supplied those facts. The section provides the page's main h1.",
  Priser: "Pass title and tiers (name, price and available features, description and CTA) from the current site or customer request. Preserve the existing section anchor and billing periods. Keep each price and currency verbatim.",
  FAQ: "Pass title and items (question and answer) from the current site or customer request. Preserve the existing section anchor and the customer's complete answers.",
} satisfies Record<AcceptedRegistryChoice["section"], string>;

export function resolveAcceptedRegistryBlock(
  choice: AcceptedRegistryChoice,
  base: RegistryChoiceAnchor | null,
  previousFiles: readonly CodeFile[],
  customerRequest?: string,
  previousRegistrySourceParts?: Array<Record<string, unknown>>,
): AcceptedRegistryBlock | null {
  if (!acceptedRegistryChoiceSchema.safeParse(choice).success ||
      !base || base.versionId !== choice.versionId || base.filesRevision !== choice.filesRevision ||
      base.planRevision !== choice.planRevision || !base.routes.includes(choice.route)) return null;
  const pagePath = resolveRegistryPagePath(choice.route, previousFiles);
  const installation = readRegistryInstallation(choice.itemId);
  if (!pagePath || !installation || (choice.sourceRevision && installation.sourceRevision !== choice.sourceRevision)) return null;

  const occupied = new Map(installation.files.map((file) => [installationPathKey(file.path), file]));
  let needsLegacyUpgrade = false;
  for (const previous of previousFiles) {
    const incoming = occupied.get(installationPathKey(previous.path));
    if (!incoming) continue;
    if (incoming.path !== previous.path) return null;
    if (incoming.content.trim() !== previous.content.replace(/\r\n/g, "\n").trim()) needsLegacyUpgrade = true;
  }
  if (needsLegacyUpgrade) {
    if (!choice.sourceRevision) return null;
    const saved = new Map(previousFiles.map(({ path, content }) => [path, content]));
    if (saved.size !== previousFiles.length || !matchesKnownLegacyMenuInstallation(installation.entryPath, saved)) return null;
  }
  const entryModule = installation.entryPath.slice(0, -4);
  const relative = posix.relative(posix.dirname(pagePath), entryModule);
  const entryImport = choice.section === "Meny" ? `@/${entryModule}` : relative.startsWith(".") ? relative : `./${relative}`;
  return {
    ...installation, choice, pagePath, entryImport, customerRequest,
    ...(previousRegistrySourceParts?.length && { previousRegistrySourceParts }),
  };
}

export function registryBlockInstructions(block: AcceptedRegistryBlock, omittedImageUrls: readonly string[] = []): string {
  return [
    `Customer-approved section ${block.choice.section} at route ${block.choice.route} on design plan ${block.choice.planRevision}. Registry source revision ${block.sourceRevision}.`,
    `In ${block.pagePath}, import { ${block.entryExport} } from "${block.entryImport}" and render it as a self-closing component in the default page's returned JSX. Replace the corresponding existing <section> in place. Preserve all unrelated markup, links, typography, and theme tokens.`,
    CUSTOMER_PROPS[block.choice.section],
    "Pass the existing section's exact customer text, prices and links in their current reading order. Use inline literal props or top-level literal const data for verification. The existing section anchor is carried across by the engine. Sites without a verifiable existing section need a separate content edit first.",
    ...(block.customerRequest ? [`Original customer request (JSON text): ${JSON.stringify(omitSourceImageUrls(block.customerRequest, omittedImageUrls))}`] : []),
    "Emit only the changed page. The engine provides these exact registry files and their dependencies.",
    ...block.files.filter(({ path }) => path.startsWith("components/blocks/") && !path.includes("/registry-ui/"))
      .map((file) => [file.path, file.content].join("\n")),
  ].join("\n\n");
}
