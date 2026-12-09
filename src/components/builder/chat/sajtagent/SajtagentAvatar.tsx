"use client";

import { useState } from "react";
import { Maximize2, Minimize2, Video, VideoOff, Volume2, VolumeX } from "lucide-react";
import { AlinaStage, type AlinaSpeech } from "@/components/avatar/alina-stage";
import { Button } from "@/components/ui/button";
import { requestedAlinaExpression } from "@/lib/avatar/alina-expression";
import { forgetAlinaAvatarConfig, useAlinaAvatarEnabled } from "@/lib/avatar/use-alina-config";
import { useAlinaBuildScene } from "@/lib/kostnadsfri/alina-build-guide-store";
import { alinaSpeechVersion } from "@/lib/openclaw/alina-speech";
import { parseOpenClawMessage } from "@/lib/openclaw/text-field-actions";
import { cn } from "@/lib/utils";
import { useSajtagent } from "./SajtagentProvider";

/**
 * `inline` = knappen överst i komposern, med Alinas scen mellan knappen och
 * textrutan när den är på. `stage` = en hel yta för Alina (byggkubens
 * Alina-sida): scenen fyller ytan och startknappen står mitt i den. `top` =
 * bara scenen, överst på byggkubens Chatt-sida; kuben äger knappen och ytan
 * (kräver `cube`).
 */
export type SajtagentAvatarVariant = "inline" | "stage" | "top";

/**
 * Byggkuben äger scenen (ägarbeslut 2026-12-09): Alina visas från början, ett
 * val per webbläsare gäller hela kuben, och bara en scen är igång åt gången.
 * Utan `cube` startar scenen som förut först efter ett klick.
 */
export interface SajtagentAvatarCube {
  /** Kundens val: Alina visas (standard) eller är nedfälld. */
  shown: boolean;
  onShownChange: (shown: boolean) => void;
  /** Kubens enda scen står här just nu. Annars står den på en annan sida. */
  host: boolean;
  /**
   * Scenen talar (eller förbereder ett svar). Kuben flyttar den inte förrän hon
   * talat klart; sidan utan scenen säger det under tiden.
   */
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  /** Kundens val: Alinas röst är på. Av som standard; då läser hon inte upp något. */
  voice: boolean;
  onVoiceChange: (on: boolean) => void;
  /** Om svaren blir tal just här och nu (rösten, och om scenen syns). */
  speech: AlinaSpeech;
  /**
   * Scenen syns för kunden just nu, med eller utan röst: kuben syns, sidan står
   * fram och scenen är inte hopfälld. Byggguidens kort lämnar bara då sitt porträtt.
   */
  seen: boolean;
  /** Scenen kunde inte tala tidigare under besöket: kuben svarar i text. */
  stopped: boolean;
  onUnavailable: () => void;
}

/**
 * Reglaget för Alinas röst. Av som standard: ett uppläst svar är ett betalt
 * taljobb och ljud, och det kräver kundens eget val.
 */
export function AlinaVoiceButton({
  on,
  onChange,
  className,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      data-testid="alina-voice-toggle"
      className={cn(
        "focus-visible:ring-ring inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none",
        on
          ? "bg-primary/10 text-foreground hover:bg-primary/15"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
        className,
      )}
    >
      {on ? <Volume2 className="size-3.5" aria-hidden="true" /> : <VolumeX className="size-3.5" aria-hidden="true" />}
      {on ? "Stäng av rösten" : "Slå på Alinas röst"}
    </button>
  );
}

/** Sidan som väntar på scenen medan Alina talar klart på en annan sida. */
function FinishingElsewhere() {
  return (
    <p
      className="text-muted-foreground flex h-full items-center justify-center text-center text-xs"
      role="status"
      data-testid="sajtagent-avatar-finishing"
    >
      Alina pratar klart …
    </p>
  );
}

