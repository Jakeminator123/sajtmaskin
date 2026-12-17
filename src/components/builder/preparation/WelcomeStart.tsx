"use client";

/**
 * Välkomsten före första bygget (L5b PR M, kontrakt §3.1). Utan förberedelse
 * (guidad ingång, kostnadsfri, revision) är den exakt dagens välkomst. Med
 * förberedelse får kunden två vägar: «Bygg direkt» är dagens start, helt
 * oförändrad, och «Förbered» öppnar förberedelsepanelen.
 *
 * Panelens öppna läge bor i `preparation-session.ts`: välkomsten avmonteras
 * medan bygget skapas och kommer tillbaka om servern säger nej.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, ClipboardList, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { PreviewBackdropStage } from "@/components/builder/preview-panel/PreviewBackdropStage";
import { PreviewPanelInitControls } from "@/components/builder/preview-panel/composer/PreviewPanelInitControls";
import { bindInitBuildChoicesToProject } from "@/lib/builder/init-build-choices";
import {
  clearPendingBuilderDraft,
  pendingInitDraftChoices,
  readPendingBuilderDraft,
  savePendingBuilderDraft,
} from "@/lib/builder/pending-builder-draft";
import {
  claimPreparationSession,
  openPreparationSession,
  usePreparationSession,
} from "@/lib/builder/preparation/preparation-session";
import type { DesignTheme } from "@/lib/builder/theme-presets";
import { useWelcomeComposer } from "@/lib/builder/welcome-composer-bridge";
import { PREPARATION_PROMPT_MAX_CHARS } from "@/lib/builder/preparation/schema";
import { cn } from "@/lib/utils";
import { PreparationPanel } from "./PreparationPanel";

/**
 * "i chatten till vänster" stämmer bara på desktop. Under `lg` ligger chatten
 * i en egen flik, så texten säger det i stället (CSS väljer, inget JS-mått).
 */
function ChatLocation() {
  return (
    <>
      <span className="hidden lg:inline">till vänster</span>
      <span className="lg:hidden">(fliken Chatt)</span>
    </>
  );
}

/** Free text additionally offers an explicit first question to Alina. */
export interface WelcomePreparationEntry {
  freeform?: boolean;
  /** The builder's project (`mediaProjectId`); `null` until it exists. */
  projectId: string | null;
  signedIn: boolean;
  /** Opens the sign-in (`setAuthModalReason("builder")`). */
  onRequestSignIn: () => void;
}

export interface WelcomeStartProps {
  preparation: WelcomePreparationEntry | null;
  hasPrefilledPrompt: boolean;
  designTheme?: DesignTheme;
  onDesignThemeChange?: (theme: DesignTheme) => void;
  themeLocked: boolean;
}

