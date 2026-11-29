"""Build the same read-only model atlas for Streamlit and a portable HTML file."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

_TEMPLATE = Path("backoffice/pages/model_atlas.html")
_PROJECTOR = Path("scripts/canvas/model-atlas.ts")


def read_atlas(repo_root: Path) -> dict[str, Any]:
    node = shutil.which("node")
    if not node:
        raise RuntimeError(
            "Node.js saknas. Atlasen använder projektets egna modellregler."
        )
    if not (repo_root / "node_modules/tsx/package.json").is_file():
        raise RuntimeError(
            "Projektets Node-paket saknas. Kör npm ci i projektmappen för att använda atlasen."
        )
    # Show repository defaults. Provider credentials, local model overrides and
    # arbitrary Node preloads must not enter the offline projection.
    os_keys = (
        "PATH",
        "PATHEXT",
        "SystemRoot",
        "WINDIR",
        "COMSPEC",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LOCALAPPDATA",
        "USERPROFILE",
        "LANG",
        "LC_ALL",
    )
    env = {key: os.environ[key] for key in os_keys if key in os.environ}
    try:
        result = subprocess.run(
            [node, "--import", "tsx", str(_PROJECTOR)],
            cwd=repo_root,
            env=env,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=45,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(
            "Atlasen kunde inte slutföra den lokala läsningen av modellreglerna."
        ) from exc
    if result.returncode:
        # Avoid displaying a dependency's process output in the admin iframe.
        raise RuntimeError(
            "Modellreglerna kunde inte läsas i den här arbetskopian. Kontrollera Node-paketen och modellkonfigurationen."
        )
    try:
        payload = json.loads(result.stdout)
    except ValueError as exc:
        raise RuntimeError("Modelluppslaget gav inget läsbart resultat.") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("tasks"), list):
        raise RuntimeError("Modelluppslaget saknar uppgifter.")
    return payload


def atlas_html(
    repo_root: Path, payload: dict[str, Any], *, fragment: bool = False
) -> str:
    template = (repo_root / _TEMPLATE).read_text(encoding="utf-8")
    marker = "__ATLAS_DATA__"
    if template.count(marker) != 1:
        raise ValueError("Atlasmallen saknar en entydig plats för modellunderlaget.")
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    for character in "<>&\u2028\u2029":
        encoded = encoded.replace(character, f"\\u{ord(character):04x}")
    content = template.replace(marker, encoded)
    if fragment:
        return content
    return (
        '<!doctype html><html lang="sv"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta name="color-scheme" content="light dark"><title>Sajtmaskins modellatlas</title>'
        "<style>html,body{margin:0;background:light-dark(#f9f6ee,#182921)}</style>"
        "</head><body>" + content + "</body></html>"
    )


def render_backoffice(repo_root: Path) -> None:
    import streamlit as st
    import streamlit.components.v1 as components

    st.button("Läs om modellreglerna", key="refresh_model_atlas")
    try:
        with st.spinner("Läser modellval, byggprofiler och gatewayregler …"):
            html = atlas_html(repo_root, read_atlas(repo_root))
    except (OSError, ValueError, RuntimeError) as exc:
        st.warning(str(exc))
        return
    frame = getattr(st, "iframe", None)
    if callable(frame):
        frame(html, height="content")
    else:
        components.html(html, height=850, scrolling=True)
    st.download_button(
        "Ladda ned atlasen som HTML",
        html,
        "sajtmaskin-modellatlas.html",
        "text/html",
        on_click="ignore",
    )
    st.markdown(
        "För en verklig körning kan du öppna [Logg-export](?nav=logs) eller [Generation Cost](?nav=cost)."
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Skapa en fristående atlas från repots modellregler."
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--fragment", action="store_true", help="Skriv en inbäddningsbar karta."
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    html = atlas_html(root, read_atlas(root), fragment=args.fragment)
    args.output.write_text(html, encoding="utf-8")
    print(args.output)


if __name__ == "__main__":
    main()
