"use client";

import { useState } from "react";
import { Maximize2, Minimize2, Video, VideoOff } from "lucide-react";
import { AlinaStage } from "@/components/avatar/alina-stage";
import { Button } from "@/components/ui/button";
import { requestedAlinaExpression } from "@/lib/avatar/alina-expression";
import { forgetAlinaAvatarConfig, useAlinaAvatarEnabled } from "@/lib/avatar/use-alina-config";
import { alinaSpeechVersion } from "@/lib/openclaw/alina-speech";
import { parseOpenClawMessage } from "@/lib/openclaw/text-field-actions";
import { cn } from "@/lib/utils";
import { useSajtagent } from "./SajtagentProvider";

/**
 * `inline` = knappen överst i komposern, med Alinas scen mellan knappen och
 * textrutan när den är på. `stage` = en hel yta för Alina (byggkubens
 * Alina-sida): scenen fyller ytan och startknappen står mitt i den.
 */
export type SajtagentAvatarVariant = "inline" | "stage";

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
}: {
  variant?: SajtagentAvatarVariant;
  /**
   * Bara `stage`: komposern står direkt under scenen (byggkubens Alina-sida),
   * så texten pekar dit i stället för till chattsidan.
   */
  composerBelow?: boolean;
}) {
  const agent = useSajtagent();
  const alinaEnabled = useAlinaAvatarEnabled();
  const [enabled, setEnabled] = useState(false);
  // H30: a scene that cannot speak (daily cap, talserver error) goes back to
  // text for this visit, and the next mount asks `/api/alina/config` again.
  const [stopped, setStopped] = useState(false);
  const available = alinaEnabled && Boolean(agent?.available) && !stopped;
  const stop = () => {
    forgetAlinaAvatarConfig();
    setStopped(true);
  };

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
        ) : enabled ? (
          <ActiveAlina
            variant="stage"
            composerBelow={composerBelow}
            onTextOnly={() => setEnabled(false)}
            onUnavailable={stop}
          />
        ) : (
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
        onClick={() => setEnabled((value) => !value)}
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
      {enabled ? <ActiveAlina variant="inline" onUnavailable={stop} /> : null}
    </div>
  );
}

function ActiveAlina({
  variant,
  composerBelow = false,
  onTextOnly,
  onUnavailable,
}: {
  variant: SajtagentAvatarVariant;
  composerBelow?: boolean;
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

  const stage = (
    <AlinaStage
      reply={reply}
      draft=""
      userTurn={userTurn?.id}
      expression={requestedAlinaExpression(userTurn?.content)}
      interrupted={latest?.role === "assistant" && latest.delivery === "interrupted"}
      // Kubsidan ger scenen hela sin höjd; vid komposern är den en kompakt
      // remsa som kan förstoras.
      maxHeight={isStage ? "100cqh" : expanded ? "16rem" : "9rem"}
      onUnavailable={onUnavailable}
    />
  );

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
