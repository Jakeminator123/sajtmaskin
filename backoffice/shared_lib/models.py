from __future__ import annotations

from typing import Any

MODEL_LABELS = {
    "openai/gpt-6.2-sol": "OpenAI GPT-6.2 Sol",
    "openai/gpt-6.2-astra": "OpenAI GPT-6.2 Astra",
    "openai/gpt-6.1-terra": "OpenAI GPT-6.1 Terra",
    "openai/gpt-6.1-sol": "OpenAI GPT-6.1 Sol (→ GPT-6.2 Sol)",
    "openai/gpt-6-luna": "OpenAI GPT-6 Luna (→ GPT-6.2 Sol)",
    "openai/gpt-6-astra": "OpenAI GPT-6 Astra (→ GPT-6.2 Astra)",
    "openai/gpt-5.5": "OpenAI GPT-5.5",
    "openai/gpt-5.4": "OpenAI GPT-5.4",
    "openai/gpt-5.3-codex": "OpenAI GPT-5.3 Codex (deprecated → GPT-6.2 Sol)",
    "openai/gpt-5.6-sol": "OpenAI GPT-5.6 Sol",
    "openai/gpt-5.6-terra": "OpenAI GPT-5.6 Terra",
    "openai/gpt-5.6-luna": "OpenAI GPT-5.6 Luna (→ GPT-6.2 Sol)",
    "openai/gpt-5.2": "OpenAI GPT-5.2",
    "openai/gpt-5-mini": "OpenAI GPT-5 mini",
    "gpt-4o-mini": "GPT-4o mini (deprecated → GPT-6.2 Sol)",
    "gpt-4.1": "GPT-4.1 (deprecated → GPT-6.2 Sol)",
    "gpt-6.2-sol": "GPT-6.2 Sol",
    "gpt-6.2-astra": "GPT-6.2 Astra",
    "gpt-6.1-terra": "GPT-6.1 Terra",
    "gpt-6.1-sol": "GPT-6.1 Sol (→ GPT-6.2 Sol)",
    "gpt-6-luna": "GPT-6 Luna (→ GPT-6.2 Sol)",
    "gpt-6-astra": "GPT-6 Astra (→ GPT-6.2 Astra)",
    "gpt-5.6-sol": "GPT-5.6 Sol",
    "gpt-5.6-terra": "GPT-5.6 Terra",
    "gpt-5.6-luna": "GPT-5.6 Luna (→ GPT-6.2 Sol)",
    "gpt-5.5": "GPT-5.5",
    "gpt-5-mini": "GPT-5 mini",
    "gpt-5-nano": "GPT-5 nano",
    "gpt-5.3-codex-max": "GPT-5.3 Codex Max (deprecated → GPT-6.2 Sol)",
    "text-embedding-3-small": "OpenAI text-embedding-3-small",
    "whisper-1": "OpenAI Whisper-1",
    "gpt-transcribe": "gpt-transcribe",
    "claude-sonnet-4.6": "Claude Sonnet 4.6 (pensionerad → Claude Opus 4.8)",
    "claude-fable-5.2": "Claude Fable 5.2",
    "claude-opus-5.5": "Claude Opus 5.5",
    "claude-opus-4.8": "Claude Opus 4.8",
    "claude-opus-4.6": "Claude Opus 4.6",
    "anthropic/claude-sonnet-4.6": "Anthropic Claude Sonnet 4.6 (pensionerad → Claude Opus 4.8)",
    "anthropic/claude-fable-5.2": "Anthropic Claude Fable 5.2",
    "anthropic/claude-opus-5.5": "Anthropic Claude Opus 5.5",
    "anthropic/claude-opus-4.8": "Anthropic Claude Opus 4.8",
    "anthropic/claude-opus-4.6": "Anthropic Claude Opus 4.6",
    "anthropic-direct/claude-haiku-4-5-20251001": "Anthropic Claude Haiku 4.5 (direct)",
    "anthropic-direct/claude-sonnet-4-6": "Anthropic Claude Sonnet 4.6 (direct, pensionerad → Opus 4.8)",
    "anthropic-direct/claude-fable-5-2": "Anthropic Claude Fable 5.2 (direct)",
    "anthropic-direct/claude-opus-5-5": "Anthropic Claude Opus 5.5 (direct)",
    "anthropic-direct/claude-opus-4-8": "Anthropic Claude Opus 4.8 (direct)",
    "anthropic-direct/claude-opus-4-6": "Anthropic Claude Opus 4.6 (direct)",
    "selected_build_model": "Följ vald byggprofil (`selected_build_model`)",
}