export function WelcomeStart({
  preparation,
  hasPrefilledPrompt,
  designTheme,
  onDesignThemeChange,
  themeLocked,
}: WelcomeStartProps) {
  const [buildChoicesOpen, setBuildChoicesOpen] = useState(false);
  // Chattens utkast + start (publiceras av komposern före första bygget). Tom
  // ögonblicksbild → neutralt förslag och ingen startknapp, aldrig en död knapp.
  const welcomeComposer = useWelcomeComposer();
  const session = usePreparationSession();
  const hasEntry = preparation !== null;
  const projectId = preparation?.projectId ?? null;
  const signedIn = preparation?.signedIn ?? false;
  const freeform = preparation?.freeform === true;
  const preparing = hasEntry && signedIn && session.open && (!session.projectId || session.projectId === projectId);

  // A guest's session becomes the project's once the builder has one; another project's closes.
  useEffect(() => {
    if (hasEntry) claimPreparationSession(projectId);
  }, [hasEntry, projectId, session.open, session.projectId]);
  // The choices belong to the project they were made for: a new project starts
  // from the defaults, so B's draft is never saved with A's choices. Only the
  // builder's own entry; a guided or kostnadsfri entry hydrates its own.
  useEffect(() => {
    if (hasEntry) bindInitBuildChoicesToProject(projectId);
  }, [hasEntry, projectId]);

  const wasPreparingRef = useRef(preparing);
  // Reopen only this project's preparation. A reload or a library link must
  // never spend a turn, replace a saved sketch or trigger a build.
  useEffect(() => {
    if (!hasEntry || !signedIn || !projectId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("project") !== projectId || url.searchParams.has("chatId")) return;
    if (url.searchParams.get("skiss") === "1" && !session.open && !wasPreparingRef.current) {
      openPreparationSession(projectId);
      return;
    }
    if (preparing) url.searchParams.set("skiss", "1");
    else if (wasPreparingRef.current) url.searchParams.delete("skiss");
    else return;
    // Let App Router update useSearchParams when leaving or entering the sketch.
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [hasEntry, signedIn, projectId, preparing, session.open]);

  // Signed in on this page: the guest's saved return has done its job.
  const resumeSaveId = session.resumeSaveId;
  useEffect(() => {
    if (!signedIn || !resumeSaveId) return;
    if (readPendingBuilderDraft()?.preparationSaveId === resumeSaveId) clearPendingBuilderDraft();
  }, [resumeSaveId, signedIn]);

  // Back from the panel with the keyboard: focus lands on «Förbered» again.
  const prepareButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (wasPreparingRef.current && !preparing) prepareButtonRef.current?.focus();
    wasPreparingRef.current = preparing;
  }, [preparing]);

  if (preparing) {
    return (
      <PreviewBackdropStage motion statusKey="prepare" variant="prepare">
        <PreparationPanel
          freeform={freeform}
          projectId={projectId}
          designTheme={designTheme}
          onDesignThemeChange={onDesignThemeChange}
          themeLocked={themeLocked}
        />
      </PreviewBackdropStage>
    );
  }

  const welcomeDescription = welcomeComposer.draft;
  const welcomeStart = welcomeDescription.trim()
    ? welcomeComposer.start ?? (freeform ? welcomeComposer.startDirect : null)
    : null;
  const tooLong = freeform && welcomeDescription.trim().length > PREPARATION_PROMPT_MAX_CHARS;

  const openPreparation = () => {
    if (!preparation) return;
    if (tooLong || (freeform && !welcomeDescription.trim())) return;
    if (!signedIn) {
      // The guest signs in first; the draft brings the panel back after the return.
      const saveId = crypto.randomUUID();
      savePendingBuilderDraft({
        text: welcomeDescription,
        preparationOpen: true,
        preparationSaveId: saveId,
        ...pendingInitDraftChoices(),
      });
      // Sign-in can replace the whole document. After either kind of return the
      // customer explicitly asks from the restored panel, never from storage.
      openPreparationSession(null, { resumeSaveId: saveId });
      preparation.onRequestSignIn();
      return;
    }
    openPreparationSession(projectId, { sketchRequested: freeform });
  };

  return (
    <PreviewBackdropStage motion statusKey="welcome" variant="welcome">
      <div className="w-full text-left">
        <h2 className="text-foreground mb-2 text-lg font-semibold tracking-tight">
          {hasPrefilledPrompt ? "Din beskrivning är klar" : "Vad vill du bygga?"}
        </h2>
        <p className="text-muted-foreground mb-4 text-sm leading-relaxed">
          {freeform ? (
            welcomeDescription.trim()
              ? "Bygg från din beskrivning eller granska ett förslag på sidor, innehåll och stil först."
              : <>Skriv vad du vill bygga i chatten <ChatLocation />.</>
          ) : hasPrefilledPrompt ? (
            <>
              Den ligger i chatten <ChatLocation />.{" "}
              {welcomeStart
                ? "Skapa första utkastet eller anpassa byggförvalen först."
                : "Anpassa byggförvalen om du vill och tryck sedan på pilen i chatten för att skapa första utkastet."}
            </>
          ) : (
            <>
              Beskriv din sajt i chatten <ChatLocation /> för att starta. Du kan också välja
              färgtema och andra byggförval.
            </>
          )}
        </p>

        <Collapsible open={buildChoicesOpen} onOpenChange={setBuildChoicesOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="outline" className="w-full justify-start gap-2">
              <SlidersHorizontal className="size-4" aria-hidden="true" />
              Byggförval
              <ChevronDown
                className={cn(
                  "ml-auto size-4 transition-transform",
                  buildChoicesOpen && "rotate-180",
                )}
                aria-hidden="true"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-3">
            <PreviewPanelInitControls
              designTheme={designTheme}
              onDesignThemeChange={onDesignThemeChange}
              themeLocked={themeLocked}
              description={welcomeDescription}
            />
          </CollapsibleContent>
        </Collapsible>

        {preparation ? (
          <div className={cn("mt-3 grid gap-2", freeform ? "grid-cols-1" : "sm:grid-cols-2")}>
            {welcomeStart ? (
              <Button type="button" onClick={() => welcomeStart()}>
                Bygg direkt
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              ref={prepareButtonRef}
              type="button"
              variant={welcomeStart ? "outline" : "default"}
              className={cn(!freeform && !welcomeStart && "sm:col-span-2")}
              disabled={tooLong || (freeform && (!welcomeDescription.trim() || (signedIn && !projectId)))}
              onClick={openPreparation}
            >
              <ClipboardList className="size-4" aria-hidden="true" />
              {freeform ? signedIn ? "Gör en skiss med Alina" : "Logga in för att skissa med Alina" : "Förbered skiss"}
            </Button>
            <p className={cn("text-muted-foreground text-xs leading-relaxed", !freeform && "sm:col-span-2")}>
              {tooLong
                ? "Korta beskrivningen till högst 20 000 tecken för att skissa med Alina."
                : freeform
                ? "Alina får din text och kan läsa publika webbsidor du nämner. Du godkänner skissen innan bygget startar."
                : "Skissa på sidan, välj funktioner och berätta om företaget innan bygget startar."}
              {signedIn ? null : freeform ? " Efter inloggningen väljer du Gör en skiss med Alina." : " Kräver inloggning."}
            </p>
          </div>
        ) : welcomeStart ? (
          <Button type="button" className="mt-3 w-full" onClick={() => welcomeStart()}>
            Skapa första utkastet
            <ArrowRight className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </PreviewBackdropStage>
  );
}
