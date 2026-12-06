/**
 * Generate embeddings for all scaffold variants.
 *
 * Reads:  config/scaffold-variants/<scaffold-id>/<variant-id>.json
 * Writes: Vercel Blob `embeddings/variant-embeddings.json` (+ local cache)
 *
 * Embedding text per variant (src/lib/gen/scaffold-variants/variant-embedding-text.ts):
 *   "{label}\n{description}\n{signatureMotif}\nKeywords: …\nPrompt cues: …"
 * Each entry stores `textSha256` of that text, so variant-integrity.test.ts can
 * tell when a variant changed after its embedding was made.
 *
 * Used at runtime by pickScaffoldVariantAsync to rank variants semantically
 * (better than the keyword array). Falls back to keyword scoring when
 * embeddings file missing or no API key.
 *
 * Usage:
 *   npx tsx scripts/scaffolds/generate-variant-embeddings.ts
 *   npm run scaffolds:variant-embeddings
 *
 * Requires OPENAI_API_KEY in .env.local. BLOB_READ_WRITE_TOKEN to publish.
 * Backoffice buttons pass `--require-blob` so a missing token fails closed.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import OpenAI from "openai";
import {
  getBlobReadWriteToken,
  saveEmbeddingsArtifact,
} from "../../src/lib/gen/embeddings/embeddings-storage";
import { invalidateVariantEmbeddingsCache } from "../../src/lib/gen/scaffold-variants/matcher";
import {
  buildVariantEmbeddingText,
  variantEmbeddingTextSha256,
} from "../../src/lib/gen/scaffold-variants/variant-embedding-text";
import { loadLocalEnv } from "../embeddings/load-local-env";
import {
  blobSaveFailedMessage,
  missingBlobTokenMessage,
  parseRequireBlobFlag,
  shouldAbortForLocalOnlySave,
  shouldAbortForMissingBlobToken,
} from "../embeddings/require-blob";

const WORKSPACE_ROOT = process.cwd();
const VARIANTS_ROOT = resolve(WORKSPACE_ROOT, "config", "scaffold-variants");

const MODEL = "text-embedding-3-small";
const DIMENSIONS = 1536;
const BATCH_SIZE = 50;

interface Variant {
  id: string;
  scaffoldId: string;
  label: string;
  description?: string;
  signatureMotif: string;
  colorMode: string;
  keywords: string[];
  promptHints: string[];
  signaturePatterns?: {
    layouts: string[];
    motifs: string[];
    antiPatterns: string[];
  };
}

interface VariantEmbedding {
  id: string;
  scaffoldId: string;
  /** SHA-256 of the embedded text; variant-integrity.test.ts flags drift (H08). */
  textSha256: string;
  embedding: number[];
}

interface VariantEmbeddingsFile {
  _meta: {
    model: string;
    dimensions: number;
    generated: string;
    count: number;
  };
  embeddings: VariantEmbedding[];
}

function loadAllVariants(): Variant[] {
  if (!existsSync(VARIANTS_ROOT)) return [];
  const variants: Variant[] = [];
  for (const scaffoldEntry of readdirSync(VARIANTS_ROOT, { withFileTypes: true })) {
    if (!scaffoldEntry.isDirectory()) continue;
    if (scaffoldEntry.name.startsWith("_")) continue;
    const scaffoldDir = join(VARIANTS_ROOT, scaffoldEntry.name);
    const files = readdirSync(scaffoldDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => e.name);
    for (const file of files) {
      try {
        const v = JSON.parse(readFileSync(join(scaffoldDir, file), "utf-8")) as Variant;
        if (v.id && v.scaffoldId) variants.push(v);
      } catch {
        console.warn(`[variant-embed] skip invalid JSON: ${join(scaffoldDir, file)}`);
      }
    }
  }
  return variants;
}

async function main(): Promise<void> {
  loadLocalEnv();
  const requireBlob = parseRequireBlobFlag(process.argv.slice(2));
  if (shouldAbortForMissingBlobToken(requireBlob, getBlobReadWriteToken())) {
    console.error(missingBlobTokenMessage());
    process.exit(1);
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    console.error("OPENAI_API_KEY required. Set in .env.local.");
    process.exit(1);
  }

  const variants = loadAllVariants();
  if (variants.length === 0) {
    console.error("[variant-embed] No variants found.");
    process.exit(1);
  }

  console.log(`[variant-embed] Embedding ${variants.length} variants`);

  const openai = new OpenAI({ apiKey });
  const all: VariantEmbedding[] = [];

  for (let i = 0; i < variants.length; i += BATCH_SIZE) {
    const batch = variants.slice(i, i + BATCH_SIZE);
    const texts = batch.map(buildVariantEmbeddingText);
    const res = await openai.embeddings.create({ model: MODEL, input: texts, dimensions: DIMENSIONS });
    if (res.data.length !== batch.length) {
      throw new Error(`Mismatch: expected ${batch.length} got ${res.data.length}`);
    }
    for (let j = 0; j < batch.length; j += 1) {
      all.push({
        id: batch[j]!.id,
        scaffoldId: batch[j]!.scaffoldId,
        textSha256: variantEmbeddingTextSha256(batch[j]!),
        embedding: res.data[j]!.embedding,
      });
    }
    console.log(`[variant-embed]   batch ${Math.floor(i / BATCH_SIZE) + 1}: +${batch.length}`);
  }

  const out: VariantEmbeddingsFile = {
    _meta: { model: MODEL, dimensions: DIMENSIONS, generated: new Date().toISOString(), count: all.length },
    embeddings: all,
  };
  const saved = await saveEmbeddingsArtifact("variant", out);
  if (shouldAbortForLocalOnlySave(requireBlob, saved)) {
    console.error(blobSaveFailedMessage(saved));
    process.exit(1);
  }
  invalidateVariantEmbeddingsCache();
  console.log(`[variant-embed] Saved ${all.length} embeddings (${saved.storage})`);
  if (saved.blobUrl) console.log(`[variant-embed] Blob: ${saved.blobUrl}`);
  if (saved.localPath) console.log(`[variant-embed] Local cache: ${saved.localPath}`);
}

main().catch((err) => {
  console.error("Failed:", err);
  process.exit(1);
});
