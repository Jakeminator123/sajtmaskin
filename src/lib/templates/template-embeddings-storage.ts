import {
  resolveEmbeddingsStorageMode,
  saveEmbeddingsArtifact,
  type EmbeddingsStorageMode,
  type SaveEmbeddingsResult,
} from "@/lib/gen/embeddings/embeddings-storage";
import type { EmbeddingsFile } from "./template-embeddings-core";

export function resolveTemplateEmbeddingsStorageMode(): EmbeddingsStorageMode {
  return resolveEmbeddingsStorageMode();
}

export async function saveTemplateEmbeddings(
  data: EmbeddingsFile,
): Promise<SaveEmbeddingsResult> {
  return saveEmbeddingsArtifact("template", data);
}