/**
 * Alinas ansikte och röst i buildern. Scenen är en utgång för den befintliga
 * konversationen, aldrig en andra chatt: komposerns textruta och mikrofon är
 * enda inmatningen, och svaren kommer från samma sajtagent och routning som
 * text. `/api/alina/config` avgör om scenen finns; annars syns ingen knapp och
 * kubens Alina-sida säger att hon svarar i text.
 */
export function SajtagentAvatar({
  variant = "inline",
  composerBelow = false,
  cube,
}: {
  variant?: SajtagentAvatarVariant;
  /**
   * Bara `stage`: komposern står direkt under scenen (byggkubens Alina-sida),
   * så texten pekar dit i stället för till chattsidan.
   */
  composerBelow?: boolean;
  cube?: SajtagentAvatarCube;
}) {
  const agent = useSajtagent();
  const alinaEnabled = useAlinaAvatarEnabled();
  const [ownEnabled, setOwnEnabled] = useState(false);
  // H30: a scene that cannot speak (daily cap, talserver error) goes back to
  // text for this visit, and the next mount asks `/api/alina/config` again.
  const [ownStopped, setOwnStopped] = useState(false);
  const enabled = cube ? cube.shown : ownEnabled;
  const setEnabled = cube ? cube.onShownChange : setOwnEnabled;
  const available = alinaEnabled && Boolean(agent?.available) && !(cube ? cube.stopped : ownStopped);
  // In the cube only the face that holds the one scene runs it: two scenes
  // would say every reply twice, and pay for it twice.
  const running = enabled && (cube ? cube.host : true);
  // A scene the cube shows without a click never says its own welcome: that
  // greeting is a paid speech job (`kind: "welcome"`). She speaks her replies.
  const skipWelcome = Boolean(cube);
  const stop = () => {
    forgetAlinaAvatarConfig();
    if (cube) cube.onUnavailable();
    else setOwnStopped(true);
  };

  const finishingElsewhere = Boolean(cube && enabled && !cube.host && cube.busy);

  if (variant === "top") {
    if (!cube || !available) return null;
    if (!running) return finishingElsewhere ? <FinishingElsewhere /> : null;
    return (
      <div className="h-full" data-testid="sajtagent-avatar" data-avatar-variant="top">
        <ActiveAlina
          variant="top"
          skipWelcome
          speech={cube.speech}
          buildGuide
          seen={cube.seen}
          onBusyChange={cube.onBusyChange}
          onUnavailable={stop}
        />
      </div>
    );
  }

  if (variant === "stage") {
    return (
      <div
        className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-4"
        data-testid="sajtagent-avatar"
        data-avatar-variant="stage"
      >
        {!available ? (
          <p className="text-muted-foreground max-w-xs text-center text-xs leading-5" role="status">
            Alinas bild och röst är inte tillgängliga här. Hon svarar som vanligt i text.
          </p>
        ) : running ? (
          <ActiveAlina
            variant="stage"
            composerBelow={composerBelow}
            skipWelcome={skipWelcome}
            speech={cube?.speech}
            buildGuide={Boolean(cube)}
            seen={Boolean(cube?.seen)}
            voice={cube ? { on: cube.voice, onChange: cube.onVoiceChange } : undefined}
            onBusyChange={cube?.onBusyChange}
            onTextOnly={() => setEnabled(false)}
            onUnavailable={stop}
          />
        ) : finishingElsewhere ? (
          <FinishingElsewhere />
        ) : enabled ? null : (
          <>
            <span className="bg-primary/10 text-primary flex size-14 items-center justify-center rounded-full">
              <Video className="size-6" aria-hidden="true" />
            </span>
            <div className="max-w-xs space-y-1 text-center">
              <p className="text-foreground text-sm font-medium">Prata med Alina</p>
              <p className="text-muted-foreground text-xs leading-5">
                Alina läser upp sina svar med röst och bild.{" "}
                {composerBelow
                  ? "Du skriver eller talar i textrutan nedanför."
                  : "Du skriver eller talar i samma chatt som vanligt."}
              </p>
            </div>
            <Button type="button" size="sm" onClick={() => setEnabled(true)}>
              <Video className="size-3.5" aria-hidden="true" />
              Visa Alina
            </Button>
          </>
        )}
      </div>
    );
  }

  if (!available) return null;

  return (
    <div className="mb-2" data-testid="sajtagent-avatar" data-avatar-variant="inline">
      <button
        type="button"
        aria-pressed={enabled}
        aria-label={enabled ? "Dölj Alina" : "Visa Alina"}
        onClick={() => setEnabled(!enabled)}
        // Samma form som komposerns verktygsknappar; påslaget bär builderns
        // tonade aktiva läge.
        className={cn(
          "focus-visible:ring-ring inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none",
          enabled
            ? "border-primary/50 bg-primary/10 text-foreground hover:bg-primary/15"
            : "border-border/70 bg-background/80 text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        {enabled ? (
          <VideoOff className="size-3" aria-hidden="true" />
        ) : (
          <Video className="size-3" aria-hidden="true" />
        )}
        {enabled ? "Endast text" : "Alina"}
      </button>
      {running ? <ActiveAlina variant="inline" skipWelcome={skipWelcome} onUnavailable={stop} /> : null}
    </div>
  );
}

