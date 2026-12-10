from __future__ import annotations

import json
import os
from typing import Any

import streamlit as st

from backoffice.ai_workloads import (
    DEFAULT_SERVICE_TIER,
    OPENAI_SERVICE_TIERS,
    parse_service_tier,
    service_tier_price_factor,
    service_tier_wired,
)

from backoffice.shared import (
    AVAILABLE_PHASE_MODELS,
    BUILD_PROFILE_ORDER,
    TIER_LABELS_SV,
    PHASE_LABELS,
    PHASE_ORDER,
    REASONING_EFFORT_OPTIONS,
    REASONING_MODE_OPTIONS,
    BackofficeContext,
    describe_workload_model_resolution,
    find_workload,
    human_model_label,
    normalize_nonempty_lines,
    phase_model_display_label,
    phase_thinking_defaults,
    phase_token_budget_entry,
    read_json,
    read_route_maxduration_literals,
    read_text,
    validate_manifest_or_error,
    write_json,
    write_phase_thinking,
    write_text,
)
from backoffice.shared_lib.models import active_phase_model


def _resolve_phase_model_ref(phase_ref: str, tier_build_model: str) -> str:
    ref = active_phase_model(phase_ref or "") or "selected_build_model"
    if ref == "selected_build_model":
        return active_phase_model(tier_build_model or "") or "selected_build_model"
    return ref


def _render_tier_ladder_help(manifest: dict[str, Any], build_profiles: dict[str, Any]) -> None:
    """Explain the Låg→Mellan→Hög ladder from live manifest values."""

    routing = ((manifest.get("phaseRouting") or {}).get("defaultByTier") or {})
    thinking = ((manifest.get("phaseRouting") or {}).get("thinkingByTier") or {})
    notes = str((manifest.get("phaseRouting") or {}).get("notes") or "").strip()

    lines: list[str] = []
    for tier in BUILD_PROFILE_ORDER:
        build_model = str(build_profiles.get(tier, "")).strip() or "—"
        tier_routing = routing.get(tier) or {}
        tier_thinking = thinking.get(tier) or {}
        generator = tier_thinking.get("generator") or {}
        effort = str(generator.get("reasoningEffort") or "—")
        mode = str(generator.get("reasoningMode") or "—")
        fixer = _resolve_phase_model_ref(str(tier_routing.get("fixer", "")), build_model)
        verifier = _resolve_phase_model_ref(str(tier_routing.get("verifier", "")), build_model)
        lines.append(
            f"- **{TIER_LABELS_SV.get(tier, tier)}**: bygg `{build_model}`, "
            f"generator {effort}/{mode}, fixer `{fixer}`, verifier `{verifier}`"
        )
    with st.expander("Byggnivåernas modeller och resonemang", expanded=False):
        st.markdown("\n".join(lines))
        if notes:
            st.caption(notes)


def _guard_manifest_or_stop(manifest: dict[str, Any]) -> None:
    """Block the save when the proposed manifest breaks the schema.

    Validates against ``config/ai_models/manifest.schema.json`` and, on any
    error, renders ``st.error`` + ``st.stop()`` so the write never happens.
    No-op (returns) when the manifest is valid, leaving behavior identical to
    before for valid edits.
    """
    errs = validate_manifest_or_error(manifest)
    if errs:
        st.error(
            "Sparar inte — manifestet bryter mot schemat:\n"
            + "\n".join(f"- {message}" for message in errs)
        )
        st.stop()


def _setting_bounds(entry: dict[str, Any] | None, value: int) -> dict[str, int]:
    """``min_value``/``max_value`` för en ``{envKey, default, min, max}``-post.

    Tomt när posten saknar gränser eller när det sparade värdet redan ligger
    utanför dem (Streamlit kastar då) — spärren i ``validate_manifest_or_error``
    stoppar ändå sparningen tills värdet är inom intervallet.
    """
    entry = entry or {}
    low, high = entry.get("min"), entry.get("max")
    numeric = all(
        isinstance(bound, (int, float)) and not isinstance(bound, bool) for bound in (low, high)
    )
    if not numeric or not low <= value <= high:
        return {}
    return {"min_value": int(low), "max_value": int(high)}


def _setting_number_input(
    label: str,
    entry: dict[str, Any] | None,
    fallback: int,
    *,
    step: int,
    key: str,
    help: str | None = None,
) -> int:
    value = int((entry or {}).get("default", fallback))
    return st.number_input(
        label,
        value=value,
        step=step,
        key=key,
        help=help,
        **_setting_bounds(entry, value),
    )


_FLASH_KEY = "ai_models_flash"


def _flash(kind: str, text: str) -> None:
    """Köa ett meddelande som visas efter ``st.rerun()``.

    Element som renderas före en rerun raderas direkt, så ett ``st.success``
    följt av ``st.rerun()`` syns aldrig. :func:`_render_flash` visar kön överst
    i nästa körning.
    """
    messages = list(st.session_state.get(_FLASH_KEY) or [])
    messages.append((kind, text))
    st.session_state[_FLASH_KEY] = messages


def _render_flash() -> None:
    for kind, text in st.session_state.pop(_FLASH_KEY, None) or []:
        getattr(st, kind, st.info)(text)


def _render_route_timeout_save_notice() -> None:
    """Honest post-save notice for manifest writes that touch ``routeTimeouts``.

    The backoffice no longer patches the Next.js route ``maxDuration`` literals
    (the old Python regex sync was removed). It only saves the manifest; the
    literals are regenerated by the deterministic codegen and CI gates drift.
    """
    _flash("success", "Manifestet är sparat.")
    _flash(
        "info",
        "Backoffice uppdaterar inte längre Next.js route-literals direkt.\n\n"
        "- Kör `npm run route-timeouts:sync` för att regenerera "
        "`export const maxDuration` i route-filerna.\n"
        "- CI/preflight kontrollerar drift med `npm run route-timeouts:check`.",
    )


