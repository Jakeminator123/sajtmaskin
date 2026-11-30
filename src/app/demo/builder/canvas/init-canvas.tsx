"use client";

import {
  ArrowLeft,
  ArrowRight,
  Braces,
  ChevronLeft,
  ChevronRight,
  CirclePause,
  ExternalLink,
  Map as MapIcon,
  Play,
  Workflow,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDemoWorkspace } from "../../_components/demo-session";
import { AlinaChoice } from "./alina-choice";
import { EXAMPLE_PROMPT } from "./example";
import { FlowMap, stageIcons } from "./flow-map";
import type { InitPlan } from "./inspect-init";
import type { CanvasRequest, CanvasResult } from "./session-types";
import { PlanDetail, type PageSketch } from "./plan-detail";
import { choiceStops, stages, tour, type StageId } from "./stages";

type BuildChoice = Pick<
  CanvasRequest,
  "scaffoldId" | "variantId" | "dossierIds" | "paletteModules"
>;

function unpackBrief(text: string): unknown {
  if (!text.trim()) return null;
  const value = JSON.parse(text);
  return value?.meta?.brief ?? value?.metadata?.brief ?? value?.brief ?? value;
}

function retainSketch(previous: CanvasResult | null, plan: InitPlan): PageSketch {
  if (
    !previous ||
    previous.plan.prompt !== plan.prompt ||
    JSON.stringify(previous.plan.brief) !== JSON.stringify(plan.brief)
  ) {
    return {};
  }

  const sectionKeys = new Set(
    plan.routes.routes.flatMap(({ path }) => {
      const sections = plan.brief?.pages?.find((page) => page.path === path)?.sections;
      return Array.from(
        { length: Math.max(1, sections?.length ?? 0) },
        (_, index) => path + "#" + index,
      );
    }),
  );
  return Object.fromEntries(
    Object.entries(previous.sketch).filter(([key]) => sectionKeys.has(key)),
  );
}


