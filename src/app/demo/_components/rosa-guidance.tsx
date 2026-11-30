"use client";

import { motion } from "framer-motion";
import Image from "next/image";
import { ArrowLeft, ArrowRight, Check, Image as ImageIcon, Type, Video } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { GuideVideo } from "./use-guide-video";
import { ROSA_ADVICE_OPTIONS, ROSA_ADVICE_QUESTION_MAX } from "@/lib/openclaw/alina-rosa-options";
import type { AdviceCard } from "@/lib/openclaw/alina-advice";
import { requestDemoAlina } from "../_lib/alina-request";
import {
  DEMO_FILM,
  FEATURES,
  LOOKS,
  STAGE_LABELS,
  STRUCTURES,
  guideFeatures,
  hasGuideHeroChoice,
  guideHeroMediaForAdvice,
  selectedVariant,
  visualVariants,
  type Feature,
  type GuideDraft,
  type GuideStage,
} from "../_lib/rosa-guide";
import type { AlinaHeroSuggestion as HeroSuggestion } from "@/lib/openclaw/alina-advice";
import { applyHeroSuggestion } from "../_lib/rosa-guide";
import { useDemoWorkspace } from "./demo-session";

const stages: GuideStage[] = ["scaffold", "dossiers", "variant"];
const questions = {
  scaffold: "Hur ska besökaren hitta runt?",
  dossiers: "Vad ska besökaren kunna göra?",
  variant: "Hur ska första intrycket kännas?",
};
const exampleQuestions: Record<GuideStage, string> = {
  scaffold: "Behöver mina kurser var sin sida?",
  dossiers: "Hur kan en besökare boka en visning?",
  variant: "Passar en kort film bättre efter rubriken?",
};
const connectionNeeded: Partial<Record<Feature, string>> = {
  "resend-contact-form": "För att ta emot förfrågningar behöver du ansluta Resend och ange en mottagaradress.",
  "calcom-booking": "För att ta emot bokningar behöver du ansluta din Cal.com-kalender.",
};
const effects: Record<string, string> = {
  auto: "Skissens utseende är ett exempel. Byggaren väljer stil och ton.",
  "app-shell": "En sammanhängande arbetsyta för den valda uppgiften.",
  none: "Skissen får ingen huvudknapp för galleri, kontakt eller bokning.",
  "landing-page": "Menyn rullar till rätt avsnitt på startsidan.",
  "base-nextjs": "Startsida, erbjudande och Om oss får egna vyer.",
  "gallery-lightbox": "Bilder öppnas i stort format och går att bläddra mellan.",
  "resend-contact-form": "Besökaren fyller i ett kontaktformulär.",
  "calcom-booking": "Besökaren väljer en ledig tid.",
  warm: "Mjuk färg och en rubrik med seriffer.",
  minimal: "Ljusgrå ytor och ren, rak rubrikstil.",
};
const smallButton =
  "rounded-full border border-white/20 px-3 py-2 text-xs text-white hover:border-pink-300/70 focus-visible:outline-pink-300";