def _render_route_timeout_drift_status(ctx: BackofficeContext, manifest: dict[str, Any]) -> None:
    """Read-only drift panel: manifest value vs on-disk ``maxDuration`` per route.

    Pure status surface — no Node execution, no writes. The canonical owner of
    the literals is `scripts/ai-models/sync-route-timeouts.mjs`; this just helps
    the operator see whether the committed route files are in sync before they
    run the codegen.
    """
    route_timeouts = manifest.get("routeTimeouts") or {}
    rows: list[dict[str, Any]] = []
    any_drift = False
    for entry in read_route_maxduration_literals(ctx.repo_root):
        field = entry["manifestField"]
        manifest_value = (route_timeouts.get(field) or {}).get("default")
        literal = entry["literal"]
        if literal is None:
            status = "⚠️ saknas / ej exakt 1 literal"
            any_drift = True
        elif manifest_value is None:
            status = "⚠️ manifestfält saknas"
            any_drift = True
        elif int(literal) == int(manifest_value):
            status = "✅ i synk"
        else:
            status = "❌ DRIFT"
            any_drift = True
        rows.append(
            {
                "route": entry["rel"],
                "manifestField": field,
                "manifestvärde": manifest_value if manifest_value is not None else "—",
                "maxDuration (fil)": literal if literal is not None else "—",
                "status": status,
            }
        )

    st.markdown("#### Route `maxDuration`-drift (read-only)")
    st.caption(
        "Speglar `config/ai_models/manifest.json` `routeTimeouts.*.default` mot de "
        "statiska `export const maxDuration = N;`-literalerna i route-filerna. "
        "Routelistan läses ur `scripts/ai-models/route-timeout-targets.mjs`. "
        "Backoffice skriver inte literalerna — kör `npm run route-timeouts:sync` "
        "(CI-gatas av `npm run route-timeouts:check`)."
    )
    st.dataframe(rows, hide_index=True, width="stretch")
    if any_drift:
        st.warning(
            "Minst en route är ur synk med manifestet. Kör `npm run route-timeouts:sync` "
            "och committa route-filerna."
        )


def _render_generator_chain(
    ctx: BackofficeContext,
    man_path,
    manifest: dict[str, Any],
) -> None:
    build_profiles = manifest.setdefault("buildProfiles", {}).setdefault("defaults", {})
    quality_map = manifest.setdefault("qualityToOwnEngineModel", {})
    phase_routing = manifest.setdefault("phaseRouting", {}).setdefault("defaultByTier", {})

    planner = find_workload(manifest, "plan_mode_planner") or {}
    brief = find_workload(manifest, "brief_structured") or {}
    verifier = find_workload(manifest, "post_generation_verifier") or {}
    manual_repair = find_workload(manifest, "manual_repair_route_llm") or {}
    server_repair = find_workload(manifest, "server_verify_repair_llm") or {}

    st.markdown("### Kedjan i klarspråk")
    st.markdown(
        f"1. **Första fritextprompten** kan först gå via **brief** ({human_model_label(brief.get('defaultModel', ''))}) om klienten eller servern behöver struktur.\n"
        f"2. Därefter går den in i **själva byggmodellen** ({human_model_label(build_profiles.get('max', ''))} när profilen är `max`).\n"
        f"3. Om du väljer **planläge** används planner-fasen ({planner.get('notes') or 'styrs av phase routing'}).\n"
        f"4. Efter syntax körs **verifier** ({verifier.get('notes') or 'styrs av phase routing'}).\n"
        f"5. Om kvaliteten fortfarande faller kan **RepairGate** försöka laga residual — både i explicit repair-route och i background verify."
    )
    st.caption(
        "Begrepp: `planner` = tänk/plan före kod, `generator` = bygger sajten, Normalize = deterministisk regex/AST-fix, RepairGate = modelldriven reparation, `verifier` = efterkontroll i bakgrunden."
    )
    st.info(
        "Latens i vanliga website-flöden styrs inte bara av vald modell, utan också av `BuildSpec`: `qualityTarget`, `contextPolicy`, deep-brief-gating och `reasoning_effort`."
    )

    st.markdown("### Byggprofiler (own-engine, den som skriver sajtens kod)")
    profile_inputs: dict[str, str] = {}
    cols = st.columns(len(BUILD_PROFILE_ORDER), gap="small")
    for col, key in zip(cols, BUILD_PROFILE_ORDER):
        with col:
            profile_inputs[key] = st.text_input(
                TIER_LABELS_SV.get(key, key),
                value=active_phase_model(str(build_profiles.get(key, ""))),
                help="Konkret modell-ID som används när denna byggprofil väljs i buildern.",
                key=f"bp_{key}",
            )

    st.markdown("### Kvalitetsnivå → modell")
    quality_inputs: dict[str, str] = {}
    quality_cols = st.columns(5, gap="small")
    for col, key in zip(quality_cols, ["light", "standard", "pro", "premium", "max"]):
        with col:
            quality_inputs[key] = st.text_input(
                key,
                value=active_phase_model(str(quality_map.get(key, ""))),
                key=f"quality_{key}",
            )

    st.markdown("### Phase routing (vem gör vad i kedjan)")
    st.caption(
        "Sätt `selected_build_model` om fasen ska följa användarens valda byggprofil. Planner/generator kräver fortfarande att builderns vanliga thinking-toggle är på."
    )
    _render_tier_ladder_help(manifest, build_profiles)
    thinking_defaults = phase_thinking_defaults(manifest)
    edited_routing: dict[str, dict[str, str]] = {}
    edited_thinking: dict[str, dict[str, dict[str, Any]]] = {}
    tier_tabs = st.tabs([TIER_LABELS_SV.get(tier, tier) for tier in BUILD_PROFILE_ORDER])
    for idx, tier in enumerate(BUILD_PROFILE_ORDER):
        tier_cfg = phase_routing.get(tier) or {}
        tier_thinking = thinking_defaults.get(tier) or {}
        edited_routing[tier] = {}
        edited_thinking[tier] = {}
        with tier_tabs[idx]:
            for phase in PHASE_ORDER:
                current_model = active_phase_model(str(tier_cfg.get(phase, ""))) or "selected_build_model"
                current_thinking_cfg = tier_thinking.get(phase) or {}
                current_thinking = bool(current_thinking_cfg.get("thinking", False))
                current_effort = str(current_thinking_cfg.get("reasoningEffort", "medium")).strip() or "medium"
                current_mode = str(current_thinking_cfg.get("reasoningMode", "")).strip()
                budget = phase_token_budget_entry(manifest, phase)
                st.markdown(f"#### {PHASE_LABELS.get(phase, phase)}")
                c1, c2, c3, c4, c5 = st.columns([1.7, 0.8, 1.0, 1.0, 1.1])
                with c1:
                    # Keep unknown/legacy stored ids visible so a save does not
                    # silently rewrite them to selected_build_model (index 0).
                    model_choices = list(AVAILABLE_PHASE_MODELS)
                    if current_model not in model_choices:
                        model_choices = [current_model, *model_choices]
                    model_value = st.selectbox(
                        "Model",
                        model_choices,
                        index=model_choices.index(current_model),
                        key=f"cfg_phase_model_{tier}_{phase}",
                        format_func=lambda model_id, _tier=tier: phase_model_display_label(
                            model_id,
                            _tier,
                            profile_inputs,
                        ),
                    )
                resolved_model_value = _resolve_phase_model_ref(model_value, profile_inputs[tier])
                supports_reasoning_mode = resolved_model_value.startswith(("gpt-5.6-", "gpt-6"))
                with c2:
                    thinking_value = st.toggle(
                        "Thinking",
                        value=current_thinking,
                        key=f"cfg_phase_thinking_{tier}_{phase}",
                    )
                with c3:
                    effort_value = st.selectbox(
                        "Reasoning effort",
                        REASONING_EFFORT_OPTIONS,
                        index=REASONING_EFFORT_OPTIONS.index(current_effort)
                        if current_effort in REASONING_EFFORT_OPTIONS
                        else REASONING_EFFORT_OPTIONS.index("medium"),
                        key=f"cfg_phase_effort_{tier}_{phase}",
                        disabled=not thinking_value,
                    )
                with c4:
                    mode_options = ("", *REASONING_MODE_OPTIONS)
                    mode_value = st.selectbox(
                        "Reasoning mode",
                        mode_options,
                        index=mode_options.index(current_mode)
                        if current_mode in mode_options
                        else 0,
                        key=f"cfg_phase_mode_{tier}_{phase}",
                        format_func=lambda value: value or "—",
                        disabled=not thinking_value or not supports_reasoning_mode,
                    )
                with c5:
                    st.text_input(
                        "Resolved model",
                        value=human_model_label(resolved_model_value),
                        key=f"cfg_phase_resolved_{tier}_{phase}",
                        disabled=True,
                    )
                st.caption(
                    f"Budget: `{budget['label']}` default={budget['default']} min={budget['min']} max={budget['max']} env={budget['envKey'] or '—'}. {budget['note']}"
                )
                edited_routing[tier][phase] = model_value
                edited_thinking[tier][phase] = {
                    "thinking": thinking_value,
                    "reasoningEffort": effort_value,
                    "reasoningMode": mode_value if supports_reasoning_mode else "",
                }

    st.markdown("### Repair-kedjor som påverkas av samma routing")
    st.markdown(
        f"- **Manuell repair-route:** {manual_repair.get('title', '—')}  \n"
        f"- **Server verify repair:** {server_repair.get('title', '—')}"
    )

    if st.button("Spara generator-kedja", type="primary"):
        for key, value in profile_inputs.items():
            build_profiles[key] = active_phase_model(value)
        for key, value in quality_inputs.items():
            quality_map[key] = active_phase_model(value)
        manifest.setdefault("phaseRouting", {})["defaultByTier"] = edited_routing
        for tier, phase_entries in edited_thinking.items():
            for phase, cfg in phase_entries.items():
                write_phase_thinking(
                    manifest,
                    tier,
                    phase,
                    bool(cfg.get("thinking", False)),
                    str(cfg.get("reasoningEffort", "medium")),
                    str(cfg.get("reasoningMode", "")),
                )
        _guard_manifest_or_stop(manifest)
        write_json(man_path, manifest)
        _flash("success", "Sparat generator-kedjan.")
        st.rerun()


