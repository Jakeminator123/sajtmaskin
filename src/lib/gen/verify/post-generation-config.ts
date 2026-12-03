import { getAiModelsManifest } from "@/lib/ai-models/load-manifest";
import { readIntEnv } from "@/lib/env-read-int";

export function resolvePostGenerationVerifierConfig(): {
  maxOutputTokens: number;
  timeoutMs: number;
  snippetCharsPerFile: number;
} {
  const p = getAiModelsManifest().postGenerationPasses;
  const t = p.verifierMaxOutputTokens;
  const tm = p.verifierTimeoutMs;
  const sn = p.verifierSnippetCharsPerFile;
  return {
    maxOutputTokens: readIntEnv(t.envKey, t.default, t.min, t.max),
    timeoutMs: readIntEnv(tm.envKey, tm.default, tm.min, tm.max),
    snippetCharsPerFile: readIntEnv(sn.envKey, sn.default, sn.min, sn.max),
  };
}
