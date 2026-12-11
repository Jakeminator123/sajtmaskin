"use client";

import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Loader2,
  MessageCircleQuestion,
  RotateCcw,
  SlidersHorizontal,
  Wand2,
} from "lucide-react";
import {
  describeVersionWorkStep,
  type VersionDisplayStatus,
} from "@/lib/builder/version-status-display";
import {
  isPreviewBuildErrorBlocking,
  previewBuildErrorTitle,
  type PreviewBuildErrorState,
  type PreviewLifecycleState,
} from "@/lib/builder/preview-lifecycle";
import type { DesignTheme } from "@/lib/builder/theme-presets";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { PreviewBackdropStage } from "./PreviewBackdropStage";
import { PreviewPanelInitControls } from "./composer/PreviewPanelInitControls";
import { useRepairBlocked } from "@/lib/builder/repair-blocked";
import {
  clearFirstBuildFromWelcome,
  noteFirstBuildFromWelcome,
  useWelcomeComposer,
} from "@/lib/builder/welcome-composer-bridge";
import { cn } from "@/lib/utils";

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

interface PreviewPanelEmptyStateProps {
  chatId: string | null;
  versionId: string | null;
  /** Färgtema-preset till Byggval-reglagen (flyttad från Avancerat). */
  designTheme?: DesignTheme;
  onDesignThemeChange?: (theme: DesignTheme) => void;
  themeLocked?: boolean;
  externalLoading: boolean;
  awaitingInput: boolean;
  awaitingInputQuestion?: string | null;
  awaitingInputOptions: string[];
  /**
   * Plan mode (2026-10-22): the chat shows a build plan with "Godkänn plan
   * och bygg" and no version exists yet. This is a waiting state, not a
   * missing preview — never offer "Försök reparera preview" here.
   */
  awaitingPlanApproval?: boolean;
  previewPending: boolean;
  previewBuildError?: PreviewBuildErrorState | null;
  previewLifecycle?: PreviewLifecycleState;
  activeVersionStatus?: VersionDisplayStatus | null;
  activeVersionSummary?: string | null;
  activeVersionIsLatest?: boolean;
  /** Latest repair pass index (0 when none), for bounded "Reparerar (X/2)" copy. */
  activeVersionRepairPassIndex?: number;
  onFixPreview?: (() => void) | null;
  /**
   * Sant när appen redan arbetar med en generering. Samma grind som i
   * `PreviewPanelFrame`: "Försök reparera preview" startar en ny debiterad
   * körning, så den får inte erbjudas mitt i en pågående.
   */
  isGenerating?: boolean;
  /**
   * P0 stream-abort recovery (2026-04-26). True when the most recent
   * generation/repair stream for this chat died before any version was
   * created. Forces the action area into «Bygg igen» mode
   * and suppresses the "Försök reparera preview" button (there is
   * nothing to repair).
   */
  versionlessAborted?: boolean;
  /**
   * The server answered that the chat has no saved version. Nothing to
   * repair, so the next step is «Bygg igen» (the same restart action) and
   * never "Försök reparera preview" (bygge B2 on preview 2026-12-11).
   */
  chatHasNoVersion?: boolean;
  onRestartGeneration?: (() => void) | null;
  /**
   * Failed `POST /api/template` while `?templateId=` is still in the URL.
   * Spinner must not represent this — show the error and «Försök igen».
   */
  templateInitError?: string | null;
  onRetryTemplateInit?: (() => void) | null;
  /**
   * The landing prompt is prefilled in the composer but not sent: free text
   * waits for Byggval before the first build (no auto-start).
   */
  hasPrefilledPrompt?: boolean;
  /**
   * The builder opened a saved chat (a return visit, e.g. via the mail link)
   * and is still reading the chat and its versions. Until then nothing is
   * known to be missing: a calm loading state, never the «Ingen
   * förhandsvisning ännu» card or «Försök reparera preview» (MATBYGGE
   * 2026-12-10, about 3 s on every return visit).
   */
  openingChat?: boolean;
}