def _render_markdown_docs(ctx: BackofficeContext) -> None:
    am_dir = ctx.config_dir / "ai_models"
    docs = sorted(am_dir.glob("*.md")) + sorted(am_dir.glob("*.txt"))
    names = [d.name for d in docs]
    pick = st.selectbox("Dokument", names, index=0) if names else None
    if pick:
        dp = am_dir / pick
        body = read_text(dp)
        body_e = st.text_area(pick, value=body, height=460, key=f"am_doc_{pick}")
        if st.button("Spara ai_models-dokument"):
            write_text(dp, body_e)
            st.success("Sparat.")


def _render_assist_brief(man_path, manifest: dict[str, Any]) -> None:
    """Redigerar **Briefing**-lagret, i första hand dess LLM-steg **Deep Brief**.

    Manifestet har en toppnyckel `briefing`. `defaults.assist` är klientens
    valbara Deep Brief-modell; `defaults.requestModel` är serverns default för
    `/api/ai/brief` när anroparen inte skickar någon. De är inte dubbletter.

    Rör inte knappen **Prompt-assist**: den ligger i chattinputen, rättar bara
    utkastet och styrs av workload `prompt_rewrite` — en annan flik.
    """
    briefing_root = manifest.setdefault("briefing", {})
    briefing = briefing_root.setdefault("defaults", {})
    briefing_allowed = briefing_root.setdefault("allowed", {})

    st.caption(
        "Deep Brief = LLM-steget som expanderar fritext till `siteBriefSchema` "
        "före orkestrering. Inte knappen **Prompt-assist** i chattinputen "
        "(den ligger under Workloads → `prompt_rewrite`). "
        "`assist` och `requestModel` är två fält i `briefing.defaults`."
    )

    assist_default = st.text_input(
        "Deep Brief: standardmodell",
        value=str(briefing.get("assist", "")),
        key="assist_default_model",
        help="Manifest: `briefing.defaults.assist` · env `SAJTMASKIN_ASSIST_MODEL`.",
    )
    request_model = st.text_input(
        "API `/api/ai/brief` (förvald modell)",
        value=str(briefing.get("requestModel", "")),
        key="brief_request_model",
    )
    auto_openai = st.text_input(
        "Server auto-brief: OpenAI-standard",
        value=str(briefing.get("serverAutoOpenAI", "")),
        key="brief_auto_openai",
    )
    auto_anthropic = st.text_input(
        "Server auto-brief: Anthropic-standard",
        value=str(briefing.get("serverAutoAnthropic", "")),
        key="brief_auto_anthropic",
    )
    gateway_text = st.text_area(
        "Deep Brief: tillåtna modeller via gateway (en per rad)",
        value="\n".join(briefing_allowed.get("gatewayClassModels") or []),
        height=140,
        key="assist_gateway_models",
        help="Manifest: `briefing.allowed.gatewayClassModels`.",
    )
    anthropic_direct_text = st.text_area(
        "Deep Brief: tillåtna Anthropic direct-modeller (en per rad)",
        value="\n".join(briefing_allowed.get("anthropicDirectModels") or []),
        height=120,
        key="assist_anthropic_direct_models",
        help="Manifest: `briefing.allowed.anthropicDirectModels`.",
    )

    if st.button("Spara Deep Brief / Briefing", type="primary"):
        _apply_briefing_edits(
            manifest,
            assist=assist_default,
            request_model=request_model,
            auto_openai=auto_openai,
            auto_anthropic=auto_anthropic,
            gateway_text=gateway_text,
            anthropic_direct_text=anthropic_direct_text,
        )
        _guard_manifest_or_stop(manifest)
        write_json(man_path, manifest)
        _flash("success", "Sparat Deep Brief / Briefing.")
        st.rerun()