export function InitCanvas({
  localAtlas = false,
  liveAlina = false,
  initialStage,
}: {
  localAtlas?: boolean;
  liveAlina?: boolean;
  initialStage?: StageId;
} = {}) {
  const { canvasPrompt, setCanvasPrompt, state, inspection, setInspection, sketchProject } = useDemoWorkspace();
  const pausedBuild = state.pending?.first && state.pending.pausedAt != null ? state.pending : null;
  const [entry] = useState(() =>
    initialStage
      ? {
          stage: initialStage,
          startedAt: pausedBuild?.startedAt,
          saved:
            pausedBuild &&
            inspection?.startedAt === pausedBuild.startedAt &&
            inspection.result.input.prompt === pausedBuild.version.prompt
              ? inspection.result
              : null,
          prompt: pausedBuild?.version.prompt ?? canvasPrompt ?? EXAMPLE_PROMPT,
        }
      : null,
  );
  const prompt = canvasPrompt ?? entry?.prompt ?? EXAMPLE_PROMPT;
  const [briefText, setBriefText] = useState(entry?.saved?.briefText ?? "");
  const [result, setResult] = useState<CanvasResult | null>(entry?.saved ?? null);
  const [active, setActive] = useState<StageId>(initialStage ?? "prompt");
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showJson, setShowJson] = useState(false);
  const request = useRef<AbortController | null>(null);
  const navigation = useRef(0);
  const detail = useRef<HTMLElement>(null);
  const current =
    result?.input.prompt === prompt.trim() && result.briefText === briefText ? result : null;
  const plan = current?.plan ?? null;
  const sketch = current?.sketch ?? {};
  const applied = current?.input;
  const index = tour.indexOf(active);
  const stage = stages[active];
  const Icon = stageIcons[active];

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => {
      const next = tour[index + 1];
      if (!next) {
        setPlaying(false);
        return;
      }
      setActive(next);
      if (choiceStops.includes(next) || next === "preview") setPlaying(false);
    }, 1900);
    return () => window.clearTimeout(timer);
  }, [playing, index]);

  const select = useCallback((id: StageId, fromMap = false) => {
    navigation.current += 1;
    setPlaying(false);
    setShowJson(false);
    setActive(id);
    if (fromMap && window.matchMedia("(max-width: 760px)").matches) {
      detail.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: "start" });
    }
  }, []);

  function editDraft() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setError("");
    setPlaying(false);
  }

  const calculate = useCallback(
    async (input: CanvasRequest, destination: StageId, sourceBriefText: string) => {
      request.current?.abort();
      const controller = new AbortController();
      const navigationAtStart = navigation.current;
      request.current = controller;
      setBusy(true);
      setError("");
      setPlaying(false);
      try {
        const response = await fetch("/demo/builder/canvas/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
          signal: controller.signal,
        });
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(
            body?.error ||
              (response.status === 413
                ? "Briefen är för stor. Klistra in enbart briefobjektet."
                : "Planen kunde inte läsas. Försök igen."),
          );
        }
        const next: InitPlan = await response.json();
        if (controller.signal.aborted) return;
        setResult((previous) => ({
          input,
          briefText: sourceBriefText,
          plan: next,
          sketch: retainSketch(previous, next),
        }));
        if (navigation.current === navigationAtStart) select(destination);
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Planen kunde inte läsas.");
      } finally {
        if (!controller.signal.aborted) {
          request.current = null;
          setBusy(false);
        }
      }
    },
    [select],
  );

  useEffect(() => {
    if (!entry) return;
    setCanvasPrompt(entry.prompt);
    if (entry.saved) return;
    void calculate(
      {
        prompt: entry.prompt,
        brief: null,
        example: entry.prompt === EXAMPLE_PROMPT,
      },
      entry.stage,
      "",
    );
  }, [entry, calculate, setCanvasPrompt]);

  useEffect(() => {
    if (entry?.startedAt === undefined || !result || result.input.prompt !== entry.prompt) return;
    setInspection({ startedAt: entry.startedAt, result });
  }, [entry, result, setInspection]);

  function start(destination: StageId, choice?: BuildChoice) {
    const trimmedPrompt = prompt.trim();
    if (trimmedPrompt.length < 4 || trimmedPrompt.length > 8000) {
      setError("Ange en prompt på 4–8 000 tecken.");
      return;
    }
    let brief;
    try {
      brief = unpackBrief(briefText);
    } catch {
      setError("JSON-texten går inte att läsa. Kontrollera klamrar och citattecken.");
      return;
    }
    const previous = result?.input.prompt === trimmedPrompt ? result.input : undefined;
    const scaffoldId = previous?.scaffoldId;
    const sameBrief = JSON.stringify(previous?.brief) === JSON.stringify(brief);
    const variantId = scaffoldId || sameBrief ? previous?.variantId : undefined;
    void calculate(
      {
        prompt: trimmedPrompt,
        brief,
        example: brief === null && trimmedPrompt === EXAMPLE_PROMPT,
        scaffoldId,
        variantId,
        dossierIds: previous?.dossierIds,
        paletteModules: previous?.paletteModules,
        ...choice,
      },
      destination,
      briefText,
    );
  }

  function move(direction: number) {
    const next = active === "agent" ? (direction < 0 ? "prompt" : "hint") : tour[index + direction];
    if (!next) return;
    if (!plan && direction > 0 && (active === "prompt" || result)) {
      start(next);
    } else {
      select(next);
    }
  }

  function briefImport() {
    return (
      <details className="init-import">
        <summary>Läs in Deep Brief från Network</summary>
        <label>
          JSON från /api/ai/brief eller init-anropet
          <textarea
            value={briefText}
            maxLength={96000}
            rows={4}
            onChange={(e) => {
              editDraft();
              setBriefText(e.target.value);
            }}
            placeholder={'{ "pages": […], "visualDirection": {…} }'}
            spellCheck={false}
          />
        </label>
        {active === "brief" && (
          <button type="button" className="init-btn" disabled={busy} onClick={() => start("brief")}>
            Räkna om med briefen
          </button>
        )}
      </details>
    );
  }

  return (
    <main className="init-shell">
      <header className="init-bar">
        <Link className="init-brand" href="/demo">
          <span className="init-mark">
            <Workflow size={19} />
          </span>
          Sajtmaskin <i>/</i> <span>Byggdemo</span>
        </Link>
        <nav className="init-return-links" aria-label="Demovyer">
          {localAtlas && (
            <a className="init-return" href="/demo/atlas-lokalt.html#init-generering">
              Atlasbladet
            </a>
          )}
          <Link href="/demo/builder?guide=rosa" className="init-return" onNavigate={() => {
            const currentPrompt = state.versions[0]?.prompt ?? state.pending?.version.prompt;
            if (prompt.trim() && prompt.trim() !== currentPrompt) sketchProject(prompt.trim(), state.preferredTheme, state.siteType);
          }}>Rosa guidning</Link>
          <Link href="/demo/builder" className="init-return">
            <ArrowLeft size={15} />{" "}
            <span>{pausedBuild ? "Tillbaka till init-pausen" : "Till byggaren"}</span>
          </Link>
        </nav>
      </header>
      <div className="init-body">
        <div className="init-heading">
          <div>
            <span className="init-eyebrow">
              <i /> Genereringscanvas
            </span>
            <h1>Från prompt till sajt</h1>
          </div>
          <p>
            Följ det första bygget. Stanna vid ett val och se vad som följer med till nästa steg.
          </p>
        </div>
        {pausedBuild && (
          <aside className="init-bridge" aria-label="Pågående kunddemo">
            <strong>{pausedBuild.version.content.brand} · paus i byggdemon</strong>
            <span>
              Här provar du byggmotorns lokala urval för samma beställning. Kundens exempelsajt
              väntar i byggaren, där du väljer tema och spelar vidare.
            </span>
          </aside>
        )}
        <div className="init-workbench">
          <section className="init-graphpane" aria-label="Flödeskarta" id="init-map">
            <div className="init-panehead">
              <h2>
                <Workflow size={16} /> Nodträd
              </h2>
              <span className="init-source">Lokal provkörning</span>
            </div>
            <FlowMap active={active} plan={plan} onSelect={(id) => select(id, true)} />
            <div className="init-legend">
              <span>
                <i /> Byggmotor
              </span>
              <span>
                <i /> Villkorlig väg
              </span>
            </div>
            <div className="init-transport">
              <div>
                <span className="init-stepcount">
                  {index < 0
                    ? "Sidogren"
                    : "Steg " + (index + 1) + " av " + tour.length + " · " + stage.title}
                </span>
                <span className="init-state" role="status">
                  {busy
                    ? "Beräknar provplan…"
                    : playing
                      ? "Spelar genomgång"
                      : plan
                        ? "Provplan beräknad"
                        : "Kartan visas utan provplan"}
                </span>
              </div>
              <div className="init-stepbuttons">
                <button
                  aria-label="Föregående steg"
                  disabled={active === "prompt" || busy}
                  onClick={() => move(-1)}
                >
                  <ChevronLeft size={18} />
                </button>
                <button
                  className="init-play"
                  title="Uppspelningen pausar vid scaffold, sidplan, dossiers och variant"
                  disabled={!plan || busy}
                  onClick={() => {
                    if (!playing && (active === "preview" || active === "agent"))
                      setActive("prompt");
                    setShowJson(false);
                    setPlaying(!playing);
                  }}
                >
                  {playing ? <CirclePause size={15} /> : <Play size={15} />}
                  {playing ? "Pausa" : "Spela"}
                </button>
                <button
                  aria-label="Nästa steg"
                  disabled={active === "preview" || busy}
                  onClick={() => move(1)}
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            </div>
          </section>
          <section ref={detail} tabIndex={-1} className="init-inspector" aria-label="Stegdetaljer">
            <div className="init-panehead">
              <h2>
                <Icon size={16} /> {showJson ? "Provkörningens JSON" : "Stegdetaljer"}
              </h2>
              <button
                className="init-json-toggle"
                disabled={!plan}
                aria-pressed={showJson}
                onClick={() => {
                  setPlaying(false);
                  setShowJson(!showJson);
                }}
              >
                <Braces size={14} /> JSON
              </button>
            </div>
            <div className="init-content">
              {error && (
                <p role="alert" className="init-error">
                  {error}
                </p>
              )}
              {result && !plan && !busy && (
                <p className="init-note" role="status">
                  Beställningen har ändrats. Räkna om för att se den aktuella planen.
                </p>
              )}
              {showJson && plan ? (
                <>
                  <h2>Beräknade val</h2>
                  <p>Provplan, inlästa brieffält och din sidskiss.</p>
                  <pre>
                    {JSON.stringify(
                      {
                        ...plan,
                        canvasChoices: {
                          scaffoldId: applied?.scaffoldId || null,
                          variantId: applied?.variantId || null,
                          dossierIds: applied?.dossierIds ?? [],
                          ...(applied?.paletteModules && {
                            paletteModules: applied.paletteModules,
                          }),
                        },
                        pageSketch: sketch,
                      },
                      null,
                      2,
                    )}
                  </pre>
                </>
              ) : (
                <>
                  <div className="init-eyebrow">
                    {index < 0 ? "Sidogren" : "Steg " + String(index + 1).padStart(2, "0")}
                  </div>
                  <h2>{stage.title}</h2>
                  <p className="init-intro">{stage.detail}</p>
                  {active === "prompt" ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        start("hint");
                      }}
                    >
                      <label>
                        Din prompt
                        <textarea
                          rows={4}
                          value={prompt}
                          minLength={4}
                          maxLength={8000}
                          required
                          onChange={(e) => {
                            editDraft();
                            setCanvasPrompt(e.target.value);
                          }}
                        />
                      </label>
                      {briefImport()}
                      <button
                        type="submit"
                        className="init-primary"
                        disabled={busy || prompt.trim().length < 4}
                      >
                        {busy ? "Beräknar…" : "Starta genomgång"} <ArrowRight size={16} />
                      </button>
                      <p className="init-note">
                        Planen räknas ut lokalt med byggmotorns urvalsregler. Ingen kundsajt genereras här.
                      </p>
                    </form>
                  ) : (
                    <>
                      {liveAlina && !busy && current && (active === "scaffold" || active === "dossiers" || active === "variant") && (
                        <AlinaChoice key={JSON.stringify([active, current.input])} stage={active} input={current.input}
                          onApply={(id) => {
                            if (active === "dossiers") start(active, { dossierIds: [...new Set([...(applied?.dossierIds ?? []), id])] });
                            else if (active === "variant") start(active, { scaffoldId: applied?.scaffoldId, variantId: id });
                            else start(active, { scaffoldId: id, variantId: "" });
                          }} />
                      )}
                      <PlanDetail
                        id={active}
                        plan={plan}
                        busy={busy}
                        scaffoldId={applied?.scaffoldId ?? ""}
                        variantId={applied?.variantId ?? ""}
                        onChoice={(scaffoldId, variantId) => {
                          const destination =
                            variantId ||
                            (active === "variant" && scaffoldId === (applied?.scaffoldId ?? ""))
                              ? "variant"
                              : "scaffold";
                          start(destination, { scaffoldId, variantId });
                        }}
                        onDossiers={(dossierIds) => start("dossiers", { dossierIds })}
                        onPalette={(paletteModules) => start("package", { paletteModules })}
                        onNavigate={select}
                        sketch={sketch}
                        onSketch={(key, change) =>
                          setResult(
                            (previous) =>
                              previous && {
                                ...previous,
                                sketch: {
                                  ...previous.sketch,
                                  [key]: { ...previous.sketch[key], ...change },
                                },
                              },
                          )
                        }
                      />
                      {active === "brief" && (
                        <>
                          {plan?.brief && (
                            <details>
                              <summary>Visa briefens JSON</summary>
                              <pre>{JSON.stringify(plan.brief, null, 2)}</pre>
                            </details>
                          )}
                          {briefImport()}
                        </>
                      )}
                    </>
                  )}
                  <div className="init-owner">
                    <span>Kodkälla</span>
                    <a
                      href={
                        "https://github.com/Jakeminator123/sajtmaskin/blob/preview/" + stage.owner
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      {stage.owner} <ExternalLink size={12} />
                    </a>
                  </div>
                </>
              )}
              <a className="init-back-map" href="#init-map">
                <MapIcon size={14} /> Till nodträdet
              </a>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