function ActiveAlina({
  variant,
  composerBelow = false,
  skipWelcome = false,
  speech = "on",
  buildGuide = false,
  seen = false,
  voice,
  onBusyChange,
  onTextOnly,
  onUnavailable,
}: {
  variant: SajtagentAvatarVariant;
  composerBelow?: boolean;
  /** Scenen hoppar över sin egen välkomsthälsning (`greet=0`). */
  skipWelcome?: boolean;
  /** Kuben: om svaren blir tal (`AlinaStage.speech`). Utan kub alltid `on`. */
  speech?: AlinaSpeech;
  /**
   * Kubens scen (J2): den är Alina på skärmen medan byggguidens kort visas, och
   * säger kortets fasta rader på samma villkor som svaren (`speech`).
   */
  buildGuide?: boolean;
  /** Kuben: scenen syns (`SajtagentAvatarCube.seen`). Bara då lämnar kortet sitt porträtt. */
  seen?: boolean;
  /** Bara scenvarianten i kuben: röstreglaget under scenen. */
  voice?: { on: boolean; onChange: (on: boolean) => void };
  /** Kuben: scenen talar eller förbereder ett svar (`AlinaStage.onBusyChange`). */
  onBusyChange?: (busy: boolean) => void;
  /** Bara scenvarianten: där finns ingen knapp utanför scenen som stänger av. */
  onTextOnly?: () => void;
  onUnavailable: () => void;
}) {
  const agent = useSajtagent()!;
  const [expanded, setExpanded] = useState(false);
  const { messages, isStreaming } = agent;
  const latest = messages.at(-1);
  const userTurn = messages.findLast((message) => message.role === "user");
  // Bara ett färdigt, synligt svar blir tal. Scenen läser aldrig upp ett svar
  // som redan fanns när den startade (`AlinaStage` minns det första id:t), så
  // historiken förblir tyst.
  const spoken =
    !isStreaming &&
    latest?.role === "assistant" &&
    latest.delivery === "complete" &&
    !latest.hydrated &&
    latest.kind !== "internal"
      ? parseOpenClawMessage(latest.content).visibleContent.trim()
      : "";
  const reply = spoken ? { id: latest!.id, ...alinaSpeechVersion(spoken, latest!.alinaSpoken) } : null;
  const isStage = variant === "stage";

  // Byggguidens kort (J2) ger en fast rad när kunden rör sig i det. Det senaste
  // talar: kundens egen tur och Alinas svar, eller kortets nya rad. Det som
  // redan har haft ordet kommer aldrig tillbaka när det andra har talat, och en
  // rad som fanns när scenen startade sägs inte (`AlinaStage`). Samma rad som
  // kommer tillbaka (kortet fälls ihop och upp, ett nekat förslag) är inte ny:
  // varje uppläst rad är ett betalt taljobb.
  const guideLine = useAlinaBuildScene(buildGuide, seen);
  const turnId = userTurn?.id ?? null;
  const replyId = reply?.id ?? null;
  const guideKey = guideLine ? `${guideLine.chatId}|${guideLine.id}` : null;
  const [voiced, setVoiced] = useState({ turnId, replyId, guideKey, seq: 0, guideText: null as string | null });
  if (
    voiced.turnId !== turnId ||
    voiced.replyId !== replyId ||
    (guideKey !== null && voiced.guideKey !== guideKey)
  ) {
    const modelNew = turnId !== voiced.turnId || (replyId !== null && replyId !== voiced.replyId);
    const guideNew = guideLine !== null && guideKey !== voiced.guideKey;
    setVoiced({
      turnId,
      replyId,
      // The last line the card gave, kept while the card has none.
      guideKey: guideKey ?? voiced.guideKey,
      seq: guideNew ? voiced.seq + 1 : voiced.seq,
      guideText: modelNew ? null : guideNew ? guideLine.text : voiced.guideText,
    });
  }
  const guideTurn = `alina-build-guide-${voiced.seq}`;
  const said =
    voiced.guideText !== null
      ? { turn: guideTurn, reply: { id: guideTurn, text: voiced.guideText, summary: false }, expression: undefined, interrupted: false }
      : {
          turn: userTurn?.id,
          reply,
          expression: requestedAlinaExpression(userTurn?.content),
          interrupted: latest?.role === "assistant" && latest.delivery === "interrupted",
        };

  const stage = (
    <AlinaStage
      reply={said.reply}
      draft=""
      userTurn={said.turn}
      expression={said.expression}
      interrupted={said.interrupted}
      // Kubsidan och Chatt-sidans yta ger scenen sin höjd; vid komposern är
      // den en kompakt remsa som kan förstoras.
      maxHeight={variant === "inline" ? (expanded ? "16rem" : "9rem") : "100cqh"}
      skipWelcome={skipWelcome}
      speech={speech}
      onBusyChange={onBusyChange}
      onUnavailable={onUnavailable}
    />
  );

  if (variant === "top") {
    return (
      <div className="h-full" data-testid="sajtagent-avatar-stage">
        {stage}
      </div>
    );
  }

  if (isStage) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col items-center gap-3">
        <div
          className="flex min-h-0 w-full flex-1 items-center justify-center [container-type:size]"
          data-testid="sajtagent-avatar-stage"
        >
          {stage}
        </div>
        <div className="space-y-1 text-center">
          <p className="text-muted-foreground text-[11px]">
            {composerBelow
              ? "Skriv eller använd mikrofonen i textrutan nedanför."
              : "Skriv eller använd mikrofonen i textrutan på chattsidan."}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-1">
            {voice ? <AlinaVoiceButton on={voice.on} onChange={voice.onChange} /> : null}
            {onTextOnly ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={onTextOnly}
                title="Dölj Alina och fortsätt i text"
                className="text-muted-foreground h-7"
              >
                <VideoOff className="size-3" aria-hidden="true" />
                Endast text
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="border-border bg-muted/30 relative mt-2 rounded-xl border p-1.5"
      data-testid="sajtagent-avatar-stage"
    >
      {stage}
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-label={expanded ? "Förminska Alina" : "Förstora Alina"}
        title={expanded ? "Förminska Alina" : "Förstora Alina"}
        className="focus-visible:ring-ring absolute top-2.5 right-2.5 rounded-md bg-black/55 p-1 text-white/90 transition-colors hover:bg-black/75 focus-visible:ring-2 focus-visible:outline-none"
      >
        {expanded ? (
          <Minimize2 className="size-3" aria-hidden="true" />
        ) : (
          <Maximize2 className="size-3" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