def _apply_briefing_edits(
    manifest: dict[str, Any],
    *,
    assist: str,
    request_model: str,
    auto_openai: str,
    auto_anthropic: str,
    gateway_text: str,
    anthropic_direct_text: str,
) -> None:
    """Skriv Deep Brief-formulärets värden till ``manifest['briefing']``.

    ``allowed.models`` är unionen gateway + direct (``manifest-parity.test.ts``
    kräver exakt den ordningen), så den skrivs om från de två listorna i stället
    för att bli kvar som en gammal kopia.
    """
    briefing_root = manifest.setdefault("briefing", {})
    briefing = briefing_root.setdefault("defaults", {})
    briefing_allowed = briefing_root.setdefault("allowed", {})
    briefing["assist"] = assist.strip()
    briefing.pop("polish", None)
    briefing_root.setdefault("envKeys", {}).pop("polish", None)
    gateway = normalize_nonempty_lines(gateway_text)
    direct = normalize_nonempty_lines(anthropic_direct_text)
    briefing_allowed["gatewayClassModels"] = gateway
    briefing_allowed["anthropicDirectModels"] = direct
    briefing_allowed["models"] = [*gateway, *direct]
    briefing["requestModel"] = request_model.strip()
    briefing["serverAutoOpenAI"] = auto_openai.strip()
    briefing["serverAutoAnthropic"] = auto_anthropic.strip()
    briefing_root.setdefault("envKeys", {}).setdefault("assist", "SAJTMASKIN_ASSIST_MODEL")
    manifest.pop("promptAssist", None)


def _render_prompt_orchestration(man_path, manifest: dict[str, Any]) -> None:
    orchestration = manifest.setdefault("promptOrchestration", {})
    hard_caps = orchestration.setdefault("hardCaps", {})
    soft_targets = orchestration.setdefault("softTargets", {})
    phase_thresholds = orchestration.setdefault("phaseThresholds", {})

    max_chat_message = _setting_number_input(
        "Max längd: användarens prompt till build-route",
        hard_caps.get("maxChatMessageChars"),
        800000,
        step=5000,
        key="po_max_chat_message",
    )
    warn_chat_message = _setting_number_input(
        "Varningsnivå: lång användarprompt",
        hard_caps.get("warnChatMessageChars"),
        500000,
        step=5000,
        key="po_warn_chat_message",
    )
    max_chat_system = _setting_number_input(
        "Max längd: systemprompt / instruktioner",
        hard_caps.get("maxChatSystemChars"),
        600000,
        step=5000,
        key="po_max_chat_system",
    )
    warn_chat_system = _setting_number_input(
        "Varningsnivå: lång systemprompt / instruktioner",
        hard_caps.get("warnChatSystemChars"),
        350000,
        step=5000,
        key="po_warn_chat_system",
    )
    max_handoff = _setting_number_input(
        "Max längd: prompt-handoff mellan steg",
        hard_caps.get("maxPromptHandoffChars"),
        800000,
        step=5000,
        key="po_max_handoff",
    )
    max_brief_prompt = _setting_number_input(
        "Max längd: prompt till structured brief",
        hard_caps.get("maxAiBriefPromptChars"),
        800000,
        step=5000,
        key="po_max_brief",
    )
    c1, c2, c3 = st.columns(3)
    with c1:
        soft_freeform = _setting_number_input(
            "Fritext",
            soft_targets.get("freeformChars"),
            75000,
            step=1000,
            key="po_soft_freeform",
        )
        soft_template = _setting_number_input(
            "Template / kategori",
            soft_targets.get("templateChars"),
            50000,
            step=1000,
            key="po_soft_template",
        )
        soft_followup = _setting_number_input(
            "Uppföljning",
            soft_targets.get("followupChars"),
            70000,
            step=1000,
            key="po_soft_followup",
        )
    with c2:
        soft_wizard = _setting_number_input(
            "Wizard",
            soft_targets.get("wizardChars"),
            85000,
            step=1000,
            key="po_soft_wizard",
        )
        soft_audit = _setting_number_input(
            "Audit",
            soft_targets.get("auditChars"),
            110000,
            step=1000,
            key="po_soft_audit",
        )
    with c3:
        soft_technical = _setting_number_input(
            "Teknisk follow-up",
            soft_targets.get("technicalChars"),
            95000,
            step=1000,
            key="po_soft_technical",
        )
        soft_app = _setting_number_input(
            "App",
            soft_targets.get("appChars"),
            90000,
            step=1000,
            key="po_soft_app",
        )

    phase_default = _setting_number_input(
        "Stor prompt: plan-build-polish-tröskel",
        phase_thresholds.get("defaultChars"),
        180000,
        step=2000,
        key="po_phase_default",
    )
    phase_audit = _setting_number_input(
        "Stor audit: plan-build-polish-tröskel",
        phase_thresholds.get("auditChars"),
        140000,
        step=2000,
        key="po_phase_audit",
    )

    if st.button("Spara första prompten / orkestrering", type="primary"):
        hard_caps.setdefault("maxChatMessageChars", {})["default"] = int(max_chat_message)
        hard_caps.setdefault("warnChatMessageChars", {})["default"] = int(warn_chat_message)
        hard_caps.setdefault("maxChatSystemChars", {})["default"] = int(max_chat_system)
        hard_caps.setdefault("warnChatSystemChars", {})["default"] = int(warn_chat_system)
        hard_caps.setdefault("maxPromptHandoffChars", {})["default"] = int(max_handoff)
        hard_caps.setdefault("maxAiBriefPromptChars", {})["default"] = int(max_brief_prompt)
        hard_caps.pop("maxAiChatMessageChars", None)
        soft_targets.setdefault("freeformChars", {})["default"] = int(soft_freeform)
        soft_targets.setdefault("templateChars", {})["default"] = int(soft_template)
        soft_targets.setdefault("followupChars", {})["default"] = int(soft_followup)
        soft_targets.setdefault("wizardChars", {})["default"] = int(soft_wizard)
        soft_targets.setdefault("auditChars", {})["default"] = int(soft_audit)
        soft_targets.setdefault("technicalChars", {})["default"] = int(soft_technical)
        soft_targets.setdefault("appChars", {})["default"] = int(soft_app)
        phase_thresholds.setdefault("defaultChars", {})["default"] = int(phase_default)
        phase_thresholds.setdefault("auditChars", {})["default"] = int(phase_audit)
        _guard_manifest_or_stop(manifest)
        write_json(man_path, manifest)
        _flash("success", "Sparat orkestreringsgränserna.")
        st.rerun()


