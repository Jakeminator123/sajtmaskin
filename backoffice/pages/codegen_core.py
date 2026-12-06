from __future__ import annotations

from pathlib import Path

import streamlit as st

from backoffice.shared import (
    BackofficeContext,
    read_env_flag,
    read_json,
    validate_json_against_schema,
    write_env_flag,
    write_json,
)


def fragment_path_errors(config_dir: Path, fragments: list[str]) -> list[str]:
    """Samma krav som ``src/lib/gen/static-core-loader.ts`` ställer vid körning.

    Loadern kastar på en tom lista, ett ``..``-segment, en absolut sökväg eller
    en fil som saknas — och då stannar varje generering. Kontrollera därför före
    sparning: minst ett fragment, varje fil finns och ligger under ``config/``.
    """
    if not fragments:
        return ["Minst ett fragment krävs (en tom lista ger ingen systemprompt)."]
    root = config_dir.resolve()
    errors: list[str] = []
    for rel in fragments:
        normalized = rel.replace("\\", "/").strip()
        segments = normalized.split("/")
        if normalized.startswith("/") or ".." in segments or ":" in segments[0]:
            errors.append(f"`{rel}`: måste vara en relativ sökväg under config/.")
            continue
        candidate = (config_dir / normalized).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            errors.append(f"`{rel}`: ligger utanför config/.")
            continue
        if not candidate.is_file():
            errors.append(f"`{rel}`: filen finns inte under config/.")
    return errors


_SHARED_DOMAIN_KEYWORD_COLUMNS = {
    "hospitality": "Spärrar svaga butikssignaler i capability- och scaffoldmatchningen.",
    "scaffoldHospitality": "Spärrar svaga butikssignaler i scaffoldmatchningen.",
    "ecommerceIntent": "Stark butikssignal som kan häva båda spärrarna.",
    "scaffoldEcommerce": "Ger poäng till butiksscaffold utan att häva spärren.",
}


def _domain_rule_rows(rules: list[dict]) -> list[dict]:
    return [
        {
            "domain": rule.get("domain", ""),
            "briefHint": rule.get("briefHint", ""),
            "keywords_sv": ", ".join(rule.get("keywords_sv", [])),
            "keywords_en": ", ".join(rule.get("keywords_en", [])),
            **{
                group: ", ".join(rule.get("keywords_shared", {}).get(group, []))
                for group in _SHARED_DOMAIN_KEYWORD_COLUMNS
            },
        }
        for rule in rules
    ]


def _domain_rules_from_rows(rows: list[dict]) -> list[dict]:
    def words(value: str | None) -> list[str]:
        return [word.strip() for word in (value or "").split(",") if word.strip()]

    rules = []
    for row in rows:
        domain = (row.get("domain") or "").strip()
        if not domain:
            continue
        rule = {
            "domain": domain,
            "briefHint": (row.get("briefHint") or "").strip(),
            "keywords_sv": words(row.get("keywords_sv")),
            "keywords_en": words(row.get("keywords_en")),
        }
        shared = {
            group: keywords
            for group in _SHARED_DOMAIN_KEYWORD_COLUMNS
            if (keywords := words(row.get(group)))
        }
        if shared:
            rule["keywords_shared"] = shared
        rules.append(rule)
    return rules


def _section_domain_rules(ctx: BackofficeContext) -> None:
    st.subheader("Domain rules (`config/domain-rules.json`)")
    st.caption(
        "Alla ord i raden matchar domänen. Delade kolumner styr även butiksmatchning. "
        "Dev-servern behöver startas om efter en ändring."
    )
    path = ctx.repo_root / "config" / "domain-rules.json"
    rules = read_json(path)
    if not (rules and isinstance(rules, list)):
        st.warning(f"Kunde inte läsa `{path.relative_to(ctx.repo_root)}`.")
        return
    edited = st.data_editor(
        _domain_rule_rows(rules),
        width="stretch",
        num_rows="dynamic",
        key="codegen_core_domain_rules_editor",
        column_config={
            group: st.column_config.TextColumn(help=description)
            for group, description in _SHARED_DOMAIN_KEYWORD_COLUMNS.items()
        },
    )
    if st.button("Spara domain rules", key="codegen_core_save_domain_rules"):
        out = _domain_rules_from_rows(edited)
        schema_path = ctx.repo_root / "docs" / "schemas" / "strict" / "domain-rules.schema.json"
        errors = validate_json_against_schema(out, schema_path)
        if errors:
            st.error(
                "Domain rules sparades inte – schemavalideringen misslyckades:\n\n"
                + "\n".join(f"- {message}" for message in errors)
            )
            st.stop()
        write_json(path, out)
        st.success(f"Sparade {len(out)} domain rules.")


