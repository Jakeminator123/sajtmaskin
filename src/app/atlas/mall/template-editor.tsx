"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Download, Plus, Trash2 } from "lucide-react";
import dynamic from "next/dynamic";
import { GuidedBuildLoginRequired, startGuidedBuild } from "@/lib/builder/guided-build-handoff";
import { readSavedGuide, guideOrder, saveGuideForLogin } from "@/app/demo/_lib/rosa-guide";
import {
  emptyTemplate,
  mediaUrl,
  readTemplate,
  templateHtml,
  templateKey,
  type SiteTemplate,
  type TemplateSection,
} from "./site-template";

type EditorProps = { draftId: string; resume?: string };
const RequireAuthModal = dynamic(() =>
  import("@/components/auth/require-auth-modal").then((module) => module.RequireAuthModal),
);
const subscribe = () => () => {};
const inBrowser = () => true;
const onServer = () => false;

export function TemplateEditor(props: EditorProps) {
  const hydrated = useSyncExternalStore(subscribe, inBrowser, onServer);
  return hydrated ? (
    <TemplateForm {...props} />
  ) : (
    <main className="mall-shell">Öppnar mallen…</main>
  );
}

function TemplateForm({ draftId, resume }: EditorProps) {
  const router = useRouter();
  const key = templateKey(draftId);
  const [savedOrder] = useState(() => {
    const token = resume ?? window.history.state?.rosaGuideId;
    return typeof token === "string" ? readSavedGuide(token, window.location.origin) : null;
  });
  const [draft, updateDraft] = useState(
    () => readTemplate(key) ?? { ...emptyTemplate(), intro: savedOrder?.prompt ?? "" },
  );
  const [login, setLogin] = useState("");
  const [message, setMessage] = useState(
    resume && !savedOrder
      ? "Den tidigare beställningen har löpt ut. Du kan skriva en egen mall här."
      : "",
  );
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const html = useMemo(() => templateHtml(draft), [draft]);

  function setDraft(next: SiteTemplate) {
    updateDraft(next);
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      setMessage(
        "Webbläsaren kunde inte spara utkastet. Ladda ner HTML-filen för att behålla mallen.",
      );
    }
  }
  function changeSection(id: string, fields: Partial<TemplateSection>) {
    setDraft({
      ...draft,
      sections: draft.sections.map((s) => (s.id === id ? { ...s, ...fields } : s)),
    });
  }
  function move(index: number, offset: number) {
    const sections = draft.sections.slice();
    [sections[index], sections[index + offset]] = [sections[index + offset], sections[index]];
    setDraft({ ...draft, sections });
  }
  function download() {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download =
      (draft.title
        .trim()
        .replace(/[^\p{L}\p{N}-]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 72) || "min-mall") + ".html";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function buildSaved() {
    if (!savedOrder || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setMessage("");
    try {
      router.push(await startGuidedBuild(guideOrder(savedOrder.prompt, savedOrder.draft)));
    } catch (error) {
      if (error instanceof GuidedBuildLoginRequired)
        setLogin(saveGuideForLogin(savedOrder.prompt, savedOrder.draft, resume));
      else setMessage(error instanceof Error ? error.message : "Beställningen kunde inte öppnas.");
      submitting.current = false;
      setBusy(false);
    }
  }
  const hasContent = Boolean(draft.title.trim() || draft.intro.trim() || draft.sections.length);
  return (
    <main className="mall-shell">
      <header className="mall-bar">
        <Link href="/atlas">
          <ArrowLeft size={16} /> Atlasen
        </Link>
        <a className="mall-mobile-link" href="#mall-preview">
          Visa startsidan
        </a>
        <button
          type="button"
          className="mall-download"
          disabled={!draft.title.trim()}
          onClick={download}
        >
          <Download size={16} /> Ladda ner HTML
        </button>
      </header>
      <div className="mall-layout">
        <section id="mall-edit" className="mall-controls" aria-label="Redigera mall">
          <h1>Skapa egen mall</h1>
          <p>Skriv innehållet och se din startsida växa fram. Utkastet sparas i den här fliken.</p>
          {draft.source && (
            <details>
              <summary>Underlag från atlasen</summary>
              <p>{draft.source}</p>
            </details>
          )}
          <label>
            Sajtens namn
            <input
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </label>
          <label>
            Inledning
            <textarea
              rows={3}
              value={draft.intro}
              onChange={(e) => setDraft({ ...draft, intro: e.target.value })}
            />
          </label>
          {draft.sections.map((s, i) => (
            <fieldset key={s.id}>
              <legend>{s.heading || "Avsnitt " + (i + 1)}</legend>
              <div className="mall-actions">
                <button
                  aria-label={"Flytta avsnitt " + (i + 1) + " upp"}
                  disabled={!i}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp size={16} />
                </button>
                <button
                  aria-label={"Flytta avsnitt " + (i + 1) + " ner"}
                  disabled={i === draft.sections.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown size={16} />
                </button>
                <button
                  aria-label={"Ta bort avsnitt " + (i + 1)}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      sections: draft.sections.filter((entry) => entry.id !== s.id),
                    })
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <label>
                Rubrik
                <input
                  value={s.heading}
                  onChange={(e) => changeSection(s.id, { heading: e.target.value })}
                />
              </label>
              <label>
                Text
                <textarea
                  rows={3}
                  value={s.text}
                  onChange={(e) => changeSection(s.id, { text: e.target.value })}
                />
              </label>
              <details open={s.media ? true : undefined}>
                <summary>Bild eller video</summary>
                <label>
                  Medium
                  <select
                    value={s.media?.kind ?? ""}
                    onChange={(e) =>
                      changeSection(s.id, {
                        media: e.target.value
                          ? {
                              kind: e.target.value === "image" ? "image" : "video",
                              placement: s.media?.placement ?? "after",
                              url: s.media?.url ?? "",
                            }
                          : undefined,
                      })
                    }
                  >
                    <option value="">Enbart text</option>
                    <option value="image">Bild</option>
                    <option value="video">Video</option>
                  </select>
                </label>
                {s.media && (
                  <>
                    <label>
                      Mediets webbadress
                      <input
                        type="url"
                        value={s.media.url}
                        placeholder="https://"
                        onChange={(e) =>
                          changeSection(s.id, { media: { ...s.media!, url: e.target.value } })
                        }
                      />
                    </label>
                    {s.media.url && !mediaUrl(s.media.url) && (
                      <p role="status">Ange hela adressen med https:// eller http://.</p>
                    )}
                    <label>
                      Placering
                      <select
                        value={s.media.placement}
                        onChange={(e) =>
                          changeSection(s.id, {
                            media: {
                              ...s.media!,
                              placement: e.target.value === "before" ? "before" : "after",
                            },
                          })
                        }
                      >
                        <option value="before">Före rubriken</option>
                        <option value="after">Efter rubriken</option>
                      </select>
                    </label>
                  </>
                )}
              </details>
            </fieldset>
          ))}
          <button
            type="button"
            onClick={() =>
              setDraft({
                ...draft,
                sections: [...draft.sections, { id: crypto.randomUUID(), heading: "", text: "" }],
              })
            }
          >
            <Plus size={16} /> Lägg till avsnitt
          </button>
          {savedOrder && (
            <details>
              <summary>Tidigare byggbeställning</summary>
              <p>{savedOrder.prompt}</p>
              <p>
                Den sparade beställningen och dess bekräftade val öppnas i den ordinarie byggaren.
              </p>
              <button type="button" disabled={busy} onClick={buildSaved}>
                {busy ? "Öppnar byggaren…" : "Bygg sparad beställning"}
              </button>
            </details>
          )}
          {message && <p role="status">{message}</p>}
        </section>
        <section id="mall-preview" className="mall-preview" aria-label="Din startsida">
          {hasContent ? (
            <iframe
              title="Förhandsvisning av mallen"
              sandbox=""
              srcDoc={html.replace("<head>", '<head><base href="about:srcdoc">')}
            />
          ) : (
            <p>Din startsida visas här när du börjar skriva.</p>
          )}
        </section>
        <a className="mall-mobile-link mall-edit-link" href="#mall-edit">
          Till redigeringen
        </a>
      </div>
      {login && (
        <RequireAuthModal
          isOpen
          reason="generation"
          returnTo={login}
          onClose={() => setLogin("")}
        />
      )}
    </main>
  );
}