PROVIDER_RULE_KINDS = ("database", "auth", "payment", "integration")
PROVIDER_RULE_STATUSES = ("chosen", "unresolved", "optional")


def _provider_rule_rows(provider_rules: list[Any]) -> list[dict[str, Any]]:
    """Tabellrader för ``preGenerationContracts.providerRules``.

    ``#`` är regelns index i manifestet; sparningen slår ihop raden med just den
    regeln så att fält som inte visas i tabellen överlever.
    """
    rows: list[dict[str, Any]] = []
    for index, rule in enumerate(provider_rules):
        if not isinstance(rule, dict):
            continue
        rows.append(
            {
                "#": index,
                "kind": str(rule.get("kind", "")),
                "providerKey": str(rule.get("providerKey", "")),
                "provider": str(rule.get("provider", "")),
                "name": str(rule.get("name", "")),
                "envVars": ", ".join(rule.get("envVars") or []),
                "matchPatterns": json.dumps(rule.get("matchPatterns") or [], ensure_ascii=False),
                "status": str(rule.get("status", "")),
                "reason": str(rule.get("reason", "")),
            }
        )
    return rows


def _row_index(value: Any) -> int | None:
    # data_editor kan returnera indexet som float (pandas) och nya rader som None/NaN.
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and (value != value or not value.is_integer()):
        return None
    return int(value)


def _cell(row: dict[str, Any], key: str) -> str:
    value = row.get(key)
    if value is None or (isinstance(value, float) and value != value):
        return ""
    return str(value)


def _merge_provider_rule_rows(
    original_rules: list[Any],
    edited_rows: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[str]]:
    """Slå ihop redigerade tabellrader med originalreglerna.

    Returnerar ``(regler, fel)``. En rad med ``#`` utgår från originalregeln och
    skriver bara över de visade fälten; en ny rad (utan ``#``) får bara dem.
    Borttagna rader försvinner. En oförändrad tabell ger identiska regler.
    """
    merged: list[dict[str, Any]] = []
    errors: list[str] = []
    for position, row in enumerate(edited_rows, start=1):
        index = _row_index(row.get("#"))
        base = (
            original_rules[index]
            if index is not None
            and 0 <= index < len(original_rules)
            and isinstance(original_rules[index], dict)
            else None
        )
        kind = _cell(row, "kind").strip()
        provider_key = _cell(row, "providerKey").strip()
        provider = _cell(row, "provider").strip()
        if base is None and not (kind or provider_key or provider):
            continue
        label = f"rad {position}" + (f" (#{index})" if base is not None else " (ny)")
        if kind not in PROVIDER_RULE_KINDS:
            errors.append(f"{label}: ogiltig typ `{kind}`.")
        if not provider_key:
            errors.append(f"{label}: `providerKey` krävs.")
        if not provider:
            errors.append(f"{label}: `provider` krävs.")
        status = _cell(row, "status").strip()
        if status and status not in PROVIDER_RULE_STATUSES:
            errors.append(f"{label}: ogiltig status `{status}`.")
        raw_patterns = _cell(row, "matchPatterns").strip() or "[]"
        try:
            patterns = json.loads(raw_patterns)
        except json.JSONDecodeError as exc:
            errors.append(f"{label}: träffmönstren är inte en JSON-lista ({exc}).")
            continue
        if not isinstance(patterns, list) or not all(isinstance(item, str) for item in patterns):
            errors.append(f"{label}: träffmönstren måste vara en JSON-lista med strängar.")
            continue
        edited = {
            "kind": kind,
            "providerKey": provider_key,
            "provider": provider,
            "name": _cell(row, "name").strip() or provider,
            "envVars": [item.strip() for item in _cell(row, "envVars").split(",") if item.strip()],
            "matchPatterns": [item for item in patterns if item.strip()],
            "reason": _cell(row, "reason"),
        }
        rule = dict(base) if base is not None else {}
        rule.update(edited)
        if status:
            rule["status"] = status
        else:
            rule.pop("status", None)
        merged.append(rule)
    return merged, errors


def _render_provider_contracts(man_path, manifest: dict[str, Any]) -> None:
    contracts_cfg = manifest.setdefault("preGenerationContracts", {})
    contract_defaults = contracts_cfg.setdefault("defaults", {})
    provider_rules = contracts_cfg.setdefault("providerRules", [])

    fallback_db = st.text_input(
        "Fallback-databas",
        value=str(contract_defaults.get("fallbackDatabaseProvider", "SQLite")),
        key="contracts_fallback_db",
    )
    fallback_auth = st.text_input(
        "Fallback-auth",
        value=str(contract_defaults.get("fallbackAuthProvider", "NextAuth / Auth.js")),
        key="contracts_fallback_auth",
    )
    fallback_payment = st.text_input(
        "Fallback-betalprovider",
        value=str(contract_defaults.get("fallbackPaymentProvider", "Stripe")),
        key="contracts_fallback_payment",
    )

    rows = _provider_rule_rows(provider_rules)
    st.caption(
        "`#` är originalradens plats och kopplar redigeringen till rätt regel. Fält som "
        "inte visas här (`dossierCapability`, `packageRoots`, `purposePatterns`, "
        "`methodOnly`) behålls från originalregeln — redigera dem i fliken manifest.json. "
        "Träffmönster skrivs som JSON-lista, eftersom regexar själva innehåller `|`."
    )
    edited_rules = st.data_editor(
        rows,
        num_rows="dynamic",
        hide_index=True,
        width="stretch",
        key="contract_rules_editor",
        disabled=["#"],
        column_config={
            "#": st.column_config.NumberColumn("#"),
            "kind": st.column_config.SelectboxColumn(
                "Typ",
                options=list(PROVIDER_RULE_KINDS),
                required=True,
            ),
            "providerKey": st.column_config.TextColumn("providerKey", required=True),
            "provider": st.column_config.TextColumn("Provider"),
            "name": st.column_config.TextColumn("Namn"),
            "envVars": st.column_config.TextColumn("Env-nycklar (kommaseparerat)"),
            "matchPatterns": st.column_config.TextColumn("Träffmönster (JSON-lista med regexar)"),
            "status": st.column_config.SelectboxColumn(
                "Status", options=["", *PROVIDER_RULE_STATUSES]
            ),
            "reason": st.column_config.TextColumn("Varför"),
        },
    )

    if st.button("Spara provider / kontrakt", type="primary"):
        merged_rules, row_errors = _merge_provider_rule_rows(provider_rules, edited_rules)
        if row_errors:
            st.error(
                "Sparar inte — rader med fel:\n"
                + "\n".join(f"- {message}" for message in row_errors)
            )
            st.stop()
        contract_defaults["fallbackDatabaseProvider"] = fallback_db.strip()
        contract_defaults["fallbackAuthProvider"] = fallback_auth.strip()
        contract_defaults["fallbackPaymentProvider"] = fallback_payment.strip()
        contracts_cfg["providerRules"] = merged_rules
        _guard_manifest_or_stop(manifest)
        write_json(man_path, manifest)
        _flash("success", "Sparat provider-/kontraktsregler.")
        st.rerun()