def _section_heuristic_tokens(ctx: BackofficeContext) -> None:
    st.subheader("Prompt heuristic tokens (`config/prompt-heuristic-tokens.json`)")
    st.caption(
        "Driver `prompt-heuristics.ts`. Styr vilka nyckelord som matchar i promptanalys. "
        "Dev-server behöver startas om efter ändring."
    )
    path = ctx.repo_root / "config" / "prompt-heuristic-tokens.json"
    data = read_json(path)
    if not (data and isinstance(data, dict)):
        st.warning(f"Kunde inte läsa `{path.relative_to(ctx.repo_root)}`.")
        return
    for cat_key, cat_val in data.items():
        desc = cat_val.get("description", "")
        tokens = cat_val.get("tokens", [])
        with st.expander(f"**{cat_key}** ({len(tokens)} tokens) — {desc}"):
            new_tokens = st.text_area(
                f"Tokens ({cat_key})",
                value=", ".join(tokens),
                key=f"codegen_core_heuristic_{cat_key}",
                height=80,
            )
            if st.button(f"Spara {cat_key}", key=f"codegen_core_save_heuristic_{cat_key}"):
                parsed = [t.strip() for t in new_tokens.split(",") if t.strip()]
                data[cat_key]["tokens"] = parsed
                schema_path = (
                    ctx.repo_root / "docs" / "schemas" / "strict" / "prompt-heuristic-tokens.schema.json"
                )
                errors = validate_json_against_schema(data, schema_path)
                if errors:
                    st.error(
                        f"Tokens för `{cat_key}` sparades inte – schemavalideringen misslyckades:\n\n"
                        + "\n".join(f"- {message}" for message in errors)
                    )
                    st.stop()
                write_json(path, data)
                st.success(f"Sparade {len(parsed)} tokens för `{cat_key}`.")


def _section_defer_init_routes(ctx: BackofficeContext) -> None:
    st.subheader("Deferred extra init routes")
    key = "SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT"
    current = read_env_flag(ctx, key)
    new = st.toggle(
        "Plan-many / build-one för init-generering",
        value=current,
        key="codegen_core_defer_routes_toggle",
        help=(
            f"Styr `{key}` i `.env.local`. När på får init-genereringar planera flera routes men "
            "bara fullt realisera primärrouten direkt; extrasidor blir shells med 'Skapa sida'-CTA."
        ),
    )
    if new != current:
        if write_env_flag(ctx, key, new):
            st.success(f"`{key}` satt till `{'true' if new else 'false'}` i `.env.local`.")
            st.caption("Dev-servern kan behöva startas om för att ändringen ska gälla i runtime.")
        else:
            st.error("Kunde inte skriva till `.env.local`. Kontrollera filrättigheter.")
    else:
        st.caption(f"Nuvarande: `{key}={'true' if current else 'false'}`")


def render(ctx: BackofficeContext) -> None:
    st.header("Core Manifest (codegen-core-manifest.json)")

    st.info(
        "Styr ordningen och urvalet av **Core Rules**-fragment som konkateneras "
        "till den statiska delen av systemprompten. Se `config/prompt-core/_READ_ME_FIRST.md`."
    )

    path = ctx.config_dir / "codegen-core-manifest.json"
    if not path.is_file():
        st.error("`config/codegen-core-manifest.json` saknas.")
        return

    data = read_json(path)

    sep = st.text_input("fragmentSeparator", value=data.get("fragmentSeparator", "\n\n"))
    notes = data.get("editorNotes")
    if isinstance(notes, dict):
        with st.expander("editorNotes (read-only i UI — redigera i JSON om du vill)"):
            st.json(notes)

    frags = list(data.get("fragments") or [])
    st.subheader("Fragment (ordning = concat-ordning)")
    rows = [{"ordning": i + 1, "sökväg": f} for i, f in enumerate(frags)]
    edited = st.data_editor(
        rows,
        num_rows="dynamic",
        column_config={
            "ordning": st.column_config.NumberColumn("Ordning", min_value=1, step=1),
            "sökväg": st.column_config.TextColumn("Sökväg (relativt config/)", width="large"),
        },
        hide_index=True,
        width="stretch",
        key="codegen_core_frag_editor",
    )

    if st.button("Spara manifest", type="primary"):
        cleaned = []
        for r in edited:
            if not isinstance(r, dict):
                continue
            pth = (r.get("sökväg") or "").strip()
            if not pth:
                continue
            ordning = r.get("ordning")
            try:
                o = int(ordning)
            except (TypeError, ValueError):
                o = 10**6
            cleaned.append({"_o": o, "sökväg": pth})
        cleaned.sort(key=lambda x: x["_o"])
        new_frags = [x["sökväg"] for x in cleaned]
        errors = fragment_path_errors(ctx.config_dir, new_frags)
        if errors:
            st.error(
                "Sparar inte — fragmentlistan skulle stoppa systemprompten:\n"
                + "\n".join(f"- {message}" for message in errors)
            )
            st.stop()
        out = {**data, "fragmentSeparator": sep, "fragments": new_frags}
        write_json(path, out)
        st.success("Sparat.")
        st.rerun()

    st.caption("Tips: nya rader läggs till i tabellen; tom `sökväg` ignoreras vid spar.")

    st.divider()
    _section_domain_rules(ctx)
    st.divider()
    _section_heuristic_tokens(ctx)
    st.divider()
    _section_defer_init_routes(ctx)
