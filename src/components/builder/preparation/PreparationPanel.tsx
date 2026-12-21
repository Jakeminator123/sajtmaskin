"use client";

/**
 * Förberedelsen före första bygget (L5b PR M, kontrakt §3). Två delar i
 * flikar, sparstatus, «Tillbaka till Bygg direkt» och «Bekräfta och bygg».
 *
 * Valen bor i Byggval-storen och speglas av `usePreparation`; komposerns text
 * blir underlagets `prompt` och skalets palett dess `theme`. Att öppna «Förbered»
 * anropar ingen modell. Fri texts skissknapp är däremot en uttrycklig fråga till Alina.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Check, Loader2 } from "lucide-react";
import type { SourceContact } from "@/components/projects/BusinessFactsSection";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fillChatInput } from "@/lib/builder/fill-chat-input";
import {
  clearPreparationStartRefusal,
  clearPreparationStarting,
  closePreparationSession,
  getPreparationSession,
  markPreparationStarting,
  reportPreparationStartRefusal,
  setPreparationAlinaShown,
  usePreparationSession,
} from "@/lib/builder/preparation/preparation-session";
import { readProjectChatId } from "@/lib/builder/preparation/project-chat";
import { PREPARATION_PROMPT_MAX_CHARS } from "@/lib/builder/preparation/schema";
import { usePreparation, type PreparationController } from "@/lib/builder/preparation/use-preparation";
import { normalizeDesignTheme, type DesignTheme } from "@/lib/builder/theme-presets";
import { getWelcomeComposerSnapshot, useWelcomeComposer } from "@/lib/builder/welcome-composer-bridge";
import { PrepAlinaColumn, SketchStyle, sketchPageCountNote } from "./PrepAlinaColumn";
import { PrepSketchEditor } from "./PrepSketchEditor";
import { initialSketch, sketchPalette } from "@/lib/builder/preparation/sketch-sections";
import { sketchBuildReadiness } from "@/lib/alina-library/sketch/sequence";
import type { SketchPart } from "@/lib/alina-library/sketch/model";
import { PrepSourcePhotos } from "./PrepSourcePhotos";
import { sketchAddresses } from "@/lib/builder/preparation/sketch-addresses";
import { formatAddressLine } from "@/lib/projects/business-facts-schema";
import type { SourcePhotoOffer } from "@/lib/alina-library/contract";
import { PrepCompanyPart } from "./PrepCompanyPart";
import { PrepConfirmBar } from "./PrepConfirmBar";
import { PrepFunctionsPart } from "./PrepFunctionsPart";

/** A start that never left the page (no unmount) frees the panel again after this long. */
const STARTING_FALLBACK_MS = 15_000;

/** The palette as the basis keeps it: a preset, or none («Auto» and own colours). */
function presetOf(theme: DesignTheme | undefined): string | null {
  return !theme || theme === "off" || theme === "custom" ? null : theme;
}

function SaveStatus({ controller }: { controller: PreparationController }) {
  const { status, dirty, revision } = controller;
  const text =
    status === "loading" ? "Läser in…"
      : status === "saving" ? "Sparar…"
        : status === "stale" ? "Ändrat i en annan flik"
          : status === "error" ? "Inte sparat"
            : dirty ? "Ändrat"
              : revision !== null ? "Sparat"
                : "";
  return (
    <p role="status" aria-live="polite" className="text-muted-foreground inline-flex min-h-4 items-center gap-1 text-xs">
      {status === "saving" || status === "loading" ? <Loader2 className="size-3 animate-spin" aria-hidden="true" /> : null}
      {text === "Sparat" ? <Check className="size-3" aria-hidden="true" /> : null}
      {text}
    </p>
  );
}

export interface PreparationPanelProps {
  freeform?: boolean;
  /** `null` while the builder is still creating the project after the sign-in. */
  projectId: string | null;
  designTheme?: DesignTheme;
  onDesignThemeChange?: (theme: DesignTheme) => void;
  themeLocked?: boolean;
}