def _render_repair_budget_timeout(ctx: BackofficeContext, man_path, manifest: dict[str, Any]) -> None:
    tb = manifest.setdefault("tokenBudgets", {})
    rt = manifest.setdefault("routeTimeouts", {})
    rp = manifest.setdefault("repairPolicies", {})

    engine_tokens = _setting_number_input(
        "Build/generator max output tokens",
        tb.get("engineMaxOutputTokens"),
        82768,
        step=1024,
        key="tb_engine",
    )
    autofix_tokens = _setting_number_input(
        "Normalize / RepairGate max output tokens",
        tb.get("autofixMaxOutputTokens"),
        82000,
        step=512,
        key="tb_autofix",
    )
    assist_tokens = _setting_number_input(
        "Deep Brief: max output tokens",
        tb.get("assistMaxOutputTokens"),
        82768,
        step=1024,
        key="tb_assist",
        help="Manifest: `tokenBudgets.assistMaxOutputTokens` (legacy-namn).",
    )
    engine_timeout = _setting_number_input(
        "Build-route maxDuration (sekunder)",
        rt.get("engineRouteMaxDurationSeconds"),
        950,
        step=10,
        key="rt_engine",
    )
    assist_timeout = _setting_number_input(
        "Deep Brief-routen `/api/ai/brief`: maxDuration (sekunder)",
        rt.get("assistRouteMaxDurationSeconds"),
        750,
        step=10,
        key="rt_assist",
        help="Manifest: `routeTimeouts.assistRouteMaxDurationSeconds` (legacy-namn).",
    )
    verify_repair_timeout = _setting_number_input(
        "Verify/repair-route maxDuration (sekunder)",
        rt.get("verifyRepairRouteMaxDurationSeconds"),
        420,
        step=10,
        key="rt_verify_repair",
        help="Quality-gate och manuell repair. Styr även stale-verification-watchdog.",
    )
    stream_timeout = _setting_number_input(
        "Klientens tystnadsvakt i byggströmmen (millisekunder)",
        rt.get("streamSafetyTimeoutMs"),
        50000,
        step=1000,
        key="rt_stream",
        help="Så länge får en startad byggström vara tyst innan klienten ger upp den och läser byggets läge. "
        "Servern pingar var 15:e sekund; håll värdet över några missade pingar.",
    )

    _render_route_timeout_drift_status(ctx, manifest)

    pgp = manifest.setdefault("postGenerationPasses", {})
    p_ver_tok = pgp.setdefault("verifierMaxOutputTokens", {})
    p_ver_ms = pgp.setdefault("verifierTimeoutMs", {})
    p_ver_snip = pgp.setdefault("verifierSnippetCharsPerFile", {})
    ver_out = _setting_number_input(
        "Verifier: max output tokens",
        p_ver_tok,
        32000,
        step=256,
        key="pgp_ver_out",
    )
    ver_ms = _setting_number_input(
        "Verifier: timeout (ms)",
        p_ver_ms,
        120000,
        step=1000,
        key="pgp_ver_ms",
    )
    ver_snip = _setting_number_input(
        "Verifier: snippet-tecken per fil",
        p_ver_snip,
        40000,
        step=500,
        key="pgp_ver_snip",
    )

    qg = manifest.setdefault("qualityGateTiers", {})
    st.markdown("#### RenderGate / ReleaseGate-lanes")
    st.caption(
        "Konsoliderade 2026-04 från fyra lanes (`tier2`, `serverVerify`, `promotion`, `interactive`) till två: "
        "`designPreview` (F2 / RenderGate) och `integrationsBuild` (F3 / ReleaseGate). Ändras här eller direkt i `manifest.json`."
    )
    qg_design = ", ".join(qg.get("designPreview") or ["typecheck"])
    qg_int = ", ".join(qg.get("integrationsBuild") or ["typecheck", "build"])
    st.text(f"designPreview (F2): {qg_design}")
    st.text(f"integrationsBuild (F3): {qg_int}")

    deterministic_passes = st.number_input(
        "Normalize-pass före RepairGate",
        value=int(rp.get("deterministicAutofixPasses", 2)),
        min_value=1,
        max_value=10,
        step=1,
        key="repair_deterministic",
    )
    syntax_passes = st.number_input(
        "Syntax-fix-pass efter generering",
        value=int(rp.get("syntaxFixPasses", 3)),
        min_value=1,
        max_value=10,
        step=1,
        key="repair_syntax",
    )
    manual_passes = st.number_input(
        "Manuell repair-route: max LLM-pass",
        value=int(rp.get("manualRepairRouteLlmPasses", 2)),
        min_value=1,
        max_value=10,
        step=1,
        key="repair_manual",
    )
    server_passes = st.number_input(
        "Background server verify: max repair-pass",
        value=int(rp.get("serverRepairPasses", 2)),
        min_value=1,
        max_value=10,
        step=1,
        key="repair_server",
    )
    repair_accept_timeout = st.number_input(
        "Repair available: auto-accept timeout (minuter)",
        value=int(rp.get("repairAcceptTimeoutMinutes", 5)),
        min_value=1,
        max_value=120,
        step=1,
        key="repair_accept_timeout",
        help="Styr hur länge en pending serverrepair får ligga i `repair_available` innan auto-accept.",
    )

    if st.button("Spara repair / budget / timeout", type="primary"):
        tb.setdefault("engineMaxOutputTokens", {})["default"] = int(engine_tokens)
        tb.setdefault("autofixMaxOutputTokens", {})["default"] = int(autofix_tokens)
        tb.setdefault("assistMaxOutputTokens", {})["default"] = int(assist_tokens)
        rt.setdefault("engineRouteMaxDurationSeconds", {})["default"] = int(engine_timeout)
        rt.setdefault("assistRouteMaxDurationSeconds", {})["default"] = int(assist_timeout)
        rt.setdefault("verifyRepairRouteMaxDurationSeconds", {})["default"] = int(
            verify_repair_timeout
        )
        rt.setdefault("streamSafetyTimeoutMs", {})["default"] = int(stream_timeout)
        p_ver_tok["default"] = int(ver_out)
        p_ver_ms["default"] = int(ver_ms)
        p_ver_snip["default"] = int(ver_snip)
        rp["deterministicAutofixPasses"] = int(deterministic_passes)
        rp["syntaxFixPasses"] = int(syntax_passes)
        rp["manualRepairRouteLlmPasses"] = int(manual_passes)
        rp["serverRepairPasses"] = int(server_passes)
        rp["repairAcceptTimeoutMinutes"] = int(repair_accept_timeout)
        _guard_manifest_or_stop(manifest)
        write_json(man_path, manifest)
        _render_route_timeout_save_notice()
        st.rerun()


