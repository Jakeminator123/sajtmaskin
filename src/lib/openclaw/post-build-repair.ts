import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { OpenClawBuilderTarget } from "./builder-target";

export type PostBuildRepairTarget = OpenClawBuilderTarget & { filesRevision: string };

export async function readPostBuildRepairTarget(
  chatId: string,
  versionId: string,
): Promise<PostBuildRepairTarget | null> {
  try {
    const response = await fetch(
      `${engineChatBaseUrl(chatId)}/versions?agentRepairVersionId=${encodeURIComponent(versionId)}`,
      { cache: "no-store", signal: AbortSignal.timeout(8_000) },
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { agentRepair?: { versionId?: unknown; filesRevision?: unknown } | null };
    if (data.agentRepair?.versionId !== versionId || typeof data.agentRepair.filesRevision !== "string" ||
        !data.agentRepair.filesRevision) return null;
    return { chatId, versionId, filesRevision: data.agentRepair.filesRevision };
  } catch {
    return null;
  }
}