export function RosaGuidance({
  draft,
  prompt,
  brand,
  onChange,
  adviceAccess,
  onBuild,
  building,
  buildError,
  video,
}: {
  draft: GuideDraft;
  prompt: string;
  brand: string;
  onChange: (patch: Partial<GuideDraft>) => void;
  adviceAccess: import("../_lib/rosa-guide").RosaAdviceAccess;
  onBuild: () => void;
  building: boolean;
  buildError: string;
  video: GuideVideo;
}) {
  const [feedback, setFeedback] = useState("");
  const stage = draft.stage;
  const options =
    stage === "scaffold"
      ? (draft.target === "app" ? ["app-shell"] : draft.target === "auto" ? ["auto", ...ROSA_ADVICE_OPTIONS.scaffold] : ROSA_ADVICE_OPTIONS.scaffold)
      : stage === "dossiers"
        ? [...ROSA_ADVICE_OPTIONS.dossiers, "none"]
        : ["auto", ...visualVariants(draft)];
  const selected =
    stage === "scaffold"
      ? draft.structure
      : stage === "dossiers"
        ? draft.feature
        : selectedVariant(draft) ?? "auto";
  function option(id: string) {
    if (stage === "scaffold")
      return { label: STRUCTURES[id as keyof typeof STRUCTURES], effect: id === "auto" ? "Strukturen avgörs när din beställning byggs." : effects[id] };
    if (stage === "dossiers")
      return { label: FEATURES[id as keyof typeof FEATURES], effect: effects[id] };
    const look = id === "auto" ? "auto" : id === visualVariants(draft)[0] ? "warm" : "minimal";
    return { label: LOOKS[look], effect: effects[look] };
  }
  function choose(id: string) {
    if (!options.some((item) => item === id)) return;
    if (stage === "scaffold") onChange({ structure: id as GuideDraft["structure"] });
    if (stage === "dossiers") {
      const feature = id as GuideDraft["feature"];
      const previous = draft.feature;
      const swap = feature !== "none" && draft.extraFeatures.includes(feature);
      onChange({
        feature,
        extraFeatures: feature === "none" ? [] : draft.extraFeatures.flatMap((extra) =>
          extra !== feature ? [extra] : previous !== "none" ? [previous] : []),
        excludedFeatures: feature === "none" ? [...ROSA_ADVICE_OPTIONS.dossiers]
          : [...new Set([...draft.excludedFeatures, ...(previous !== "none" && !swap ? [previous] : [])])].filter((extra) => extra !== feature),
      });
    }
    if (stage === "variant")
      onChange({
        look: id === "auto" ? "auto" : id === visualVariants(draft)[0] ? "warm" : "minimal",
      });
    setFeedback(option(id).label + " visas i skissen.");
  }
  function go(next: GuideStage) {
    setFeedback("");
    onChange({ stage: next });
  }
  const index = stages.indexOf(stage);
  const why =
    stage === "scaffold"
      ? "Prova hur menyn leder genom innehållet i din beställning."
      : stage === "dossiers"
        ? "Välj vad startknappen hos " + brand + " ska leda till."
        : "Välj typografi och vad som ska visas vid rubriken.";
  const selectedLabel = option(selected).label;
  const connections = guideFeatures(draft).filter((id) => connectionNeeded[id]).map((id) => (
    <p key={id} className="mt-2 text-xs leading-relaxed text-pink-100">{connectionNeeded[id]}</p>
  ));
  return (
    <section
      aria-label="Rosa guidning"
      className="rounded-2xl rounded-tl-sm border border-pink-300/30 bg-gradient-to-br from-[#382030] via-[#271d2a] to-[#1c1926] p-4 text-white"
    >
      <div className="flex items-center gap-2.5">
        <span className="block size-10 shrink-0 overflow-hidden rounded-full ring-1 ring-pink-200/50">
          <Image
            src="/video/aida/presenter-v2/IDLE/VARIANTER/samlade-bryn.webp"
            alt=""
            width={160}
            height={176}
            unoptimized
            className="size-full origin-[50%_8%] scale-[1.6] object-cover object-top"
          />
        </span>
        <p className="text-sm font-semibold text-pink-100">Alinas guide</p>
        <span className="ml-auto text-xs text-pink-100/70">Demoskiss · steg {index + 1} av {stages.length}</span>
      </div>
      <nav aria-label="Val i skissen" className="mt-3 flex flex-wrap gap-1">
        {stages.map((item) => (
          <button
            type="button"
            key={item}
            aria-pressed={stage === item}
            onClick={() => go(item)}
            className="rounded-full px-2.5 py-1.5 text-xs text-pink-100/80 hover:text-white aria-pressed:bg-pink-200 aria-pressed:font-semibold aria-pressed:text-[#3d1d31]"
          >
            {STAGE_LABELS[item]}
          </button>
        ))}
      </nav>
      <motion.div
        key={stage}
        initial={{ y: 4, opacity: 0.4 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.17 }}
      >
        <h2 className="mt-4 text-lg leading-tight font-semibold tracking-tight">
          {questions[stage]}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-pink-100/80">{why}</p>
        {adviceAccess === "available" && !(stage === "dossiers" && draft.excludedFeatures.length === ROSA_ADVICE_OPTIONS.dossiers.length) && (
          <LiveAdvice
            key={JSON.stringify([
              stage, prompt, draft.target, draft.structure, draft.feature, draft.extraFeatures,
              draft.look, draft.hero.kind, draft.hero.kind !== "none" && draft.hero.placement,
              draft.excludedFeatures, draft.mediaFrom, draft.placementFrom,
            ])}
            draft={draft}
            prompt={prompt}
            selectedInSketch={stage === "dossiers" ? [selected, ...draft.extraFeatures] : [selected]}
            allowed={stage === "dossiers" ? options.filter((id) => id !== "none" && !draft.excludedFeatures.includes(id as Feature)) : options}
            labelFor={(id) => option(id).label}
            onChoose={choose}
            onSuggestion={(suggestion) => {
              if (draft.mediaFrom === "catalog") video.keepCurrent();
              onChange(applyHeroSuggestion(draft, suggestion));
              setFeedback("Alinas råd är tillämpat i skissen.");
            }}
          />
        )}
        <div className="mt-3 grid gap-2" role="group" aria-label={STAGE_LABELS[stage]}>
          {options.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={selected === id}
              onClick={() => choose(id)}
              className="rounded-xl border border-white/15 bg-black/10 p-2.5 text-left hover:border-pink-200/60 aria-pressed:border-pink-200/70 aria-pressed:bg-pink-100/10"
            >
              <span className="flex items-center justify-between gap-2 text-sm font-semibold">
                {option(id).label}
                {id === selected && <Check size={14} className="text-pink-200" />}
              </span>
              <span className="mt-0.5 block text-xs leading-snug text-white/70">
                {option(id).effect}
              </span>
            </button>
          ))}
        </div>
        {stage === "dossiers" && draft.feature !== "none" && (
          <fieldset className="mt-4">
            <legend className="text-sm font-semibold">Fler funktioner på sidan</legend>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
              {ROSA_ADVICE_OPTIONS.dossiers.filter((id) => id !== draft.feature).map((id) => (
                <label key={id} className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="size-4 accent-pink-300"
                    checked={draft.extraFeatures.includes(id)}
                    onChange={(event) => onChange({
                      excludedFeatures: event.target.checked ? draft.excludedFeatures.filter((entry) => entry !== id) : [...new Set([...draft.excludedFeatures, id])],
                      extraFeatures: event.target.checked
                        ? [...draft.extraFeatures, id]
                        : draft.extraFeatures.filter((extra) => extra !== id),
                    })}
                  />
                  {FEATURES[id]}
                </label>
              ))}
            </div>
            {connections}
          </fieldset>
        )}
        <p className="mt-2 text-xs leading-relaxed text-white/65">
          I skissen · {selectedLabel}.{" "}
          {adviceAccess === "guest" ? "Lokalt demoförslag. Inloggade administratörer kan även fråga Alina." : adviceAccess === "offline" ? "Lokalt demoförslag. Alinas textgateway är inte ansluten här." : ""}
        </p>
        {stage === "variant" && (
          <>
            <HeroControls draft={draft} onChange={onChange} video={video} building={building} />
            <section aria-label="Din beställning" className="mt-4 space-y-2 rounded-xl border border-pink-200/25 bg-black/15 p-3 text-xs">
              <h3 className="text-sm font-semibold text-pink-100">Din beställning</h3>
              <p className="whitespace-pre-line leading-relaxed text-white/75 [overflow-wrap:anywhere]">{prompt}</p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                <dt className="text-white/65">Projekttyp</dt>
                <dd>{draft.target === "app" ? "App" : draft.target === "site" ? "Hemsida" : "Byggaren väljer"}</dd>
                <dt className="text-white/65">Sidor</dt>
                <dd>{STRUCTURES[draft.structure]}</dd>
                <dt className="text-white/65">Huvudfunktion</dt>
                <dd>{FEATURES[draft.feature]}</dd>
                {draft.extraFeatures.length > 0 && (
                  <>
                    <dt className="text-white/65">Också på sidan</dt>
                    <dd>{draft.extraFeatures.map((id) => FEATURES[id]).join(", ")}</dd>
                  </>
                )}
                <dt className="text-white/65">Stil</dt>
                <dd>{LOOKS[draft.look]}</dd>
                <dt className="text-white/65">Vid rubriken</dt>
                <dd>
                  {hasGuideHeroChoice(draft) ? describeHero(draft) : "Byggaren väljer huvudmotiv"}
                </dd>
              </dl>
              {connections}
            </section>
          </>
        )}
      </motion.div>
      <p aria-live="polite" className="mt-2 text-xs text-pink-100">
        {feedback}
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {index > 0 && (
          <button type="button" className={smallButton} onClick={() => go(stages[index - 1])}>
            <ArrowLeft size={12} className="mr-1 inline" /> Tillbaka
          </button>
        )}
        {index < 2 ? (
          <button
            type="button"
            className={smallButton + " ml-auto"}
            onClick={() => go(stages[index + 1])}
          >
            {STAGE_LABELS[stages[index + 1]]} <ArrowRight size={12} className="ml-1 inline" />
          </button>
        ) : (
          <button
            type="button"
            disabled={building || video.blocked}
            onClick={onBuild}
            className="ml-auto rounded-full bg-pink-200 px-4 py-2 text-sm font-semibold text-[#3d1d31] hover:bg-pink-100 disabled:opacity-60"
          >
            {building ? "Öppnar byggaren…" : "Bygg kundsajten"}{" "}
            <ArrowRight size={14} className="ml-1 inline" />
          </button>
        )}
      </div>
      {stage === "variant" && (
        <p className="mt-2 text-xs text-white/65">
          Öppnar din beställning i byggaren med de här valen.
        </p>
      )}
      {buildError && (
        <p role="alert" className="mt-2 text-xs text-rose-200">
          {buildError}
        </p>
      )}
    </section>
  );
}

