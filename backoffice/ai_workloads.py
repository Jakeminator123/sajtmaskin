"""Modellval för backoffice-ytor som anropar en LLM — läst ur manifestet.

``config/ai_models/manifest.json`` är kanonisk ägare av vilken modell en
workload får använda. Den här modulen är den enda vägen dit från Python, så
ingen backoffice-sida hårdkodar ett modell-id och ingen sida får sin egen
tolkning av manifestet.

Tre poster hör hit (Fas D). Att de är **tre** och inte en är själva beslutet:

============================================  =============================
Post                                          Varför egen
============================================  =============================
``backoffice_scaffold_wizard_persona``        behöver vision (stillbild)
``backoffice_scaffold_wizard_guide``          ren text, billig modell räcker
``backoffice_dossier_curation``               eget skript, egen kostnadsbild
============================================  =============================

Wizarden läser **aldrig** ``analyze_presentation_vision``: den posten hör till
kroppsspråksanalysen i ``src/app/api/analyze-presentation/route.ts``. En delad
post skulle knyta två orelaterade features till samma modellbeslut, så att den
ena ändras av misstag när någon rör den andra.

Modulen är medvetet stdlib-only (``json`` + ``pathlib``) så både
``wizard_support.py`` och sidorna kan importera den utan att dra in Streamlit.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

MANIFEST_REL = "config/ai_models/manifest.json"

WORKLOAD_SCAFFOLD_WIZARD_PERSONA = "backoffice_scaffold_wizard_persona"
WORKLOAD_SCAFFOLD_WIZARD_GUIDE = "backoffice_scaffold_wizard_guide"
WORKLOAD_DOSSIER_CURATION = "backoffice_dossier_curation"

# Dokumenterad fallback när manifestet saknas eller inte går att tolka —
# backoffice ska inte krascha på en manifestfil, och en trasig fil ska inte
# tyst göra vision-gatingen mer tillåtande än manifestet. Paritet mot
# manifestet grindas i `backoffice/test_wizard_support_models.py`, så tuplarna
# kan inte drifta från posterna.
MODEL_FALLBACKS: dict[str, tuple[str, ...]] = {
    WORKLOAD_SCAFFOLD_WIZARD_PERSONA: ("gpt-6.1-terra",),
    WORKLOAD_SCAFFOLD_WIZARD_GUIDE: ("gpt-6.2-sol",),
    WORKLOAD_DOSSIER_CURATION: ("gpt-6.2-sol",),
}
VISION_FALLBACKS: dict[str, frozenset[str]] = {
    WORKLOAD_SCAFFOLD_WIZARD_PERSONA: frozenset({"gpt-6.1-terra", "gpt-6.2-sol"}),
}

_REASONING_EFFORTS = frozenset({"low", "medium", "high", "xhigh", "max"})

# OpenAI-nivån per workload, samma regel som `src/lib/openai/service-tier.ts`:
# ett giltigt `OPENAI_SERVICE_TIER` överstyr allt, sedan postens `serviceTier`,
# sedan `default` (standardpris). `priority` är Fast, ungefär dubbelt pris.
OPENAI_SERVICE_TIERS = ("default", "auto", "flex", "priority")
DEFAULT_SERVICE_TIER = "default"
PRICING_REL = "config/ai_models/pricing.json"

# En post styrs bara av sin `serviceTier` när koden i dess `codeEntry` skickar
# nivån vidare. Samma mönster grindas i
# `src/lib/ai-models/workload-service-tier.test.ts`.
SERVICE_TIER_WIRING_RE = re.compile(
    r"workloadOpenAIProviderOptions|workloadResponsesReasoning|workloadChatReasoningEffort"
    r"|workloadOpenAIServiceTierOption|resolve_service_tier"
)


def load_workload(repo_root: Path, workload_id: str) -> dict[str, Any] | None:
    """En ``workloads``-post ur AI-modellmanifestet, eller ``None``.

    ``None`` betyder "manifestet saknas, går inte att tolka, eller har inte
    posten" — anroparen faller då tillbaka på tabellerna ovan.
    """
    try:
        data = json.loads((repo_root / MANIFEST_REL).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    workloads = data.get("workloads") if isinstance(data, dict) else None
    if not isinstance(workloads, list):
        return None
    for entry in workloads:
        if isinstance(entry, dict) and entry.get("id") == workload_id:
            return entry
    return None


def resolve_model_alias(model: str) -> str:
    model = model.strip()
    if model in {"gpt-6.1-sol", "openai/gpt-6.1-sol"}:
        return "gpt-6.2-sol"
    return model


def _string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item.strip() for item in value if isinstance(item, str) and item.strip()]


def resolve_model_choices(repo_root: Path, workload_id: str) -> tuple[str, ...]:
    """Operatörens modellval för en workload: ``defaultModel`` först, sedan
    ``fallbackModels``. Dubbletter tas bort, ordningen behålls."""
    fallback = MODEL_FALLBACKS.get(workload_id, ())
    workload = load_workload(repo_root, workload_id)
    if workload is None:
        return fallback
    default_model = workload.get("defaultModel")
    ordered = (
        [default_model.strip()]
        if isinstance(default_model, str) and default_model.strip()
        else []
    )
    ordered += _string_list(workload.get("fallbackModels"))
    deduped = tuple(dict.fromkeys(resolve_model_alias(model) for model in ordered))
    return deduped or fallback


def resolve_default_model(repo_root: Path, workload_id: str) -> str:
    """Manifestets förstaval för workloaden. Tom sträng om varken manifestet
    eller fallback-tabellen har något — anroparen får då inte gissa ett id."""
    choices = resolve_model_choices(repo_root, workload_id)
    return choices[0] if choices else ""


def resolve_vision_models(repo_root: Path, workload_id: str) -> frozenset[str]:
    """Vilka av workloadens modeller som får ta emot bilder.

    En post utan ``visionModels`` har ingen vision-väg: tom mängd, och
    anroparen skickar bara text.
    """
    workload = load_workload(repo_root, workload_id)
    if workload is None:
        return VISION_FALLBACKS.get(workload_id, frozenset())
    return frozenset(resolve_model_alias(model) for model in _string_list(workload.get("visionModels")))


def model_supports_vision(repo_root: Path, workload_id: str, model: str) -> bool:
    """True bara när manifestet pekar ut exakt det modell-id:t som
    vision-kapabelt för workloaden."""
    return resolve_model_alias(model) in resolve_vision_models(repo_root, workload_id)


def parse_service_tier(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    tier = value.strip().lower()
    return tier if tier in OPENAI_SERVICE_TIERS else None


def resolve_service_tier(
    repo_root: Path,
    workload_id: str,
    env: Mapping[str, str] | None = None,
) -> str:
    """OpenAI-nivån för en workload: giltigt ``OPENAI_SERVICE_TIER`` först,
    sedan manifestets ``serviceTier``, sedan ``default``."""
    env_tier = parse_service_tier((os.environ if env is None else env).get("OPENAI_SERVICE_TIER"))
    if env_tier:
        return env_tier
    workload = load_workload(repo_root, workload_id)
    manifest_tier = parse_service_tier(workload.get("serviceTier")) if workload else None
    return manifest_tier or DEFAULT_SERVICE_TIER


def service_tier_wired(repo_root: Path, workload: Mapping[str, Any]) -> bool:
    """True när någon fil i postens ``codeEntry`` skickar workloadens nivå."""
    for rel in _string_list(workload.get("codeEntry")):
        try:
            text = (repo_root / rel).read_text(encoding="utf-8")
        except OSError:
            continue
        if SERVICE_TIER_WIRING_RE.search(text):
            return True
    return False


def service_tier_price_factor(repo_root: Path, model: str, tier: str) -> float | None:
    """Prisfaktor mot standard för en modell på en nivå, ur ``pricing.json``
    (1 M input + 1 M output). ``None`` när nivån saknar pris eller är ``auto``."""
    if tier == DEFAULT_SERVICE_TIER:
        return 1.0
    if tier not in OPENAI_SERVICE_TIERS or tier == "auto":
        return None
    try:
        pricing = json.loads((repo_root / PRICING_REL).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    models = pricing.get("models") if isinstance(pricing, dict) else None
    if not isinstance(models, dict):
        return None
    model_id = _bare_model_id(resolve_model_alias(model))
    for entry in models.values():
        if not isinstance(entry, dict) or model_id not in _string_list(entry.get("match")):
            continue
        tiers = entry.get("tiers") if isinstance(entry.get("tiers"), dict) else {}
        standard, other = tiers.get("standard"), tiers.get(tier)
        if not isinstance(standard, dict) or not isinstance(other, dict):
            return None
        base = float(standard.get("input", 0)) + float(standard.get("output", 0))
        if base <= 0:
            return None
        return round((float(other.get("input", 0)) + float(other.get("output", 0))) / base, 2)
    return None


def _bare_model_id(model: str) -> str:
    bare = model.strip().lower()
    if bare.startswith("openai/"):
        bare = bare[len("openai/") :]
    return bare


def resolve_reasoning_effort(repo_root: Path, workload_id: str, model: str) -> str | None:
    """Läs workloadens effort för de text- och bildmodeller som stöds här."""
    model_id = _bare_model_id(resolve_model_alias(model))
    if model_id not in {"gpt-6.2-sol", "gpt-6.1-terra"}:
        return None
    workload = load_workload(repo_root, workload_id)
    if workload is None:
        if model_id not in MODEL_FALLBACKS.get(workload_id, ()):
            return None
        return "low" if workload_id == WORKLOAD_SCAFFOLD_WIZARD_GUIDE else "medium"
    requested = workload.get("reasoningEffort")
    if not isinstance(requested, str):
        return None
    effort = requested.strip().lower()
    if effort not in _REASONING_EFFORTS:
        return None
    return effort