def _render_per_tier_briefing(manifest: dict[str, Any]) -> None:
    """Surface the runtime-wired perTierBriefing model overrides."""

    briefing = manifest.get("perTierBriefing") or {}

    st.markdown("### Tier-differentierad briefing")
    st.caption(
        "`perTierBriefing` är **wired** och väljer auto-brief-modell efter byggprofil. "
        "Explicit Deep Brief-modell och vald providers auto-brief-env vinner; "
        "global briefing-default används om tier-posten saknas. Read-only-vy; "
        "edit görs via manifest.json-tabben."
    )

    if not briefing:
        st.info(
            "Inget `perTierBriefing`-fält hittades i manifestet. Förväntade en post per "
            f"byggprofil ({len(BUILD_PROFILE_ORDER)} st: "
            + ", ".join(TIER_LABELS_SV.get(tier, tier) for tier in BUILD_PROFILE_ORDER)
            + ")."
        )
        return

    st.markdown("#### perTierBriefing · wired till runtime")
    st.dataframe(
        [
            {
                "tier": tier,
                "etikett": TIER_LABELS_SV.get(tier, tier),
                "briefingModel": human_model_label(
                    str((briefing.get(tier) or {}).get("briefingModel", ""))
                ),
            }
            for tier in BUILD_PROFILE_ORDER
        ],
        hide_index=True,
        width="stretch",
    )


def _render_other_route_models(man_path, manifest: dict[str, Any]) -> None:
    route_specs = [
        ("audit_structured", "Audit (strukturerad webbgranskning)", "Primary model och fallback-kedja."),
        ("project_analyze", "Projektanalys", "Gratis kodöversikt för projekt."),
        ("inspector_ai_match", "Inspector AI match", "Pekar ut vilken fil/koddel som matchar ett visuellt område."),
        ("analyze_presentation", "Presentation analysis", "Separat analysrutt för presentationsmaterial."),
        ("prompt_rewrite", "Prompt-assist (före sändning)", "Rättar utkastet i chattrutan. Inte Deep Brief."),
    ]
    route_values: dict[str, tuple[str, str]] = {}
    for workload_id, title, blurb in route_specs:
        workload = find_workload(manifest, workload_id)
        if not workload:
            st.warning(f"Saknar workload `{workload_id}` i manifestet.")
            continue
        st.markdown(f"#### {title}")
        st.caption(blurb)
        default_value = st.text_input(
            f"{title} · defaultModel",
            value=str(workload.get("defaultModel", "")),
            key=f"route_model_{workload_id}",
        )
        fallback_value = st.text_area(
            f"{title} · fallbackModels (en per rad)",
            value="\n".join(workload.get("fallbackModels") or []),
            height=80,
            key=f"route_fallback_{workload_id}",
        )
        route_values[workload_id] = (default_value, fallback_value)

    if st.button("Spara route-modeller", type="primary"):
        for workload_id, (default_value, fallback_value) in route_values.items():
            workload = find_workload(manifest, workload_id)
            if not workload:
                continue
            workload["defaultModel"] = default_value.strip()
            fallback_models = normalize_nonempty_lines(fallback_value)
            if fallback_models:
                workload["fallbackModels"] = fallback_models
            else:
                workload.pop("fallbackModels", None)
        _guard_manifest_or_stop(manifest)
        write_json(man_path, manifest)
        _flash("success", "Sparat route-modeller.")
        st.rerun()


def _render_workloads(manifest: dict[str, Any]) -> None:
    st.markdown("### Alla katalogiserade LLM-/AI-anrop")
    workloads = manifest.get("workloads") or []
    rows = []
    for workload in workloads:
        if not isinstance(workload, dict):
            continue
        effective_model, model_source, model_note = describe_workload_model_resolution(
            workload,
            manifest,
        )
        explicit_default = str(workload.get("defaultModel", "")).strip()
        fallback_models = [
            human_model_label(str(model).strip())
            for model in (workload.get("fallbackModels") or [])
            if str(model).strip()
        ]
        rows.append(
            {
                "id": workload.get("id", ""),
                "titel": workload.get("title", ""),
                "provider": workload.get("provider", ""),
                "invocation": workload.get("invocation", ""),
                "defaultModel": human_model_label(explicit_default),
                "effectiveModel": effective_model,
                "modelSource": model_source,
                "fallbackModels": ", ".join(fallback_models) or "—",
                "serviceTier": str(workload.get("serviceTier") or DEFAULT_SERVICE_TIER),
                "authEnv": ", ".join(workload.get("authEnv") or []),
                "förklaring": model_note,
            }
        )
    st.dataframe(rows, width="stretch", hide_index=True, height=520)


SERVICE_TIER_LABELS_SV = {
    "default": "default · standard",
    "priority": "priority · Fast (snabbare)",
    "flex": "flex · långsammare och billigare",
    "auto": "auto · OpenAI-projektets inställning",
}