function LiveAdvice({
  draft,
  prompt,
  selectedInSketch,
  allowed,
  labelFor,
  onChoose,
  onSuggestion,
}: {
  onSuggestion: (suggestion: HeroSuggestion) => void;
  draft: GuideDraft;
  prompt: string;
  selectedInSketch: string[];
  allowed: readonly string[];
  labelFor: (id: string) => string;
  onChoose: (id: string) => void;
}) {
  const { alinaRun } = useDemoWorkspace();
  const [state, setState] = useState<"idle" | "busy" | "error" | "done">("idle");
  const [question, setQuestion] = useState("");
  const [answeredQuestion, setAnsweredQuestion] = useState("");
  const [heroAdvice, setHeroAdvice] = useState<HeroSuggestion | null>(null);
  const [cards, setCards] = useState<AdviceCard[]>([]);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function ask() {
    if (pending.current) return;
    const submitted = question.trim();
    const controller = new AbortController();
    const run = alinaRun.current;
    pending.current = controller;
    setState("busy");
    setCards([]);
    setHeroAdvice(null);
    const heroMedia = guideHeroMediaForAdvice(prompt, draft);
    try {
      const response = await requestDemoAlina(
        "/api/demo/alina/advice",
        {
          surface: "rosa",
          stage: draft.stage,
          question: submitted || undefined,
          selectedInSketch,
          input: {
            prompt,
            scaffoldId: draft.stage === "scaffold" || draft.structure === "auto" ? undefined : draft.structure,
            dossierIds: draft.stage === "variant" ? guideFeatures(draft) : undefined,
          },
          guidance: {
            buildTarget: draft.target === "site" ? "website" : draft.target,
            excludedDossierIds: draft.excludedFeatures,
            heroMedia,
            heroPlacement: draft.hero.kind === "none" || draft.placementFrom === "catalog" ? undefined : (draft.hero.placement === "before-title" ? "above" : "below"),
          },
        },
        run,
        controller.signal,
      );
      if (!response.ok) throw Error();
      const payload = await response.json();
      if (!Array.isArray(payload.choices)) throw Error();
      if (!controller.signal.aborted && alinaRun.current === run) {
        setAnsweredQuestion(submitted);
        setCards(payload.choices.filter((card: AdviceCard) => allowed.includes(card.id)));
        const hero = payload.heroSuggestion;
        if (draft.stage === "variant" && draft.hero.kind !== "none" && allowed.includes(payload.choices[0]?.id) &&
            (draft.mediaFrom === "catalog" || draft.placementFrom === "catalog") &&
            (draft.mediaFrom !== "catalog" || !heroMedia || heroMedia === hero?.kind) &&
            (hero?.kind === "image" || hero?.kind === "video") && ["above", "below"].includes(hero.placement) && typeof hero.reason === "string" && hero.reason.trim())
          setHeroAdvice(hero);
        setState("done");
      }
    } catch {
      if (!controller.signal.aborted && alinaRun.current === run) setState("error");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }
  return (
    <section aria-label="Råd från Alina" className="my-3 space-y-2 rounded-xl border border-pink-200/30 bg-[#241821] p-3 text-xs">
      <label className="block font-semibold text-pink-100">
        Din fråga till Alina <span className="font-normal text-pink-100/65">(valfritt)</span>
        <textarea
          rows={2}
          maxLength={ROSA_ADVICE_QUESTION_MAX}
          value={question}
          disabled={state === "busy"}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder={exampleQuestions[draft.stage]}
          className="mt-1.5 block w-full resize-y rounded-lg border border-white/20 bg-black/15 px-3 py-2 text-sm font-normal text-white placeholder:text-white/50 focus-visible:outline-pink-300"
        />
      </label>
      <button
        disabled={state === "busy" || (state === "done" && question.trim() === answeredQuestion)}
        type="button"
        onClick={ask}
        className={smallButton + " disabled:opacity-60"}
      >
        {state === "busy" ? "Alina läser beställningen…" : state === "done" ? "Fråga Alina igen" : "Fråga Alina om mitt val"}
      </button>
      <div aria-live="polite" className="space-y-2">
        {state === "done" && answeredQuestion && <p className="break-words text-pink-100/80">Din fråga · {answeredQuestion}</p>}
        {state === "error" && <p>Alina kunde inte svara. Du kan välja alla alternativ i skissen.</p>}
        {state === "done" && !cards.length && <p>Alina avstår från ett råd för den här beställningen.</p>}
        {heroAdvice && draft.hero.kind !== "none" && (
          <div className="my-3 rounded-xl border border-pink-200/30 p-3">
            <strong>Alinas råd för huvudmotivet</strong>
            <p className="mt-1">{draft.mediaFrom === "catalog" ? (heroAdvice.kind === "image" ? "Bild" : "Video") : (draft.hero.kind === "image" ? "Din valda bild" : "Din valda video")} {((draft.placementFrom === "catalog" ? heroAdvice.placement === "above" : draft.hero.placement === "before-title") ? "före" : "efter")} rubriken.</p>
            <p className="my-2">{heroAdvice.reason}</p>
            <button type="button" className={smallButton} onClick={() => onSuggestion(heroAdvice)}>Använd rådet i skissen</button>
            <button type="button" className="ml-2 py-2 underline" onClick={() => setHeroAdvice(null)}>Avvisa</button>
          </div>
        )}
        {cards.map((card, index) => (
          <div key={card.id} className="mt-2 border-l-2 border-pink-300/50 pl-2">
            <strong>{index ? "Alinas alternativ" : "Alinas råd"} · {card.title}</strong>
            <p>{card.reason}</p>
            <p className="mt-1 text-pink-100/80">{card.effect}</p>
            <button type="button" className="py-1 underline" onClick={() => onChoose(card.id)}>
              Prova {labelFor(card.id)}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function describeHero({ hero }: GuideDraft) {
  if (hero.kind === "none") return "Enbart text";
  return (hero.kind === "image" ? "Bild" : "Video") + (hero.placement === "before-title" ? " före" : " efter") + " rubriken";
}

function HeroControls({
  draft,
  onChange,
  video,
  building,
}: {
  draft: GuideDraft;
  onChange: (patch: Partial<GuideDraft>) => void;
  video: GuideVideo;
  building: boolean;
}) {
  const [url, setUrl] = useState("");
  const chosen = hasGuideHeroChoice(draft);
  return (
    <fieldset disabled={building} className="mt-4 border-t border-white/15 pt-2">
      <legend className="pr-2 text-sm font-semibold">Startsidans huvudmotiv</legend>
      <p className="mb-2 text-xs text-white/70">
        {!chosen && "Skissen visar en exempelbild. Välj Bild eller flytta den om du vill använda den på kundsajten. "}
        {draft.mediaFrom === "alina" && "Du använder Alinas förslag. "}
        {chosen && describeHero(draft) + "."}
        {draft.placementFrom === "alina" && " Placeringen följer Alinas råd."}
      </p>
      <div className="flex flex-wrap gap-2">
        {(["image", "video", "none"] as const).map((kind) => (
          <button
            key={kind}
            aria-pressed={chosen && draft.hero.kind === kind}
            type="button"
            className={smallButton + " aria-pressed:bg-pink-100/20"}
            onClick={() => {
              video.keepCurrent();
              onChange({
                mediaFrom: "customer",
                hero: kind === "none" ? { kind } : {
                  kind,
                  placement: draft.hero.kind === "none" ? "before-title" : draft.hero.placement,
                  url: kind === "image" ? draft.imageUrl : draft.videoUrl,
                },
              });
            }}
          >
            {kind === "image" ? (
              <ImageIcon size={13} className="mr-1 inline" />
            ) : kind === "none" ? <Type size={13} className="mr-1 inline" /> : (
              <Video size={13} className="mr-1 inline" />
            )}
            {kind === "none" ? "Enbart text" : kind === "image" ? "Bild" : "Video"}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-white/70">
        {draft.hero.kind === "video" && draft.videoUrl === DEMO_FILM
          ? "Sajtmaskins demofilm är vald och följer med till kundsajten. "
          : ""}
        {draft.hero.kind !== "none" && "Flytta mediet direkt i skissen."}
      </p>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer py-1">Använd egen video</summary>
        <label className="mt-2 block">
          Länk från mediebiblioteket
          <input
            type="url"
            aria-label="Videolänk"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://"
            className="mt-1 w-full rounded-lg border border-white/25 bg-black/20 p-2"
          />
        </label>
        <button
          type="button"
          className={smallButton + " mt-2"}
          disabled={!url || video.busy}
          onClick={() => video.selectVideo(url)}
        >
          Visa min video
        </button>
        <label className="mt-3 block">
          Ladda upp till ditt mediebibliotek (inloggning krävs)
          <input
            type="file"
            accept="video/mp4,video/webm"
            disabled={video.busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void video.upload(file);
            }}
            className="mt-1 block w-full file:mr-2 file:rounded-md file:border file:p-1"
          />
        </label>
      </details>
      <p role="status" className="mt-1 text-xs text-pink-100">
        {video.message}
      </p>
      {video.blocked && (
        <button type="button" className={smallButton + " mt-2"} onClick={() => {
          video.keepCurrent();
          onChange({ mediaFrom: "customer" });
        }}>
          {draft.hero.kind === "none" ? "Behåll enbart text" : "Behåll " + (draft.hero.kind === "image" ? "bilden" : "videon") + " som visas"}
        </button>
      )}
    </fieldset>
  );
}
