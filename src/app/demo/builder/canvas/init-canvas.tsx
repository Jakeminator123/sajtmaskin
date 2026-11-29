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
import { useEffect, useRef, useState } from "react";
import { useDemoWorkspace } from "../../_components/demo-session";
import { EXAMPLE_PROMPT } from "./example";
import { FlowMap, stageIcons } from "./flow-map";
import type { InitPlan } from "./inspect-init";
import { PlanDetail, type PageSketch } from "./plan-detail";
import { choiceStops, stages, tour, type StageId } from "./stages";

type RequestInput = {
  prompt: string;
  brief?: unknown;
  example?: boolean;
  scaffoldId?: string;
  variantId?: string;
};

function unpackBrief(text: string): unknown {
  if (!text.trim()) return null;
  const value = JSON.parse(text);
  return value?.meta?.brief ?? value?.metadata?.brief ?? value?.brief ?? value;
}

export function InitCanvas() {
  const { canvasPrompt, setCanvasPrompt } = useDemoWorkspace();
  const prompt = canvasPrompt ?? EXAMPLE_PROMPT;
  const [briefText, setBriefText] = useState("");
  const [plan, setPlan] = useState<InitPlan | null>(null);
  const [active, setActive] = useState<StageId>("prompt");
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showJson, setShowJson] = useState(false);
  const [sketch, setSketch] = useState<PageSketch>({});
  const [applied, setApplied] = useState<RequestInput | null>(null);
  const request = useRef<AbortController | null>(null);
  const detail = useRef<HTMLElement>(null);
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

  function select(id: StageId, fromMap = false) {
    setPlaying(false);
    setShowJson(false);
    setActive(id);
    if (fromMap && window.matchMedia("(max-width: 760px)").matches) {
      detail.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: "start" });
    }
  }

  async function calculate(input: RequestInput, destination?: StageId) {
    request.current?.abort();
    const controller = new AbortController();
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
      if (destination) {
        setSketch({});
      } else if (input.scaffoldId !== applied?.scaffoldId) {
        const keys = new Set(
          next.routes.routes.flatMap((route) => {
            const sections = next.brief?.pages?.find((page) => page.path === route.path)?.sections;
            return Array.from(
              { length: Math.max(1, sections?.length ?? 0) },
              (_, i) => route.path + "#" + i,
            );
          }),
        );
        setSketch((previous) =>
          Object.fromEntries(Object.entries(previous).filter(([key]) => keys.has(key))),
        );
      }
      setApplied(input);
      setPlan(next);
      if (destination) select(destination);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Planen kunde inte läsas.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function start(destination: StageId) {
    let brief;
    try {
      brief = unpackBrief(briefText);
    } catch {
      setError("JSON-texten går inte att läsa. Kontrollera klamrar och citattecken.");
      return;
    }
    const retainScaffold =
      destination === "brief" && prompt.trim() === applied?.prompt
        ? applied?.scaffoldId
        : undefined;
    void calculate(
      {
        prompt: prompt.trim(),
        brief,
        example: !brief && prompt.trim() === EXAMPLE_PROMPT,
        scaffoldId: retainScaffold,
        variantId: retainScaffold ? applied?.variantId : undefined,
      },
      destination,
    );
  }

  function move(direction: number) {
    if (active === "agent") {
      select(direction < 0 ? "prompt" : "hint");
      return;
    }
    if (!plan && active === "prompt" && direction > 0) {
      start("hint");
      return;
    }
    const next = tour[index + direction];
    if (next) select(next);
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
            onChange={(e) => setBriefText(e.target.value)}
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
        <Link href="/demo/builder" className="init-return">
          <ArrowLeft size={15} /> <span>Till byggaren</span>
        </Link>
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
                    : String(index + 1).padStart(2, "0") + " / " + tour.length}
                </span>
                <span className="init-state" role="status">
                  {busy ? "Beräknar…" : playing ? "Spelar upp" : plan ? "Pausad" : "Redo"}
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
                  title="Uppspelningen pausar vid scaffold, sidplan och variant"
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
                          onChange={(e) => setCanvasPrompt(e.target.value)}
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
                        Lokala urvalsregler och register. Modeller, embeddings och kodgenerering är
                        avstängda i provet.
                      </p>
                    </form>
                  ) : (
                    <>
                      <PlanDetail
                        id={active}
                        plan={plan}
                        busy={busy}
                        scaffoldId={applied?.scaffoldId ?? ""}
                        variantId={applied?.variantId ?? ""}
                        onChoice={(scaffoldId, variantId) => {
                          if (applied) void calculate({ ...applied, scaffoldId, variantId });
                        }}
                        sketch={sketch}
                        onSketch={(key, change) =>
                          setSketch((current) => ({
                            ...current,
                            [key]: { ...current[key], ...change },
                          }))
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