def _price_factor_label(factor: float | None, tier: str) -> str:
    if tier == "auto":
        return "okänt (projektets inställning har gett Fast)"
    if factor is None:
        return "pris saknas i pricing.json"
    return f"{factor:g}×".replace(".", ",")


def _apply_service_tier_choices(manifest: dict[str, Any], choices: dict[str, str]) -> list[str]:
    """Skriv valda nivåer i manifestet. ``default`` tar bort fältet, så en
    post utan val och en post med standardval ser likadana ut. Returnerar de
    poster som ändrades."""
    changed: list[str] = []
    for workload_id, choice in choices.items():
        workload = find_workload(manifest, workload_id)
        tier = parse_service_tier(choice)
        if not workload or not tier:
            continue
        before = workload.get("serviceTier")
        if tier == DEFAULT_SERVICE_TIER:
            workload.pop("serviceTier", None)
        else:
            workload["serviceTier"] = tier
        if workload.get("serviceTier") != before:
            changed.append(workload_id)
    return changed


def _render_service_tiers(ctx: BackofficeContext, man_path, manifest: dict[str, Any]) -> None:
    st.markdown("### OpenAI-nivå per workload (service tier)")
    st.caption(
        "Standard är `default`. `priority` är Fast: snabbare svar till ungefär dubbelt pris. "
        "Ett giltigt `OPENAI_SERVICE_TIER` i miljön överstyr alla poster. Sparat val gäller "
        "efter commit och deploy, som andra manifeständringar."
    )
    env_tier = parse_service_tier(os.environ.get("OPENAI_SERVICE_TIER"))
    if env_tier:
        st.warning(
            f"`OPENAI_SERVICE_TIER={env_tier}` är satt i backofficens miljö och överstyr valen här "
            "för backofficens egna anrop. Appens nivå avgörs av miljön där den körs (Vercel)."
        )
    choices: dict[str, str] = {}
    unwired: list[dict[str, str]] = []
    for workload in manifest.get("workloads") or []:
        if not isinstance(workload, dict) or not str(workload.get("provider", "")).startswith("openai"):
            continue
        workload_id = str(workload.get("id", ""))
        if not service_tier_wired(ctx.repo_root, workload):
            unwired.append({"id": workload_id, "titel": str(workload.get("title", ""))})
            continue
        current = parse_service_tier(workload.get("serviceTier")) or DEFAULT_SERVICE_TIER
        model = str(workload.get("defaultModel") or "").strip()
        col_name, col_tier, col_price = st.columns([3, 2, 2])
        col_name.markdown(f"**{workload.get('title', workload_id)}**  \n`{workload_id}` · {human_model_label(model) if model else '—'}")
        choice = col_tier.selectbox(
            "Nivå",
            OPENAI_SERVICE_TIERS,
            index=OPENAI_SERVICE_TIERS.index(current),
            format_func=lambda tier: SERVICE_TIER_LABELS_SV.get(tier, tier),
            key=f"service_tier_{workload_id}",
            label_visibility="collapsed",
        )
        factor = service_tier_price_factor(ctx.repo_root, model, choice) if model else None
        col_price.markdown(f"Pris mot standard: **{_price_factor_label(factor, choice)}**")
        choices[workload_id] = choice

    if st.button("Spara nivåer", type="primary"):
        changed = _apply_service_tier_choices(manifest, choices)
        if changed:
            _guard_manifest_or_stop(manifest)
            write_json(man_path, manifest)
            _flash("success", "Sparat nivå för: " + ", ".join(changed))
        else:
            _flash("info", "Inga nivåer ändrades.")
        st.rerun()

    if unwired:
        st.markdown("#### Följer den globala nivån")
        st.caption(
            "Koden för de här posterna skickar ingen egen nivå. De får `OPENAI_SERVICE_TIER` "
            "eller `default`, och ett `serviceTier` i manifestet skulle inte märkas."
        )
        st.dataframe(unwired, width="stretch", hide_index=True)


def _render_manifest_json(ctx: BackofficeContext, man_path, manifest: dict[str, Any]) -> None:
    raw = read_text(man_path)
    edited = st.text_area("manifest.json", value=raw, height=520, key="manifest_edit")
    if st.button("Spara manifest.json", type="primary"):
        try:
            parsed = json.loads(edited)
            _guard_manifest_or_stop(parsed)
            write_json(man_path, parsed)
            _render_route_timeout_save_notice()
            st.rerun()
        except json.JSONDecodeError as e:
            st.error(f"Ogiltig JSON: {e}")


def render(ctx: BackofficeContext) -> None:
    st.header("config/ai_models")
    _render_flash()
    man_path = ctx.config_dir / "ai_models" / "manifest.json"
    manifest = read_json(man_path)
    st.info(
        "Här styr du LLM-kedjan för buildern: första prompten, deep brief, planläge, själva byggmodellen, fixer/repair och separata analysrutter."
    )
    models_part = st.radio(
        "Del",
        [
            "Generator-kedja",
            "Briefing (Deep Brief)",
            "Första prompten / orkestrering",
            "Provider / kontrakt",
            "Repair / budget / timeout",
            "Per-tier policy",
            "Övriga route-modeller",
            "Nivå (Fast/standard)",
            "Workloads",
            "Modellatlas",
            "manifest.json",
            "Markdown / .txt",
        ],
        horizontal=True,
        key="ai_models_part",
    )

    if models_part == "Generator-kedja":
        _render_generator_chain(ctx, man_path, manifest)
    elif models_part == "Markdown / .txt":
        _render_markdown_docs(ctx)
    elif models_part == "Briefing (Deep Brief)":
        _render_assist_brief(man_path, manifest)
    elif models_part == "Första prompten / orkestrering":
        _render_prompt_orchestration(man_path, manifest)
    elif models_part == "Provider / kontrakt":
        _render_provider_contracts(man_path, manifest)
    elif models_part == "Repair / budget / timeout":
        _render_repair_budget_timeout(ctx, man_path, manifest)
    elif models_part == "Per-tier policy":
        _render_per_tier_briefing(manifest)
    elif models_part == "Övriga route-modeller":
        _render_other_route_models(man_path, manifest)
    elif models_part == "Nivå (Fast/standard)":
        _render_service_tiers(ctx, man_path, manifest)
    elif models_part == "Workloads":
        _render_workloads(manifest)
    elif models_part == "Modellatlas":
        from backoffice.model_atlas import render_backoffice

        render_backoffice(ctx.repo_root)
    elif models_part == "manifest.json":
        _render_manifest_json(ctx, man_path, manifest)
