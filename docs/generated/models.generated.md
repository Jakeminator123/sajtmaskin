> **GENERATED FILE — DO NOT EDIT MANUALLY**
>
> Source: `config/ai_models/manifest.json`
> Source: `src/lib/ai-models/load-manifest.ts#getAiModelsManifest`
> Source: `src/**/*.{ts,tsx}#resolvePhaseModel-literals`
> Generator: `scripts/docs/generate-contract-docs.mjs`

<!-- source-fingerprint: config/ai_models/manifest.json#full-manifest sha256:d8b136068296c040 -->
<!-- source-fingerprint: config/ai_models/manifest.json#model-summary sha256:10f87cb9a43f0e12 -->
<!-- source-fingerprint: src/**/*.{ts,tsx}#resolvePhaseModel-literals sha256:468191de089f7187 -->

# Models

The runtime Zod loader validates this data before it reaches this document. Environment overrides still win at runtime.
Canonical owner: committed AI-model manifest. Validator/runtime consumer: `getAiModelsManifest()` and model-selection code.

## Build profiles

| Profile      | Default model      | Override env key              |
| ------------ | ------------------ | ----------------------------- |
| `anthropic`  | `claude-opus-5.5`  | `SAJTMASKIN_MODEL_ANTHROPIC`  |
| `codex`      | `gpt-6.2-sol`      | `SAJTMASKIN_MODEL_CODEX`      |
| `max`        | `gpt-6.2-sol`      | `SAJTMASKIN_MODEL_MAX`        |
| `premium`    | `gpt-6.2-astra`    | `SAJTMASKIN_MODEL_PREMIUM`    |
| `pro`        | `gpt-6.2-sol`      | `SAJTMASKIN_MODEL_PRO`        |
| `super`      | `claude-fable-5.2` | `SAJTMASKIN_MODEL_SUPER`      |
| `ultra`      | `gpt-6.2-astra`    | `SAJTMASKIN_MODEL_ULTRA`      |
| `ultra-opus` | `claude-opus-5.5`  | `SAJTMASKIN_MODEL_ULTRA_OPUS` |

## Quality mapping

| Quality    | Own-engine model |
| ---------- | ---------------- |
| `light`    | `gpt-6.2-sol`    |
| `max`      | `gpt-6.2-sol`    |
| `premium`  | `gpt-6.2-astra`  |
| `pro`      | `gpt-6.2-sol`    |
| `standard` | `gpt-6.2-sol`    |

## Briefing

The layer before the code generator. `assist` is the client's selectable Deep Brief model (default for the legacy wire field `promptAssistModel`). `requestModel` is the server default for `/api/ai/brief` when the caller sends none. They are not duplicates even when both resolve to the same model id. `serverAuto*` is the create-chat fallback when the client did not already send a brief.

This is **not** the Prompt-assist button in the chat input — that one is the `prompt_rewrite` workload.

| Workload              | Default model               | Override env key                        |
| --------------------- | --------------------------- | --------------------------------------- |
| `assist`              | `openai/gpt-6.2-sol`        | `SAJTMASKIN_ASSIST_MODEL`               |
| `requestModel`        | `openai/gpt-6.2-sol`        | `SAJTMASKIN_BRIEF_MODEL`                |
| `serverAutoAnthropic` | `anthropic/claude-opus-5.5` | `SAJTMASKIN_AUTO_BRIEF_MODEL_ANTHROPIC` |
| `serverAutoOpenAI`    | `openai/gpt-6.2-sol`        | `SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI`    |

## Phase routing

A runtime caller is a non-test `src/` call to `resolvePhaseModel` or `resolvePhaseThinking` with this phase as a string literal.
`src/lib/models/phase-routing.ts` is excluded because it resolves and summarizes routing; it does not invoke a phase.

| Phase              | `anthropic`            | `codex`                | `max`                  | `premium`              | `pro`                  | `super`                | `ultra`                | `ultra-opus`           | Runtime caller                                                                                                                                                                                                                     |
| ------------------ | ---------------------- | ---------------------- | ---------------------- | ---------------------- | ---------------------- | ---------------------- | ---------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy-assistant` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `gpt-6.2-sol`          | No                                                                                                                                                                                                                                 |
| `fixer`            | `selected_build_model` | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `selected_build_model` | `selected_build_model` | `selected_build_model` | Yes (`src/app/api/engine/chats/[chatId]/repair/route.ts`, `src/lib/gen/autofix/llm-repair-gate.ts`, `src/lib/gen/verify/server-verify/repair-execution.ts`, `src/lib/models/repair-tier.ts`)                                       |
| `generator`        | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | Yes (`src/lib/api/engine/chats/chat-message-stream/codegen-turn.ts`, `src/lib/api/engine/chats/create-chat-stream-post.ts`, `src/lib/atlas/control-map-values.ts`, `src/lib/own-engine/session/own-engine-pipeline-generation.ts`) |
| `planner`          | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | `selected_build_model` | Yes (`src/lib/own-engine/session/own-engine-plan-mode.ts`, `src/lib/providers/own-engine/plan-mode-response.ts`)                                                                                                                   |
| `verifier`         | `selected_build_model` | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `gpt-6.2-sol`          | `selected_build_model` | `selected_build_model` | `selected_build_model` | Yes (`src/lib/gen/verify/verifier-pass.ts`)                                                                                                                                                                                        |
