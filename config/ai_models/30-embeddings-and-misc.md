# Embeddings och övriga AI-routes

## Runtime-embeddings (query → vektor)

Flera moduler anropar `openai.embeddings.create` med **`text-embedding-3-small`** (dimensions 1536 där det behövs) mot färdigberäknade JSON-index:

- Builderns Mallar-katalog: [`src/lib/templates/template-search.ts`](../../src/lib/templates/template-search.ts)
- Runtime-scaffolds: [`src/lib/gen/scaffolds/scaffold-search.ts`](../../src/lib/gen/scaffolds/scaffold-search.ts)
- Scaffold-variants: [`src/lib/gen/scaffold-variants/matcher.ts`](../../src/lib/gen/scaffold-variants/matcher.ts)

**Lagring:** indexfilerna bor i **Vercel Blob** (`embeddings/*.json`). Shared loader:
[`src/lib/gen/embeddings/embeddings-storage.ts`](../../src/lib/gen/embeddings/embeddings-storage.ts).
Public URLs (inga secrets) i [`config/embeddings-blob-manifest.json`](../embeddings-blob-manifest.json).
Lokala JSON-filer är cache och får **inte** vara git-tracked (`npm run embeddings:check-untracked`).

| Kommando | Vad |
|---|---|
| `npm run templates:embeddings` / `scaffolds:embeddings` / `scaffolds:variant-embeddings` | Bygg om + skriv Blob (+ lokal cache) |
| `npm run embeddings:promote` | Ladda upp befintlig lokal JSON → Blob |
| `npm run embeddings:ensure` | Auto-synk + verifiera (CI/prebuild-grind) |
| `npm run embeddings:sync` | Ladda ner Blob/manifest → lokal cache |
| `npm run embeddings:check-untracked` | CI-/preflight-grind mot tracked JSON |

**OBS:** Modellsträngen ligger i respektive `*-embeddings-core.ts` (manifestets `embeddingModels.*.codeEntry`); `template-search.ts` läser `TEMPLATE_EMBEDDING_MODEL` därifrån. Om du byter embedding-modell måste du **bygga om** motsvarande JSON-index och köra promote/regenerate så Blob uppdateras.

## OpenAI Responses API (strukturerad text / JSON)

Används bland annat i:

- [`src/app/api/audit/route.ts`](../../src/app/api/audit/route.ts) (inloggad audit; Avancerad `gpt-6.2-astra` high + valfritt web search, Vanlig `gpt-6.2-sol`)
- [`src/app/api/analys/route.ts`](../../src/app/api/analys/route.ts) (publik `/analys`; `gpt-6.2-sol`, ingen web search)
- [`src/app/api/wizard/enrich/route.ts`](../../src/app/api/wizard/enrich/route.ts), [`competitors/route.ts`](../../src/app/api/wizard/competitors/route.ts) via det gemensamma anropet `runWizardJsonCall` i [`src/lib/wizard/structured-llm.ts`](../../src/lib/wizard/structured-llm.ts)
- [`src/app/api/text/analyze/route.ts`](../../src/app/api/text/analyze/route.ts)

Se `workloads[]` med `invocation: "openai_responses_create"` i manifestet.

Rå OpenAI SDK-klient (Chat Completions, Responses med verktyg) byggs med `createOpenAIClient` i [`src/lib/openai/client.ts`](../../src/lib/openai/client.ts); AI SDK-modeller byggs med `createProviderLanguageModel` i [`src/lib/gen/models.ts`](../../src/lib/gen/models.ts).

## Övrigt

- **Transcription:** [`src/app/api/transcribe/route.ts`](../../src/app/api/transcribe/route.ts)
- **Inspector:** [`src/app/api/inspector-ai-match/route.ts`](../../src/app/api/inspector-ai-match/route.ts) (direkt OpenAI)
- **Presentation:** [`src/app/api/analyze-presentation/route.ts`](../../src/app/api/analyze-presentation/route.ts) (flera modellanrop — se källkod)
