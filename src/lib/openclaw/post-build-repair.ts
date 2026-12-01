import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { OpenClawBuilderTarget } from "./builder-target";

export type PostBuildRepairEvidence = { filesRevision: string; diagnosis: string };
export type PostBuildRepairTarget = OpenClawBuilderTarget & PostBuildRepairEvidence;
export type PostBuildRepairGrant = PostBuildRepairTarget & { baseActionId: string };

export type PostBuildRepairExecution = {
  agentCustomerTurnId: string;
  agentActionId: string;
  baseActionId: string;
  attemptId: string;
  trigger: "automatic" | "explicit";
};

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
    const data = (await response.json()) as {
      agentRepair?: { versionId?: unknown; filesRevision?: unknown; diagnosis?: unknown } | null;
    };
    const repair = data.agentRepair;
    if (repair?.versionId !== versionId || typeof repair.filesRevision !== "string" || !repair.filesRevision ||
        typeof repair.diagnosis !== "string" || !repair.diagnosis.trim()) return null;
    return { chatId, versionId, filesRevision: repair.filesRevision, diagnosis: repair.diagnosis };
  } catch {
    return null;
  }
}
