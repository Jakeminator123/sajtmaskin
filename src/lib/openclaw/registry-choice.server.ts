import type { Message, Version } from "@/lib/db/chat-repository/types";
import { AGENT_BUILD_ORDER_PART, parseAgentBuildOrder, type AgentBuildOrder } from "./agent-build-order";
import { readVersionDesignPlan } from "@/lib/builder/design-plan";
import { buildRegistryItem } from "@/lib/sajtmaskin-registry/registry";
import type { CodeFile } from "@/lib/gen/parser";
import { extractAppRoutePathsFromFilePaths } from "@/lib/gen/route-plan/path-utils";
import { validateFilePath } from "@/lib/gen/security/path-validator";
import { verifyRegistryAdviceReceipt } from "./registry-advice-receipt.server";
import {
  registryChoiceBaseSchema,
  resolveMenuChoiceRoutes,
  type AcceptedRegistryChoice,
  type RegistryChoiceBase,
  type RegistryMenuRoute,
} from "./registry-choice";

export interface AcceptedRegistryBlock {
  choice: AcceptedRegistryChoice;
  files: CodeFile[];
  packages: string[];
  entryPath: string;
  entryExport: string;
  pagePath: string;
}

type RegistryChoiceAnchor = RegistryChoiceBase & { routes: RegistryMenuRoute[] };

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
  const routes = resolveMenuChoiceRoutes(designPlan.routes);
  return base.success && routes.length ? { ...base.data, routes } : null;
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
  const { agentActionId, registryAdviceReceipt, registryChoice } = order;
  return Boolean(registryChoice &&
    verifyRegistryAdviceReceipt(registryAdviceReceipt, { chatId, assistantMessageId: agentActionId }, gatewayToken) &&
    registryAdviceReceipt.versionId === registryChoice.versionId &&
    registryAdviceReceipt.filesRevision === registryChoice.filesRevision &&
    registryAdviceReceipt.itemIds.includes(registryChoice.itemId));
}

function resolveMenuPagePath(route: RegistryMenuRoute, files: readonly CodeFile[]): string | null {
  const matches = files.filter(({ path }) =>
    /^(?:src\/)?app\/(?:[^/]+\/)*page\.[tj]sx$/.test(path) &&
    extractAppRoutePathsFromFilePaths([path]).includes(route),
  );
  return matches.length === 1 ? matches[0].path : null;
}

export function resolveAcceptedRegistryBlock(
  choice: AcceptedRegistryChoice,
  base: RegistryChoiceAnchor | null,
  previousFiles: readonly CodeFile[],
): AcceptedRegistryBlock | null {
  if (!base || base.versionId !== choice.versionId || base.filesRevision !== choice.filesRevision ||
      base.planRevision !== choice.planRevision || !base.routes.includes(choice.route)) return null;
  const pagePath = resolveMenuPagePath(choice.route, previousFiles);
  if (!pagePath) return null;
  const name = choice.itemId.slice("@sajtmaskin/".length);
  let item;
  try {
    item = buildRegistryItem(name);
  } catch {
    return null;
  }
  if (!item || item.registryDependencies?.length) return null;
  const files = item.files?.flatMap(({ target, content }) => {
    if (!target || !content || !validateFilePath(target).valid) return [];
    return [{ path: target, content, language: target.endsWith(".css") ? "css" : "tsx" }];
  }) ?? [];
  const entryPath = `components/blocks/${name}.tsx`;
  if (files.length === 0 || files.length !== item.files?.length || !files.some((file) => file.path === entryPath)) return null;
  const occupied = new Map(previousFiles.map(({ path, content }) => [path, content.trim()]));
  if (files.some((file) => occupied.has(file.path) && occupied.get(file.path) !== file.content.trim())) return null;
  return {
    choice, files, pagePath, entryPath,
    entryExport: name.endsWith("-tabs") ? "RestaurantMenuTabs" : "RestaurantMenuList",
    packages: item.dependencies ?? [],
  };
}

export function registryBlockInstructions(block: AcceptedRegistryBlock): string {
  return [
    `Customer-approved section ${block.choice.section} at route ${block.choice.route} on design plan ${block.choice.planRevision}.`,
    `In ${block.pagePath}, import { ${block.entryExport} } from "@/${block.entryPath.slice(0, -4)}" and render it in the default page's returned JSX for the menu. Use the actual dishes, prices and category labels already in the project or explicitly ordered by the customer. Keep unrelated markup, typography and theme tokens byte-for-byte where practical. The menu inherits the existing typography and palette.`,
    "Emit only the changed page. The engine provides these exact registry files and their dependencies.",
    ...block.files.map((file) => [file.path, file.content].join("\n")),
  ].join("\n\n");
}