export function PreviewPanelEmptyState({
  chatId,
  versionId,
  designTheme,
  onDesignThemeChange,
  themeLocked = false,
  externalLoading,
  awaitingInput,
  awaitingInputQuestion,
  awaitingInputOptions,
  awaitingPlanApproval = false,
  previewPending,
  previewBuildError,
  previewLifecycle,
  activeVersionStatus,
  activeVersionSummary,
  activeVersionIsLatest = true,
  activeVersionRepairPassIndex = 0,
  onFixPreview,
  isGenerating = false,
  versionlessAborted = false,
  chatHasNoVersion = false,
  onRestartGeneration,
  templateInitError = null,
  onRetryTemplateInit = null,
  hasPrefilledPrompt = false,
  openingChat = false,
}: PreviewPanelEmptyStateProps) {
  const [buildChoicesOpen, setBuildChoicesOpen] = useState(false);

  // Täcker både pågående generering och deterministisk /finalize-design.
  const repairBlocked = useRepairBlocked(isGenerating);
  // Chattens utkast + start (publiceras av komposern före första bygget). Tom
  // ögonblicksbild → neutralt förslag och ingen startknapp, aldrig en död knapp.
  const welcomeComposer = useWelcomeComposer();
  // A template entry (`?templateId=...`) is never a blank onboarding start:
  // the template already decides site type/pages/style, and the chat is being
  // initialized in the background. Until `chatId` hydrates, show the loading
  // state instead of the Byggval onboarding controls. `useSearchParams` is
  // null outside a router context (e.g. component tests), which safely
  // disables this branch there.
  const searchParams = useSearchParams();
  const pendingTemplateInit = Boolean(searchParams?.get("templateId")) && !chatId;
  const templateInitFailed = pendingTemplateInit && Boolean(templateInitError);
  const isInitialEmpty = !chatId && !versionId && !externalLoading && !pendingTemplateInit;
  const noSavedVersion = chatHasNoVersion && Boolean(chatId) && !versionId;
  const normalizedAwaitingQuestion =
    typeof awaitingInputQuestion === "string" && awaitingInputQuestion.trim()
      ? awaitingInputQuestion.trim()
      : null;
  const normalizedAwaitingOptions = awaitingInputOptions
    .map((option) => option.trim())
    .filter(Boolean)
    .slice(0, 6);
  const activeStatusTitle = describeVersionWorkStep(
    activeVersionStatus,
    activeVersionRepairPassIndex,
  );
  const activeStatusSubtitle =
    activeVersionStatus === "autofixing"
      ? activeVersionSummary ||
        "Mekaniska fixers rättar vanliga import-, struktur- och syntaxproblem innan validering."
      : activeVersionStatus === "validating"
        ? activeVersionSummary || "Genererad kod valideras och poleras innan versionen sparas."
        : activeVersionStatus === "preflighting"
          ? activeVersionSummary || "Finaliserar filer, kör preflight och sparar versionen."
          : activeVersionStatus === "verifying"
            ? activeVersionSummary || "Versionen är sparad och verifieras innan den markeras som stabil."
            : activeVersionStatus === "repairing"
              ? activeVersionSummary ||
                "Versionen repareras i bakgrunden innan nästa användbara preview blir aktiv."
              : null;
  // Use one winning-state predicate for copy, icon, hint and repair controls.
  // A stale plan must never hide recovery when a higher-priority state wins.
  const showPlanApproval = Boolean(
    awaitingPlanApproval && chatId && !versionId &&
    !previewBuildError && !pendingTemplateInit && !versionlessAborted &&
    !(activeVersionStatus === "retrying" && !activeVersionIsLatest) &&
    previewLifecycle !== "recovering" && !activeStatusTitle &&
    !previewPending && !awaitingInput && !externalLoading && !repairBlocked,
  );
  // A saved chat that is still being read: nothing is missing yet. A real
  // error, an aborted stream or a question from the builder still wins.
  const showOpeningChat = Boolean(
    openingChat && chatId && !previewBuildError && !versionlessAborted &&
    !awaitingInput && !showPlanApproval,
  );
  const title = previewBuildError
    ? previewBuildErrorTitle(previewBuildError)
    : templateInitFailed
      ? "Kunde inte läsa in templaten"
    : versionlessAborted
      ? "Genereringen avbröts"
    : activeVersionStatus === "retrying" && !activeVersionIsLatest
      ? "Byter till reparerad version"
      : previewLifecycle === "recovering"
        ? "Återansluter till live-preview"
        : activeStatusTitle ??
          (previewPending
            ? "Startar VM-preview"
            : pendingTemplateInit
              ? "Läser in templaten"
            : awaitingInput
              ? "AI väntar på ditt svar"
              : showPlanApproval
                ? "Planen väntar på ditt godkännande"
              : isInitialEmpty
                ? "Välkommen"
                : externalLoading
                  ? "Genererar kod"
                  : showOpeningChat
                    ? "Läser in sajten"
                    : "Ingen förhandsvisning ännu");
  // Plain-language body only — the stage id and any host log tail belong in
  // the chrome banner's collapsed detail, not in the empty-state headline.
  const subtitle = previewBuildError
    ? previewBuildError.message
    : templateInitFailed
      ? templateInitError || "Templaten kunde inte startas. Försök igen."
    : versionlessAborted
      ? "Strömmen avbröts innan en version sparades. Den här chatten kan inte repareras — starta om genereringen i en ny chat."
    : activeVersionStatus === "retrying" && !activeVersionIsLatest
      ? activeVersionSummary || "En nyare reparerad version tar över som den aktuella previewn."
      : previewLifecycle === "recovering"
        ? "Vi verifierar sessionen mot servern och återansluter förhandsgranskningen om det behövs."
        : activeStatusSubtitle ??
          (previewPending
            ? "Sajten startar och visas så snart den är klar."
            : pendingTemplateInit
              ? "Templaten importeras och förhandsvisningen öppnas strax."
            : awaitingInput
              ? "AI behöver ditt svar innan nästa preview kan genereras."
              : showPlanApproval
                ? "Läs igenom planen i chatten till vänster och klicka på Godkänn plan och bygg, eller skriv vad du vill ändra. Förhandsvisningen skapas när bygget startar."
              : externalLoading
                ? "AI tänker... preview kommer strax."
                : isInitialEmpty
                  ? "Skriv en prompt till vänster så genererar vi första preview."
                  : showOpeningChat
                    ? "Chatten och den senaste versionen hämtas."
                    : noSavedVersion
                      ? "Ingen version har sparats, så det finns inget att visa eller reparera. Bygg igen öppnar en ny byggare där du skriver din beskrivning på nytt."
                      : "Preview saknas för senaste versionen. Testa att generera igen eller reparera.");
  // P0 stream-abort recovery (2026-04-26). When the chat is versionless +
  // aborted, the only valid action is "restart generation" (which the
  // parent maps to a fresh chat). The "repair preview" button is
  // suppressed so the user cannot send a followup_general into a chat
  // that has nothing to repair.
  const showRetryTemplateInit = Boolean(
    templateInitFailed && onRetryTemplateInit && !externalLoading && !previewPending,
  );
  // When the builder may offer its next step at all; the same gate for
  // «Bygg igen» on a chat without a version and for the repair button.
  const nextStepOpen =
    !externalLoading &&
    !repairBlocked &&
    !isInitialEmpty &&
    // No chat exists yet during a template init — nothing to repair.
    !pendingTemplateInit &&
    !awaitingInput &&
    !showPlanApproval &&
    !showOpeningChat &&
    !previewPending;
  const showRestartAction = Boolean(
    onRestartGeneration &&
      !externalLoading &&
      !previewPending &&
      (versionlessAborted || (noSavedVersion && nextStepOpen)),
  );
  const showFixAction = Boolean(
    !versionlessAborted && !noSavedVersion && onFixPreview && nextStepOpen,
  );
  // Ikonen följer samma gren som rubriken. Alla arbetslägen ("Genererar kod",
  // "Verifierar version", "Startar VM-preview" …) får en lugn spinner — aldrig
  // utropstecknet, som läses som ett fel (V-01, riggens baslinje 2026-11-11).
  const isWorkingState =
    !previewBuildError &&
    !templateInitFailed &&
    !versionlessAborted &&
    ((activeVersionStatus === "retrying" && !activeVersionIsLatest) ||
      previewLifecycle === "recovering" ||
      Boolean(activeStatusTitle) ||
      previewPending ||
      pendingTemplateInit ||
      showOpeningChat ||
      (externalLoading && !awaitingInput));
  const emptyIconKind = previewBuildError
    ? previewBuildError.severity === "info"
      ? "question"
      : "error"
    : templateInitFailed
      ? "error"
      : versionlessAborted
        ? "restart"
        : isWorkingState
          ? "working"
          : awaitingInput || showPlanApproval
            ? "question"
            : isInitialEmpty
              ? "welcome"
              : "missing";
  const EmptyIcon = {
    error: AlertCircle,
    question: MessageCircleQuestion,
    restart: RotateCcw,
    working: Loader2,
    welcome: Wand2,
    missing: AlertCircle,
  }[emptyIconKind];

  // Före första bygget kan förvalen fällas ut i välkomstytan. Valen går
  // strukturerat i request-meta och återställs från storen när de öppnas igen.
  const showWelcome =
    isInitialEmpty && !previewBuildError && !awaitingInput && !previewPending;

  // Moving Background 2 rör sig när ytan väntar, och fryser till stillbild vid
  // ett verkligt fel — då ska diagnostiken, inte scenen, ta uppmärksamheten.
  // Ett `info`-fel är en notis och stoppar inte scenen.
  const backdropMotion = !isPreviewBuildErrorBlocking(previewBuildError);

  // Ett bygge som körs innan någon chatt finns startades här (externalLoading
  // är då `isCreatingChat`). Hydrering av ett befintligt projekt via
  // `?project=` laddar aldrig utan chatt. Markeringen låter temahooken skilja
  // en chatt som skapats här från ett projekt som öppnats (R-1743 P2).
  const firstBuildRunning = !chatId && !versionId && externalLoading;
  useEffect(() => {
    if (firstBuildRunning) noteFirstBuildFromWelcome();
  }, [firstBuildRunning]);
  useEffect(() => {
    if (showWelcome) clearFirstBuildFromWelcome();
  }, [showWelcome]);

  if (showWelcome) {
    const welcomeDescription = welcomeComposer.draft;
    const welcomeStart =
      welcomeComposer.start && welcomeDescription.trim() ? welcomeComposer.start : null;
    return (
      <PreviewBackdropStage motion statusKey="welcome" variant="welcome">
        <div className="w-full text-left">
          <h2 className="text-foreground mb-2 text-lg font-semibold tracking-tight">
            {hasPrefilledPrompt ? "Din beskrivning är klar" : "Vad vill du bygga?"}
          </h2>
          <p className="text-muted-foreground mb-4 text-sm leading-relaxed">
            {hasPrefilledPrompt ? (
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

          {welcomeStart ? (
            <Button type="button" className="mt-3 w-full" onClick={welcomeStart}>
              Skapa första utkastet
              <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </PreviewBackdropStage>
    );
  }

  return (
    <PreviewBackdropStage motion={backdropMotion} statusKey={title}>
      <EmptyIcon
        aria-hidden="true"
        data-empty-icon={emptyIconKind}
        className={cn(
          "mb-4 h-12 w-12",
          isWorkingState && "text-primary/80 motion-safe:animate-spin",
        )}
      />
      <p className="text-foreground mb-2 text-lg font-medium tracking-tight" suppressHydrationWarning>
        {title}
      </p>
      <p className="text-sm" suppressHydrationWarning>
        {subtitle}
      </p>
      {showPlanApproval ? (
        <p className="text-muted-foreground mt-4 inline-flex items-center gap-1.5 text-xs">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Planen och knappen finns i chatten till vänster
        </p>
      ) : null}
      {awaitingInput && normalizedAwaitingQuestion ? (
        <div className="mt-4 max-w-xl space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-center">
          <p className="text-sm font-semibold text-amber-100">{normalizedAwaitingQuestion}</p>
          {normalizedAwaitingOptions.length > 0 ? (
            <div className="flex flex-wrap justify-center gap-2">
              {normalizedAwaitingOptions.map((option) => (
                <Badge
                  key={option}
                  variant="secondary"
                  className="border border-amber-500/20 bg-amber-500/10 text-amber-100"
                >
                  {option}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-xs text-amber-200/80">Svara i chatten till vänster för att fortsätta.</p>
          )}
        </div>
      ) : null}
      {showRetryTemplateInit ? (
        <Button className="mt-4" onClick={onRetryTemplateInit!} disabled={externalLoading}>
          <RotateCcw className="mr-2 h-4 w-4" />
          Försök igen
        </Button>
      ) : null}
      {showRestartAction ? (
        <Button className="mt-4" onClick={onRestartGeneration!} disabled={externalLoading}>
          <RotateCcw className="mr-2 h-4 w-4" />
          Bygg igen
        </Button>
      ) : null}
      {showFixAction ? (
        <Button
          className="mt-4"
          onClick={onFixPreview!}
          disabled={externalLoading || repairBlocked}
        >
          Försök reparera preview
        </Button>
      ) : null}
    </PreviewBackdropStage>
  );
}