export function PreparationPanel({ projectId, designTheme, onDesignThemeChange, themeLocked = false, freeform = false }: PreparationPanelProps) {
  const session = usePreparationSession();
  const welcome = useWelcomeComposer();
  const controller = usePreparation({
    projectId,
    // Nothing is read or saved once the start is handed over.
    enabled: Boolean(projectId) && !session.starting,
    resumeSaveId: session.resumeSaveId,
  });
  const [tab, setTab] = useState(freeform ? "company" : "functions");
  const [asking, setAsking] = useState(false);
  const askPartRef = useRef<((part: SketchPart) => void) | null>(null);
  const [contact, setContact] = useState<{ projectId: string; value: SourceContact } | null>(null);
  const [omitted, setOmitted] = useState<string | null>(null);
  const [offers, setOffers] = useState<{ projectId: string; pages: SourcePhotoOffer[] } | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [pendingPhotos, setPendingPhotos] = useState(false);
  // Review F-A: nothing in the panel changes while the confirmation runs, so
  // the confirmed revision is the basis the customer saw when clicking. N1:
  // the panel cannot be left then either; the confirmation is a short wait.
  const [confirming, setConfirming] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // N1: a confirmation that answers after the panel closed, unmounted or
  // changed project starts nothing (the confirmation itself stays, it is free).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const loaded = controller.revision !== null || controller.status === "idle";

  // A panel that mounts while «starting» came back without a chat: the start
  // ended (payment, sign-in, network) without the server's refusal.
  useEffect(() => {
    if (getPreparationSession().starting) clearPreparationStarting();
  }, []);
  useEffect(() => {
    if (!session.starting) return;
    const timer = setTimeout(clearPreparationStarting, STARTING_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [session.starting]);

  // No scroll: the panel is taller than the card, and a scrolled focus hid the card's top padding under the heading.
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  // The composer's text is the basis's prompt. Not on open (opening saves
  // nothing), only when the customer writes while the panel is open; text
  // written before opening goes in with the first question to Alina or the
  // confirmation (`syncBeforeConfirm`, pilot 2 F3).
  const { basis, update } = controller;
  const tooLong = freeform && welcome.draft.trim().length > PREPARATION_PROMPT_MAX_CHARS;
  const draft = tooLong ? "" : welcome.draft.trim();
  const firstDraftRef = useRef<string | null>(draft);
  useEffect(() => {
    if (firstDraftRef.current === draft) return;
    firstDraftRef.current = null;
    if (draft && draft !== basis.prompt) update({ prompt: draft });
  }, [basis.prompt, draft, update]);

  // A saved prompt comes back to an empty composer (the return after the sign-in, a reload).
  const promptFilledRef = useRef(false);
  useEffect(() => {
    if (promptFilledRef.current || !loaded || !basis.prompt) return;
    promptFilledRef.current = true;
    if (!draft) fillChatInput(basis.prompt);
  }, [basis.prompt, draft, loaded]);

  // The palette: the saved one comes back to the shell, and the customer's change is saved.
  const savedPreset = basis.theme.designThemePreset;
  const themeRestoredRef = useRef(false);
  useEffect(() => {
    if (themeRestoredRef.current || !loaded) return;
    themeRestoredRef.current = true;
    if (savedPreset && presetOf(designTheme) === null && designTheme !== "custom") {
      onDesignThemeChange?.(normalizeDesignTheme(savedPreset));
    }
  }, [designTheme, loaded, onDesignThemeChange, savedPreset]);
  const firstThemeRef = useRef<DesignTheme | undefined | null>(designTheme);
  useEffect(() => {
    if (firstThemeRef.current === designTheme) return;
    firstThemeRef.current = null;
    const preset = presetOf(designTheme);
    if (preset !== savedPreset) {
      const theme = { designThemePreset: preset, themeColors: null };
      const sketch = basis.sketch;
      update({ theme, ...(sketch && preset && { sketch: {
        ...sketch, tokens: { ...sketch.tokens, ...sketchPalette({ theme, choices: basis.choices }, sketch.tokens.mode) },
      } }) });
    }
  }, [basis.choices, basis.sketch, designTheme, savedPreset, update]);

  const syncBeforeConfirm = useCallback(() => {
    const patch: Parameters<PreparationController["update"]>[0] = {};
    if (draft && draft !== basis.prompt) patch.prompt = draft;
    const preset = presetOf(designTheme);
    if (preset !== basis.theme.designThemePreset) patch.theme = { designThemePreset: preset, themeColors: null };
    if (Object.keys(patch).length > 0) update(patch);
  }, [basis.prompt, basis.theme.designThemePreset, designTheme, draft, update]);

  const close = useCallback(async () => {
    await controller.saveNow();
    closePreparationSession();
  }, [controller]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || session.starting || confirming || photoBusy) return;
    // An open list, menu or dialog closes first.
    const target = event.target as HTMLElement | null;
    if (target?.closest('[role="listbox"],[role="menu"],[role="dialog"],[data-radix-popper-content-wrapper]')) return;
    event.preventDefault();
    void close();
  };

  const start = (revision: number) => {
    const begin = getWelcomeComposerSnapshot().startPrepared;
    const now = getPreparationSession();
    if (!begin || !mountedRef.current || !now.open || (now.projectId !== null && now.projectId !== projectId)) return;
    markPreparationStarting();
    begin({ preparation: { revision } });
  };

  // #2256: the confirmation refused an already started revision. Same state as
  // the start's refusal: a link to the build, nothing read again or started.
  const alreadyStarted = async ({ message, startedBy }: { message: string; startedBy: string | null }) => {
    const chatId = projectId ? await readProjectChatId(projectId) : null;
    const now = getPreparationSession();
    if (!mountedRef.current || !now.open) return;
    reportPreparationStartRefusal({
      reason: "preparation_already_started",
      message,
      startedBy,
      chatId,
      chatHref: chatId && projectId ? `/builder?${new URLSearchParams({ chatId, project: projectId }).toString()}` : null,
    });
  };

  // PR #2259 F2: from the click, in the same tick, Alina's changes are
  // proposals only; the column stops her answer when the lock reaches it.
  const { holdAlinaChanges } = controller;
  const onConfirmBusy = useCallback((busy: boolean) => {
    holdAlinaChanges(busy);
    setConfirming(busy);
  }, [holdAlinaChanges]);

  const stale = controller.status === "stale";
  const locked = session.starting || stale || confirming;
  const addresses = sketchAddresses(basis.sketch);
  const savedAddress = controller.facts?.business?.contact.address;
  const addressKey = JSON.stringify([projectId, addresses, controller.facts?.lastSetAt]);
  const pendingAddress = addresses.length > 0 && !savedAddress && omitted !== addressKey;
  function reviewCompany() {
    setTab("company");
    requestAnimationFrame(() => rootRef.current?.querySelector("#prep-company-facts")?.scrollIntoView?.({ block: "start" }));
  }
  // L5c PR N: Alina's column, only for an account the server says can ask her (no request to her on open).
  const alinaShown = Boolean(projectId) && controller.alinaAvailable;
  useEffect(() => {
    setPreparationAlinaShown(alinaShown);
    return () => setPreparationAlinaShown(false);
  }, [alinaShown]);

  const pendingSketch = controller.proposals.some((proposal) => "sketch" in proposal.patch);
  const sketchNotice = session.starting ? null
    : tooLong ? "Korta beskrivningen till högst 20 000 tecken för att spara och bygga."
    : freeform && controller.status === "loading" ? "Hämtar projektet…"
    : freeform && !alinaShown && !basis.sketch ? "Alina är inte tillgänglig här just nu. Du kan gå tillbaka och bygga direkt."
    : asking || (alinaShown && session.sketchRequested) ? "Alina arbetar med ditt förslag…"
    : pendingSketch
      ? "Tillämpa eller avfärda skissförslaget ovan innan du bygger."
    : freeform && !basis.sketch ? "Tillämpa en skiss först eller gå tillbaka till Bygg direkt."
    : basis.sketch && !sketchBuildReadiness(basis.sketch).ready ? sketchBuildReadiness(basis.sketch).reason
    : pendingAddress ? "Granska adressen från skissen eller välj att fortsätta utan den."
    : null;

  const settings = projectId ? (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="h-auto w-full flex-wrap">
        <TabsTrigger value="functions">Funktioner och utseende</TabsTrigger>
        <TabsTrigger value="company">Om företaget</TabsTrigger>
      </TabsList>
      <TabsContent value="functions" className="pt-3">
        {/* A disabled fieldset also locks the controls the parts do not own (Fler byggval, company facts). */}
        <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
          <PrepFunctionsPart
            active={!session.starting}
            description={welcome.draft}
            designTheme={designTheme}
            onDesignThemeChange={onDesignThemeChange}
            themeLocked={themeLocked}
            disabled={locked}
          />
        </fieldset>
      </TabsContent>
      <TabsContent value="company" className="pt-3">
        <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
          <PrepCompanyPart key={projectId} projectId={projectId} controller={controller} disabled={locked}
            sourceContact={contact?.projectId === projectId ? contact.value : undefined} />
        </fieldset>
      </TabsContent>
    </Tabs>
  ) : null;

  const canvas = basis.sketch ? (
    <div className="mb-4" hidden={pendingSketch}>
      <PrepSketchEditor key={projectId} basis={basis} sketch={basis.sketch} business={controller.facts?.business} locked={locked || asking || pendingSketch}
        onChange={(sketch) => update({ sketch })}
        onAsk={alinaShown ? (part) => askPartRef.current?.(part) : undefined} />
      <SketchStyle tokens={basis.sketch.tokens} />
      <p className="text-xs">{sketchPageCountNote(basis.sketch, basis.choices.pageCount)}</p>
    </div>
  ) : loaded && !asking && !pendingSketch && !(alinaShown && session.sketchRequested) ? (
    <div className="flex min-h-44 flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-muted/20 p-5 text-center">
      <h3 className="font-medium">Här tar din skiss form</h3>
      <p className="text-muted-foreground max-w-sm text-sm">
        {alinaShown ? "Beskriv företaget för Alina, eller börja med en egen sektion." : "Börja med en sektion och lägg till det du behöver."}
      </p>
      <Button type="button" size="sm" variant="outline" disabled={locked}
        onClick={() => {
          const preset = presetOf(designTheme);
          const theme = preset && preset !== savedPreset ? { designThemePreset: preset, themeColors: null } : basis.theme;
          update({ theme, sketch: initialSketch({ theme, choices: basis.choices }) });
        }}>Skissa själv</Button>
    </div>
  ) : null;
  const workspace = (
    <div className="min-w-0">
      {canvas}
      {asking && !basis.sketch && !pendingSketch && (
        <div aria-hidden className="space-y-4 rounded-xl border border-border/70 bg-background/50 p-5 motion-safe:animate-pulse">
          <div className="flex items-center justify-between"><div className="h-4 w-16 rounded bg-muted" />
            <div className="h-2 w-32 rounded bg-muted" /></div>
          <div className="flex min-h-40 flex-col justify-end gap-3 rounded-lg bg-linear-to-br from-brand-teal/10 to-brand-blue/15 p-5">
            <div className="h-5 w-3/4 rounded bg-muted-foreground/30" /><div className="h-3 w-1/2 rounded bg-muted-foreground/20" />
          </div>
          <div className="grid grid-cols-3 gap-3">{[1, 2, 3].map((n) => <div key={n} className="h-16 rounded-lg bg-muted" />)}</div>
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-labelledby="prep-panel-title"
      onKeyDown={onKeyDown}
      className="min-w-0 w-full text-left outline-none"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="prep-panel-title" className="text-foreground text-lg font-semibold tracking-tight">
            {freeform ? "Din skiss med Alina" : "Förbered bygget"}
          </h2>
          <SaveStatus controller={controller} />
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => void close()} disabled={session.starting || confirming || photoBusy}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          Tillbaka till Bygg direkt
        </Button>
      </div>

      {stale ? (
        <div role="alert" className="mb-3 space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">
          <p className="text-xs leading-relaxed text-amber-100">
            Underlaget ändrades i en annan flik. Välj vilket som ska gälla.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="xs" variant="outline" onClick={() => controller.resolveStale("server")}>
              Använd den andra flikens
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={() => controller.resolveStale("mine")}>
              Behåll mina val
            </Button>
          </div>
        </div>
      ) : null}
      {controller.status === "error" && controller.error ? (
        <p role="alert" className="mb-3 text-xs leading-relaxed text-rose-300">{controller.error}</p>
      ) : null}

      {projectId ? (
        <>
          {alinaShown ? (
            // Outside the tabs so switching between them never cuts off the conversation.
            <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
              <PrepAlinaColumn
                askPartRef={askPartRef}
                autoRequest={freeform}
                sketchText={draft}
                onRunningChange={setAsking}
                key={projectId}
                projectId={projectId}
                controller={controller}
                disabled={locked || tooLong}
                lockReason={stale ? "stale" : locked ? "confirm" : null}
                syncBeforeAsk={syncBeforeConfirm}
                onSourcePhotos={(offer) => setOffers((prev) => ({
                  projectId,
                  pages: [offer, ...(prev?.projectId === projectId ? prev.pages.filter((p) => p.pageUrl !== offer.pageUrl) : [])].slice(0, 4),
                }))}
                onReviewContact={(value) => {
                  setContact({ projectId, value });
                  reviewCompany();
                }}
              >
                {workspace}
              </PrepAlinaColumn>
            </fieldset>
          ) : workspace}
          <PrepSourcePhotos
            key={projectId}
            projectId={projectId}
            offers={offers?.projectId === projectId ? offers.pages : []}
            selected={controller.basis.sourcePhotos ?? []}
            disabled={locked}
            onChange={(sourcePhotos) => controller.update({ sourcePhotos })}
            onBusyChange={setPhotoBusy}
            onPendingChange={setPendingPhotos}
          />
          {addresses.length > 0 && (
            <div className="mt-4 space-y-2 rounded-lg border p-3 text-xs">
              {savedAddress ? (
                <p>Adressen som används i bygget är {formatAddressLine(savedAddress)}. Du kan ändra den under Om företaget.</p>
              ) : (
                <>
                  <p>{pendingAddress
                    ? `Skissen nämner ${addresses.map(formatAddressLine).join(" och ")}. Kontrollera och spara besöksadressen under Om företaget eller välj bort den.`
                    : "Du har valt att bygga utan adress från skissen."}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={locked}
                      onClick={() => { setOmitted(null); reviewCompany(); }}>
                      Granska adress
                    </Button>
                    {pendingAddress && (
                      <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => setOmitted(addressKey)}>
                        Fortsätt utan adress
                      </Button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
          <div className="mt-5 border-t border-border/60 pt-4">{settings}</div>
          <PrepConfirmBar
            sketchNotice={sketchNotice}
            pendingAddress={pendingAddress}
            pendingPhotos={pendingPhotos || photoBusy}
            controller={controller}
            canStart={Boolean(welcome.startPrepared)}
            onBusyChange={onConfirmBusy}
            onAlreadyStarted={alreadyStarted}
            syncBeforeConfirm={syncBeforeConfirm}
            onStart={start}
            refusal={session.refusal}
            onRefusalSeen={clearPreparationStartRefusal}
            starting={session.starting}
            tierLabel={welcome.tierLabel ?? null}
          />
        </>
      ) : (
        <p className="text-muted-foreground inline-flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          Projektet skapas…
        </p>
      )}
    </div>
  );
}
