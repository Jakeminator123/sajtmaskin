"use client";

import type { V0UserFileAttachment } from "@/components/media/file-upload-zone";
import { QUALITY_TO_MODEL, type CanonicalModelId, type QualityLevel } from "@/lib/models/catalog";

export type CreateChatOptions = {
  attachments?: V0UserFileAttachment[];
  attachmentPrompt?: string;
  planMode?: boolean;
  /** L5b PR M: start from this confirmed revision of the build basis (no client brief). */
  preparation?: { revision: number };
  /** A prepared start only: called once when the server took the order (the composer lets go of its text). */
  onTurnAccepted?: () => void;
};

const _inverted = Object.entries(QUALITY_TO_MODEL).reduce(
  (acc, [quality, modelId]) => {
    if (!acc[modelId]) acc[modelId] = quality as QualityLevel;
    return acc;
  },
  {} as Partial<Record<CanonicalModelId, QualityLevel>>,
);

export const MODEL_TIER_TO_QUALITY: Partial<Record<string, QualityLevel>> = {
  ..._inverted,
  premium: "premium",
  ultra: "premium",
  "ultra-opus": "premium",
  super: "premium",
  fast: "premium",
  codex: "max",
  max: "max",
  anthropic: "max",
  "v0-max-fast": "max",
  "v0-gpt-5": "max",
  "v0-1.5-lg": "max",
};