# Tier order (cheapest first). `codex` and `anthropic` are hidden from the builder slider.
BUILD_PROFILE_ORDER = ("pro", "max", "premium", "ultra-opus", "ultra", "super", "codex", "anthropic")
TIER_LABELS_SV = {
    "pro": "Låg (pro)",
    "max": "Mellan (max)",
    "premium": "Hög (premium)",
    "ultra-opus": "Extra hög · Opus (ultra-opus)",
    "ultra": "Extra hög · Astra (ultra)",
    "super": "Super (super)",
    "codex": "Kod Max (codex, dold)",
    "anthropic": "Anthropic (dold)",
}
PHASE_ORDER = (
    "planner",
    "generator",
    "fixer",
    "verifier",
    "deploy-assistant",
)
REASONING_EFFORT_OPTIONS = ("none", "low", "medium", "high", "xhigh", "max")
REASONING_MODE_OPTIONS = ("standard", "pro")
# `OWN_MODEL_IDS` i `src/lib/models/catalog.ts` minus nycklarna i
# `RETIRED_MODEL_ALIAS`: ett pensionerat id (t.ex. `claude-sonnet-4.6`) körs aldrig,
# runtime byter det via `aliasRetiredModelId`. Paritet grindas i
# `backoffice/test_shared_manifest_parity.py`.
AVAILABLE_PHASE_MODELS = (
    "selected_build_model",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.1-terra",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.2",
    "claude-fable-5.2",
    "claude-opus-5.5",
    "claude-opus-4.8",
    "claude-opus-4.6",
)
PHASE_LABELS = {
    "planner": "Planner",
    "generator": "Generator",
    "fixer": "Fixer",
    "verifier": "Verifier",
    "deploy-assistant": "Deploy-assistant",
}
DEFAULT_PHASE_THINKING_BY_TIER: dict[str, dict[str, dict[str, Any]]] = {
    "premium": {
        "planner": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "generator": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "fixer": {"thinking": False, "reasoningEffort": "high"},
        "verifier": {"thinking": False, "reasoningEffort": "medium"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
    "pro": {
        "planner": {"thinking": True, "reasoningEffort": "high", "reasoningMode": "standard"},
        "generator": {"thinking": True, "reasoningEffort": "high", "reasoningMode": "standard"},
        "fixer": {"thinking": False, "reasoningEffort": "medium"},
        "verifier": {"thinking": False, "reasoningEffort": "medium"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
    "max": {
        "planner": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "generator": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "fixer": {"thinking": False, "reasoningEffort": "medium"},
        "verifier": {"thinking": False, "reasoningEffort": "medium"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
    "codex": {
        "planner": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "generator": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "fixer": {"thinking": False, "reasoningEffort": "medium"},
        "verifier": {"thinking": False, "reasoningEffort": "medium"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
    "anthropic": {
        "planner": {"thinking": True, "reasoningEffort": "high"},
        "generator": {"thinking": True, "reasoningEffort": "high"},
        "fixer": {"thinking": False, "reasoningEffort": "medium"},
        "verifier": {"thinking": False, "reasoningEffort": "medium"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
    "ultra": {
        "planner": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "generator": {"thinking": True, "reasoningEffort": "xhigh", "reasoningMode": "standard"},
        "fixer": {"thinking": True, "reasoningEffort": "high"},
        "verifier": {"thinking": True, "reasoningEffort": "high"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
    "ultra-opus": {
        "planner": {"thinking": True, "reasoningEffort": "xhigh"},
        "generator": {"thinking": True, "reasoningEffort": "xhigh"},
        "fixer": {"thinking": True, "reasoningEffort": "high"},
        "verifier": {"thinking": True, "reasoningEffort": "high"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
    "super": {
        "planner": {"thinking": True, "reasoningEffort": "high"},
        "generator": {"thinking": True, "reasoningEffort": "high"},
        "fixer": {"thinking": True, "reasoningEffort": "high"},
        "verifier": {"thinking": True, "reasoningEffort": "high"},
        "deploy-assistant": {"thinking": False, "reasoningEffort": "medium"},
    },
}
PHASE_TOKEN_BUDGET_NOTES = {
    "planner": ("tokenBudgets", "engineMaxOutputTokens", "Shares the engine token budget."),
    "generator": ("tokenBudgets", "engineMaxOutputTokens", "Shares the engine token budget."),
    "fixer": ("tokenBudgets", "autofixMaxOutputTokens", "Uses the autofix token budget."),
    "verifier": (
        "postGenerationPasses",
        "verifierMaxOutputTokens",
        "Uses the verifier token budget.",
    ),
    "deploy-assistant": (
        "tokenBudgets",
        "engineMaxOutputTokens",
        "Currently shares the engine token budget.",
    ),
}
PHASE_ROUTED_WORKLOADS = {
    "manual_repair_route_llm": "fixer",
    "server_verify_repair_llm": "fixer",
    "plan_mode_planner": "planner",
    "post_generation_verifier": "verifier",
}
ROUTE_LOCAL_WORKLOAD_MODELS = {
    "runtime_embeddings_query": (
        "text-embedding-3-small",
        "route-local constant",
        "Embeddings-modell för semantiska query-vektorer.",
    ),
    "transcribe": (
        "gpt-transcribe",
        "route-local constant",
        "Transkriptionsmodell, inte vanlig textmodell.",
    ),
}


def active_phase_model(model: str) -> str:
    """Resolve active OpenAI profile and phase selections to concrete model IDs."""
    model = model.strip().removeprefix("openai/")
    if model in ("gpt-6.1-sol", "gpt-6-luna", "gpt-5.6-luna"):
        return "gpt-6.2-sol"
    if model in ("gpt-6-astra", "gpt-6.1-astra"):
        return "gpt-6.2-astra"
    return model


def human_model_label(model: str) -> str:
    model = (model or "").strip()
    if not model:
        return "—"
    if model in MODEL_LABELS:
        return MODEL_LABELS[model]
    return model


def build_profile_defaults(manifest: dict[str, Any]) -> dict[str, str]:
    defaults = ((manifest.get("buildProfiles") or {}).get("defaults") or {})
    return {str(key): str(value or "").strip() for key, value in defaults.items()}


def phase_routing_defaults(manifest: dict[str, Any]) -> dict[str, dict[str, str]]:
    routing = ((manifest.get("phaseRouting") or {}).get("defaultByTier") or {})
    out: dict[str, dict[str, str]] = {}
    for tier, cfg in routing.items():
        if not isinstance(cfg, dict):
            continue
        out[str(tier)] = {str(key): str(value or "").strip() for key, value in cfg.items()}
    return out


def summarize_tier_models(models_by_tier: dict[str, str]) -> str:
    parts: list[str] = []
    for tier in BUILD_PROFILE_ORDER:
        model = models_by_tier.get(tier, "").strip()
        if model:
            parts.append(f"{TIER_LABELS_SV.get(tier, tier)}: {human_model_label(model)}")
    return " | ".join(parts) if parts else "—"


def phase_model_display_label(
    model_id: str,
    tier: str,
    build_defaults: dict[str, str],
) -> str:
    model_id = (model_id or "").strip()
    if model_id == "selected_build_model":
        tier_model = build_defaults.get(tier, "").strip()
        if tier_model:
            return f"Tier model ({human_model_label(active_phase_model(tier_model))})"
        return "Tier model"
    return human_model_label(active_phase_model(model_id))


def phase_thinking_defaults(manifest: dict[str, Any]) -> dict[str, dict[str, dict[str, Any]]]:
    stored = ((manifest.get("phaseRouting") or {}).get("thinkingByTier") or {})
    result: dict[str, dict[str, dict[str, Any]]] = {}
    for tier in BUILD_PROFILE_ORDER:
        tier_defaults = DEFAULT_PHASE_THINKING_BY_TIER.get(tier, {})
        tier_stored = stored.get(tier) if isinstance(stored, dict) else {}
        normalized: dict[str, dict[str, Any]] = {}
        for phase in PHASE_ORDER:
            default_cfg = tier_defaults.get(
                phase,
                {"thinking": False, "reasoningEffort": "medium"},
            )
            phase_cfg = tier_stored.get(phase, {}) if isinstance(tier_stored, dict) else {}
            normalized_phase = {
                "thinking": bool(phase_cfg.get("thinking", default_cfg["thinking"])),
                "reasoningEffort": str(
                    phase_cfg.get("reasoningEffort", default_cfg["reasoningEffort"])
                ).strip()
                or str(default_cfg["reasoningEffort"]),
            }
            reasoning_mode = str(
                phase_cfg.get("reasoningMode", default_cfg.get("reasoningMode", ""))
            ).strip()
            if reasoning_mode:
                normalized_phase["reasoningMode"] = reasoning_mode
            normalized[phase] = normalized_phase
        result[tier] = normalized
    return result


def write_phase_thinking(
    manifest: dict[str, Any],
    tier: str,
    phase: str,
    thinking: bool,
    effort: str,
    mode: str = "",
) -> None:
    phase_routing = manifest.setdefault("phaseRouting", {})
    thinking_by_tier = phase_routing.setdefault("thinkingByTier", {})
    tier_cfg = thinking_by_tier.setdefault(tier, {})
    phase_cfg = {
        "thinking": bool(thinking),
        "reasoningEffort": (effort or "medium").strip() or "medium",
    }
    normalized_mode = (mode or "").strip()
    if normalized_mode:
        phase_cfg["reasoningMode"] = normalized_mode
    tier_cfg[phase] = phase_cfg


def phase_token_budget_entry(manifest: dict[str, Any], phase: str) -> dict[str, Any]:
    group_name, key, note = PHASE_TOKEN_BUDGET_NOTES.get(
        phase,
        ("tokenBudgets", "engineMaxOutputTokens", "Shares the engine token budget."),
    )
    group = manifest.get(group_name) or {}
    entry = group.get(key) or {}
    return {
        "label": key,
        "default": entry.get("default"),
        "min": entry.get("min"),
        "max": entry.get("max"),
        "envKey": entry.get("envKey", ""),
        "note": note,
    }


def resolve_phase_models_for_dashboard(
    manifest: dict[str, Any],
    phase: str,
) -> dict[str, str]:
    build_defaults = build_profile_defaults(manifest)
    routing = phase_routing_defaults(manifest)
    resolved: dict[str, str] = {}
    for tier in BUILD_PROFILE_ORDER:
        phase_ref = routing.get(tier, {}).get(phase, "selected_build_model").strip()
        resolved[tier] = active_phase_model(
            build_defaults.get(tier, "").strip()
            if phase_ref == "selected_build_model"
            else phase_ref
        )
    return resolved


def describe_workload_model_resolution(
    workload: dict[str, Any],
    manifest: dict[str, Any],
) -> tuple[str, str, str]:
    workload_id = str(workload.get("id", "")).strip()
    explicit_default = str(workload.get("defaultModel", "")).strip()
    if explicit_default:
        return (
            human_model_label(explicit_default),
            "manifest.defaultModel",
            "Workloaden har ett eget explicit standardmodellval i manifestet.",
        )

    if workload_id == "own_engine_codegen":
        # Runtime: `resolvePhaseModel(tier, "generator")` — phaseRouting först,
        # `selected_build_model` faller tillbaka på buildProfiles.defaults.
        return (
            summarize_tier_models(resolve_phase_models_for_dashboard(manifest, "generator")),
            "phaseRouting.generator → buildProfiles.defaults",
            "Generatorn följer generator-fasen; `selected_build_model` betyder byggprofilens modell.",
        )

    if workload_id == "autofix_llm":
        fixer_models = summarize_tier_models(
            resolve_phase_models_for_dashboard(manifest, "fixer")
        )
        pro_default = build_profile_defaults(manifest).get("pro", "").strip()
        suffix = (
            f" Fallback när tier saknas: {human_model_label(pro_default)}."
            if pro_default
            else ""
        )
        return (
            fixer_models,
            "phaseRouting.fixer + pro fallback",
            "Autofix följer fixer-fasen när tier är känd." + suffix,
        )

    phase = PHASE_ROUTED_WORKLOADS.get(workload_id)
    if phase:
        return (
            summarize_tier_models(resolve_phase_models_for_dashboard(manifest, phase)),
            f"phaseRouting.{phase}",
            f"Workloaden följer {phase}-fasen för aktuell byggprofil/tier.",
        )

    if workload_id in ROUTE_LOCAL_WORKLOAD_MODELS:
        model_id, source, note = ROUTE_LOCAL_WORKLOAD_MODELS[workload_id]
        return (human_model_label(model_id), source, note)

    notes = str(workload.get("notes", "")).strip()
    if notes:
        return ("—", "notes / codeEntry", notes)

    return (
        "—",
        "inspect codeEntry",
        "Ingen explicit defaultModel i manifestet. Se codeEntry för faktisk källkod.",
    )
