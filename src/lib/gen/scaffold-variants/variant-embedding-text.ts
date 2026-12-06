import { createHash } from "node:crypto";

/** The variant fields the embedding text reads, as stored in the variant JSON. */
export interface VariantEmbeddingSource {
  label: string;
  scaffoldId: string;
  description?: string;
  signatureMotif: string;
  colorMode: string;
  keywords: string[];
  promptHints: string[];
  signaturePatterns?: {
    layouts: string[];
    motifs: string[];
  };
}

/**
 * The exact text `scripts/scaffolds/generate-variant-embeddings.ts` embeds per
 * variant. Shared with `variant-integrity.test.ts`, which compares its hash with
 * the `textSha256` stored beside each vector, so a variant edited after its
 * embedding was made is caught (H08).
 */
export function buildVariantEmbeddingText(v: VariantEmbeddingSource): string {
  const lines = [
    `Variant: ${v.label}`,
    `Scaffold: ${v.scaffoldId}`,
    `Description: ${v.description ?? ""}`,
    `Signature motif: ${v.signatureMotif}`,
    `Color mode: ${v.colorMode}`,
    `Keywords: ${v.keywords.join(", ")}`,
    `Prompt cues: ${v.promptHints.join("; ")}`,
  ];
  if (v.signaturePatterns) {
    if (v.signaturePatterns.layouts.length > 0) {
      lines.push(`Signature layouts: ${v.signaturePatterns.layouts.join("; ")}`);
    }
    if (v.signaturePatterns.motifs.length > 0) {
      lines.push(`Signature motifs: ${v.signaturePatterns.motifs.join("; ")}`);
    }
    // antiPatterns utelämnas AVSIKTLIGT: embeddings hanterar inte negationer.
    // "Never use a left-text + right-image grid" tillförde ändå grid-tokens,
    // så varianter drog till sig prompts för precis det de förbjuder (t.ex.
    // nature-flows "avoid perfectly symmetrical…" vann asymmetri-prompts i
    // 2026-07-31-evalen). Embeddingen ska beskriva vad varianten ÄR.
  }
  return lines.join("\n");
}

export function variantEmbeddingTextSha256(v: VariantEmbeddingSource): string {
  return createHash("sha256").update(buildVariantEmbeddingText(v), "utf8").digest("hex");
}
