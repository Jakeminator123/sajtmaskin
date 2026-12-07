import { DEFAULT_IMAGE_GENERATIONS } from "@/lib/builder/defaults";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { canonicalizeModelId, LEGACY_FALLBACK_MODEL_ID } from "@/lib/models/catalog";

export type ChatGenerationSettings = {
  modelTier: ModelTier;
  imageGenerations: boolean;
};

export type CreatedChatGenerationSettings = ChatGenerationSettings & { chatId: string };

const CHAT_GENERATION_SETTINGS_PREFIX = "sajtmaskin:chatGenerationSettings:";

function buildChatGenerationSettingsKey(chatId: string): string {
  return `${CHAT_GENERATION_SETTINGS_PREFIX}${chatId}`;
}

/**
 * The tier an existing chat is restored with. A chat without a saved tier
 * keeps Mellan, the default it was built with, not the newer default (H19).
 */
export function resolveBuilderModelTier(tier: ModelTier | null | undefined): ModelTier {
  return canonicalizeModelId(tier) ?? LEGACY_FALLBACK_MODEL_ID;
}

export function readChatGenerationSettings(chatId: string): ChatGenerationSettings | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(buildChatGenerationSettingsKey(chatId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChatGenerationSettings> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const canonicalModelTier = canonicalizeModelId(parsed.modelTier);
    if (!canonicalModelTier) return null;
    // Persisted compatibility profiles retain their routing even when the
    // slider no longer offers them for new selections.
    return {
      modelTier: resolveBuilderModelTier(canonicalModelTier),
      imageGenerations:
        typeof parsed.imageGenerations === "boolean"
          ? parsed.imageGenerations
          : DEFAULT_IMAGE_GENERATIONS,
    };
  } catch {
    return null;
  }
}

export function writeChatGenerationSettings(chatId: string, settings: ChatGenerationSettings): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(buildChatGenerationSettingsKey(chatId), JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}
