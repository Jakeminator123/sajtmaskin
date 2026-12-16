"use client";

/**
 * Alina i förberedelsen (L5c PR N, kontrakt §4): kunden frågar, Alina svarar
 * med text och förslagskort. Hon ändrar aldrig något själv:
 *
 * - Hennes kort blir förslag under kraven (`suggestions`); en punkt blir krav
 *   först när kunden klickar «Lägg till». Ett kort från en äldre revision, eller
 *   som servern avvisar, blir ett förslag här som kunden tillämpar eller avfärdar.
 * - En skissändring når bygget, så den blir alltid ett förslag här, också
 *   funktioner och hårda kopplingar, och tillämpas bara med kundens klick.
 * - Svarar hon inte (503, fel i strömmen, nätet) säger kolumnen det och allt
 *   annat i panelen fungerar vidare. Ingen röst, ingen polling.
 *
 * Det som följer med till bygget är kraven och valen, aldrig samtalet.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Check, Loader2, Send, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AlinaFace } from "@/components/alina-library/lab-bits";
import { SketchSite } from "@/components/alina-library/SketchSite";
import { askAboutPartPrefix } from "@/components/alina-library/lab-text";
import {
  createLibraryTransport,
  LibraryStreamError,
  type LibraryTransport,
} from "@/components/alina-library/library-stream";
import { LIBRARY_LIMITS, type LibraryChatEvent, type LibraryItemRef, type LibraryProposal, type SourcePhotoOffer } from "@/lib/alina-library/contract";
import {
  SKETCH_EFFECTS,
  SKETCH_PART_KIND_LABEL,
  type LibrarySketch,
  type SketchEffectState,
  type SketchPart,
} from "@/lib/alina-library/sketch/model";
import { MAX_PAGE_COUNT_CHOICE } from "@/lib/builder/init-build-choices";
import type {
  PreparationAlinaProposal,
  PreparationController,
  PreparationSaveOutcome,
} from "@/lib/builder/preparation/use-preparation";
import type { PreparationBasisV1 } from "@/lib/builder/preparation/types";
import { GALLERY_ID, offerGallery } from "@/lib/builder/preparation/sketch-content";
import { takeSketchRequest } from "@/lib/builder/preparation/preparation-session";
import { sketchQuestion } from "@/lib/builder/preparation/sketch-question";
import { suggestSectionBlocks } from "@/lib/builder/preparation/sketch-sections";
import type { SourceContact } from "@/components/projects/BusinessFactsSection";

export const ALINA_UNAVAILABLE_TEXT = "Alina svarar inte just nu. Du kan bygga från det som är sparat.";
const SIGNED_OUT_TEXT = "Logga in igen för att fråga Alina.";
const NOT_HERE_TEXT = "Alina är inte tillgänglig här just nu. Du kan bygga från det som är sparat.";
const STALE_STOPPED_TEXT =
  "Frågan avbröts eftersom underlaget ändrades i en annan flik. Välj vilket underlag som ska gälla och fråga sedan igen.";
/** The hook's own text for a save that failed (`use-preparation.ts`). */
const SAVE_FAILED_TEXT = "Underlaget kunde inte sparas.";

/** The schema's limits for Alina's suggestions (`schema.ts`). */
const SUGGESTION_MAX_ITEMS = 30;
const SUGGESTION_ID_MAX = 100;
const SUGGESTION_TEXT_MAX = 300;

type Suggestions = PreparationBasisV1["suggestions"];

export function preparationAlinaEndpoint(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/preparation/alina`;
}

/** One card as a suggestion under the requirements: its title and where it would go. */
export function suggestionFromCard(card: LibraryProposal): Suggestions[number] {
  const text = card.placement ? `${card.title} (${card.placement})` : card.title;
  return { id: `alina:${card.id}`.slice(0, SUGGESTION_ID_MAX), text: text.slice(0, SUGGESTION_TEXT_MAX), by: "alina" };
}

/** The current suggestions plus the cards not already among them, the newest kept within the limit. */
export function mergeCardSuggestions(current: Suggestions, cards: readonly LibraryProposal[]): Suggestions {
  const known = new Set(current.map((item) => item.id));
  const added = cards.map(suggestionFromCard).filter((item) => {
    if (known.has(item.id)) return false;
    known.add(item.id);
    return true;
  });
  return [...current, ...added].slice(-SUGGESTION_MAX_ITEMS);
}

function sourceText(source: LibraryItemRef): string {
  return `${source.registry}/${source.name}`;
}

function effectLabel(effect: SketchEffectState): string {
  return SKETCH_EFFECTS[effect.id]?.label ?? effect.id;
}

const TOKEN_LABEL: Record<string, string> = {
  mode: "läge",
  primary: "huvudfärg",
  accent: "accentfärg",
  background: "bakgrund",
  radius: "rundning",
  fontHeading: "rubriktypsnitt",
  fontBody: "brödtextens typsnitt",
  density: "luft",
  motion: "rörelse",
};

/** Show the design choices themselves before there is an older sketch to compare with. */
export function SketchStyle({ tokens }: { tokens: LibrarySketch["tokens"] }) {
  const motion = { off: "utan rörelser", minimal: "diskreta rörelser", moderate: "måttliga rörelser", lively: "livliga rörelser" };
  const density = { compact: "kompakt", regular: "normal", airy: "luftig" };
  const corners = { none: "raka", sm: "lätt rundade", md: "rundade", lg: "väl rundade", xl: "mycket rundade" };
  const style = [
    tokens.mode === "dark" ? "Mörkt läge" : "Ljust läge",
    tokens.density && `${density[tokens.density]} layout`,
    tokens.radius && `${corners[tokens.radius]} hörn`,
    motion[tokens.motion],
  ].filter(Boolean);
  return (
    <div className="space-y-1.5 border-t pt-2 text-xs">
      <p className="font-medium">Stilförslag</p>
      <p>{style.join(" · ")}</p>
      {(tokens.fontHeading || tokens.fontBody) && (
        <p>{[tokens.fontHeading && `Rubriker i ${tokens.fontHeading}`, tokens.fontBody && `Brödtext i ${tokens.fontBody}`]
          .filter(Boolean).join(" · ")}</p>
      )}
      <div className="flex flex-wrap gap-3">
        {(["primary", "accent", "background"] as const).map((key) => tokens[key] && (
          <span key={key} className="inline-flex min-w-0 items-center gap-1.5">
            <span aria-hidden="true" className="size-4 shrink-0 rounded-full border" style={{ backgroundColor: tokens[key] }} />
            <span className="break-all">{TOKEN_LABEL[key]} {tokens[key]}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** The token keys whose value differs, said as «huvudfärg #123456». */
function tokenChanges(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys
    .filter((key) => (before[key] ?? null) !== (after[key] ?? null))
    .map((key) => `${TOKEN_LABEL[key] ?? key} ${after[key] ?? "som sajten"}`);
}

/** What changes on a part that is already on the sketch: everything that reaches the build. */
function partChanges(before: SketchPart, after: SketchPart): string[] {
  const name = after.title;
  const lines: string[] = [];
  if (before.title !== after.title) lines.push(`Byter namn: ${before.title} blir ${after.title}`);
  if (before.route !== after.route || before.parentId !== after.parentId) lines.push(`Flyttar: ${name}`);
  // The plan part reaches the build instruction (`sketch/compile.ts`), so it is said too (PR #2259 N2).
  if ((before.slot ?? null) !== (after.slot ?? null)) {
    lines.push(after.slot ? `Ändrar platsen i planen för ${name}` : `${name} hör inte längre till någon del av planen`);
  }
  if (before.kind !== after.kind || before.capabilityId !== after.capabilityId || before.hard !== after.hard) {
    lines.push(after.hard
      ? `Ändrar ${name} till en koppling (kräver ett eget konto och kopplas i ett senare steg)`
      : `Ändrar vad ${name} är: ${SKETCH_PART_KIND_LABEL[after.kind].toLowerCase()}`);
  }
  if ((before.note ?? null) !== (after.note ?? null)) {
    lines.push(after.note ? `Anteckning på ${name}: «${after.note}»` : `Tar bort anteckningen på ${name}`);
  }
  const beforeSource = before.source ? sourceText(before.source) : null;
  const afterSource = after.source ? sourceText(after.source) : null;
  if (beforeSource !== afterSource) {
    lines.push(afterSource ? `Ny källa för ${name}: ${afterSource}` : `Tar bort källan för ${name}`);
  }
  const tokens = tokenChanges(before.tokens, after.tokens);
  if (tokens.length > 0) lines.push(`Ändrar utseendet på ${name}: ${tokens.join(", ")}`);
  const oldEffects = new Map(before.effects.map((effect) => [effect.id, effect]));
  const newIds = new Set(after.effects.map((effect) => effect.id));
  for (const effect of after.effects) {
    const old = oldEffects.get(effect.id);
    if (!old) lines.push(`Ny effekt på ${name}: ${effectLabel(effect)}${effect.enabled ? "" : " (avslagen)"}`);
    else if (old.enabled !== effect.enabled) lines.push(`${effect.enabled ? "Slår på" : "Slår av"} effekten ${effectLabel(effect)} på ${name}`);
    else if (old.level !== effect.level) lines.push(`Ändrar styrkan på effekten ${effectLabel(effect)} på ${name}`);
  }
  for (const effect of before.effects) {
    if (!newIds.has(effect.id)) lines.push(`Tar bort effekten ${effectLabel(effect)} från ${name}`);
  }
  return lines;
}

/** A new part, with what it carries to the build (its note, source and effects). */
function newPartLines(part: SketchPart): string[] {
  const head = part.kind === "capability"
    ? part.hard
      ? `Ny koppling: ${part.title} (kräver ett eget konto och kopplas i ett senare steg)`
      : `Ny funktion: ${part.title}`
    : `Ny ${SKETCH_PART_KIND_LABEL[part.kind].toLowerCase()}: ${part.title}`;
  return [
    head,
    ...(part.source ? [`Källa för ${part.title}: ${sourceText(part.source)}`] : []),
    ...(part.effects.length > 0 ? [`Effekter på ${part.title}: ${part.effects.map(effectLabel).join(", ")}`] : []),
    ...(part.note ? [`Anteckning på ${part.title}: «${part.note}»`] : []),
  ];
}

/**
 * What a sketch proposal would change, in lines the customer can read before
 * deciding: added and removed parts and pages, and on the parts already there
 * every change that reaches the build (notes, sources, tokens, effects).
 * Functions and connections are said as such.
 */
export function describeSketchChange(current: LibrarySketch | null, next: LibrarySketch | null): string[] {
  if (!next) return ["Tar bort skissen."];
  const lines: string[] = [];
  const oldRoutes = new Set((current?.routes ?? []).map((route) => route.path));
  const newRoutes = new Set(next.routes.map((route) => route.path));
  for (const route of next.routes) if (!oldRoutes.has(route.path)) lines.push(`Ny sida: ${route.title} (${route.path})`);
  const goneRoutes = (current?.routes ?? []).filter((route) => !newRoutes.has(route.path));
  if (goneRoutes.length > 0) lines.push(`Tar bort sidan: ${goneRoutes.map((route) => route.title).join(", ")}`);

  const before = new Map((current?.parts ?? []).map((part) => [part.id, part]));
  for (const part of next.parts) {
    const old = before.get(part.id);
    lines.push(...(old ? partChanges(old, part) : newPartLines(part)));
  }
  const kept = new Set(next.parts.map((part) => part.id));
  const removed = [...before.values()].filter((part) => !kept.has(part.id));
  if (removed.length > 0) lines.push(`Tar bort: ${removed.map((part) => part.title).join(", ")}`);

  if (current) {
    const tokens = tokenChanges(
      current.tokens as unknown as Record<string, unknown>,
      next.tokens as unknown as Record<string, unknown>,
    );
    if (tokens.length > 0) lines.push(`Ändrar sajtens utseende: ${tokens.join(", ")}`);
  }
  // Only the order changed (or nothing the customer reads): said so, never an empty card.
  if (lines.length === 0) lines.push("Ändrar ordningen på delar som redan finns på skissen.");
  return lines;
}

const pagesText = (count: number) => (count === 1 ? "1 sida" : `${count} sidor`);

/**
 * The sketch's page count goes before Byggval's at the start (`sketch-build-plan.ts`):
 * said on the card when the first build would make another number of pages than chosen.
 */
export function sketchPageCountNote(sketch: LibrarySketch | null, chosen: number): string | null {
  if (!sketch || chosen < 1) return null;
  const built = Math.min(sketch.routes.length, MAX_PAGE_COUNT_CHOICE);
  if (built === chosen) return null;
  return `Med skissen blir första bygget ${pagesText(built)}; i Byggval valde du ${pagesText(chosen)}. Skissen gäller före Byggval.`;
}

function proposalLines(proposal: PreparationAlinaProposal, basis: PreparationBasisV1): { title: string; lines: string[] } {
  if ("sketch" in proposal.patch) {
    const next = proposal.patch.sketch ?? null;
    const pages = sketchPageCountNote(next, basis.choices.pageCount);
    return { title: "Ändring på skissen", lines: [...describeSketchChange(basis.sketch, next), ...(pages ? [pages] : [])] };
  }
  const known = new Set(basis.suggestions.map((item) => item.id));
  const fresh = (proposal.patch.suggestions ?? []).filter((item) => !known.has(item.id));
  return {
    title: "Förslag till kraven",
    lines: fresh.length > 0 ? fresh.map((item) => item.text) : ["Inga nya förslag utöver dem du redan har."],
  };
}

type Turn = {
  contact?: SourceContact;
  id: string;
  question: string;
  answer: string | null;
  approvalUrl?: string;
  cards: LibraryProposal[];
  /** `failed`: Alina did not answer; the text says what the customer can do. */
  state: "running" | "done" | "failed" | "stopped";
  notice: string | null;
};

let turnCounter = 0;

function failureText(error: unknown): string {
  if (error instanceof LibraryStreamError) {
    if (error.status === 401 || error.status === 403) return SIGNED_OUT_TEXT;
    if (error.status === 404) return NOT_HERE_TEXT;
    // The day caps come with their own words (a finished Swedish answer).
    if (error.status === 429) return error.message;
  }
  return ALINA_UNAVAILABLE_TEXT;
}

export type PrepAlinaController = Pick<
  PreparationController,
  "basis" | "proposals" | "saveNow" | "submitAlinaChange" | "proposeAlinaChange" | "applyProposal" | "dismissProposal"
> & Partial<Pick<PreparationController, "facts">>;

export interface PrepAlinaColumnProps {
  children?: ReactNode;
  askPartRef?: React.RefObject<((part: SketchPart) => void) | null>;
  autoRequest?: boolean;
  /** Present only in the free-text sketch flow. */
  sketchText?: string;
  onRunningChange?: (running: boolean) => void;
  onReviewContact?: (value: SourceContact) => void;
  onSourcePhotos?: (offer: SourcePhotoOffer) => void;
  projectId: string;
  controller: PrepAlinaController;
  disabled?: boolean;
  /**
   * Why the column is locked, for the text of an answer it stopped (PR #2259 N1):
   * `confirm` the confirmation or the start, `stale` another tab changed the basis.
   */
  lockReason?: "confirm" | "stale" | null;
  /**
   * Puts what the customer wrote outside the column (the composer's text) into
   * the basis before the question saves it: Alina reads the project from the
   * server's draft only, and the composer's text otherwise reaches the draft
   * first at the confirmation (pilot 2 F3, 2026-12-14).
   */
  syncBeforeAsk?: () => void;
  /** Tests and the browser check inject a canned transport; the default is the project's route. */
  transport?: LibraryTransport;
}

export function PrepAlinaColumn({
  children,
  askPartRef,
  autoRequest = true,
  projectId,
  sketchText,
  onRunningChange,
  onReviewContact,
  onSourcePhotos,
  controller,
  disabled = false,
  lockReason = null,
  syncBeforeAsk,
  transport,
}: PrepAlinaColumnProps) {
  const inputId = useId();
  const [text, setText] = useState("");
  useEffect(() => {
    if (!askPartRef) return;
    askPartRef.current = (part) => {
      setText((draft) => askAboutPartPrefix(part.title, part.id) + draft);
      document.getElementById(inputId)?.focus();
    };
    return () => { askPartRef.current = null; };
  }, [askPartRef, inputId]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const latestState = turns.at(-1)?.state;
  const conversation = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const log = conversation.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [turns.length, latestState]);
  const [running, setRunning] = useState(false);
  const sessionRef = useRef<string | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  // The latest controller, read after awaits (the suggestions a card is merged into).
  const controllerRef = useRef(controller);
  useEffect(() => {
    controllerRef.current = controller;
  }, [controller]);
  const syncRef = useRef(syncBeforeAsk);
  useEffect(() => {
    syncRef.current = syncBeforeAsk;
  }, [syncBeforeAsk]);

  const chat = useMemo(
    () => transport ?? createLibraryTransport({ endpoint: preparationAlinaEndpoint(projectId), authMessage: SIGNED_OUT_TEXT }),
    [projectId, transport],
  );

  // A running answer stops with the column. (The panel keys the column by project:
  // another project is another conversation.)
  useEffect(() => () => abortRef.current?.abort(), []);
  // PR #2259 F2: the confirmation or the start locks the column, and her answer
  // stops there; nothing she sends after it reaches the basis.
  const lockedRef = useRef<{ locked: boolean; reason: "confirm" | "stale" | null }>({ locked: disabled, reason: lockReason });
  useEffect(() => {
    lockedRef.current = { locked: disabled, reason: lockReason };
    if (disabled) abortRef.current?.abort();
  }, [disabled, lockReason]);

  const patchTurn = useCallback((id: string, patch: Partial<Turn> | ((turn: Turn) => Partial<Turn>)) => {
    setTurns((all) => all.map((turn) => (turn.id === id ? { ...turn, ...(typeof patch === "function" ? patch(turn) : patch) } : turn)));
  }, []);

  const onEvent = useCallback((turnId: string, event: LibraryChatEvent): "done" | "failed" | null => {
    switch (event.type) {
      case "session":
        sessionRef.current = event.session ?? undefined;
        return null;
      case "answer":
        patchTurn(turnId, { answer: event.text });
        return null;
      case "source_approval":
        patchTurn(turnId, { approvalUrl: event.url });
        return null;
      case "source_photos":
        onSourcePhotos?.({ pageUrl: event.pageUrl, photos: event.photos });
        return null;
      case "source_contact":
        patchTurn(turnId, { contact: { host: event.host, email: event.email, phone: event.phone } });
        return null;
      case "proposals": {
        if (event.proposals.length === 0) return null;
        patchTurn(turnId, (turn) => ({ cards: [...turn.cards, ...event.proposals] }));
        const current = controllerRef.current;
        // Her own suggestions only; a stale or refused one waits here as a proposal.
        void current.submitAlinaChange({
          baseRevision: event.baseRevision ?? null,
          patch: { suggestions: mergeCardSuggestions(current.basis.suggestions, event.proposals) },
        });
        return null;
      }
      case "done":
        return "done";
      case "error":
        return "failed";
      default:
        // `round`; the route sends no trace or directive to the customer.
        return null;
    }
  }, [patchTurn, onSourcePhotos]);

  const stoppedText = useCallback(() => {
    const { locked, reason } = lockedRef.current;
    if (!locked) return "Frågan avbröts.";
    return reason === "stale"
      ? STALE_STOPPED_TEXT
      : "Frågan avbröts när underlaget bekräftades. Fråga igen om du vill.";
  }, []);

  // A new turn reads only the saved sketch. Resolve a pending change before asking for another.
  const pendingSketch = controller.proposals.some(({ patch }) => "sketch" in patch);
  const ask = useCallback(async (raw: string, keepDraft = false, label?: string) => {
    const question = raw.trim().slice(0, LIBRARY_LIMITS.maxQuestionChars);
    if (!question || pendingSketch || running || disabled || abortRef.current) return;
    turnCounter += 1;
    const turnId = `t${turnCounter}`;
    if (!keepDraft) setText("");
    setRunning(true);
    setTurns((all) => [...all, { id: turnId, question: label ?? question, answer: null, cards: [], state: "running", notice: null }]);
    const controller = new AbortController();
    abortRef.current = controller;
    // The customer's waiting change is saved first, the composer's text with it:
    // Alina reads the project from the server.
    // Not saved: she would read the old draft without it, so nothing is asked (and
    // nothing counts against her caps). The panel shows the save's own error too.
    syncRef.current?.();
    const saved = await controllerRef.current.saveNow()
      .catch((): PreparationSaveOutcome => ({ status: "error", message: SAVE_FAILED_TEXT }));
    if (saved.status !== "saved") {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
      patchTurn(turnId, saved.status === "stale"
        ? { state: "stopped", notice: STALE_STOPPED_TEXT }
        : { state: "failed", notice: saved.message });
      return;
    }
    if (controller.signal.aborted) {
      // Stopped or locked while the save ran: nothing is asked.
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
      patchTurn(turnId, { state: "stopped", notice: stoppedText() });
      return;
    }
    let outcome: "done" | "failed" | null = null;
    let notice: string | null = null;
    try {
      for (let attempt = 0; attempt < 2 && outcome === null; attempt += 1) {
        try {
          const request = { question, ...(sessionRef.current ? { session: sessionRef.current } : {}) };
          // Each sketch_apply emits the entire working sketch. Only offer the last completed one.
          let latest: Extract<LibraryChatEvent, { type: "sketch" }> | undefined;
          for await (const event of chat(request, controller.signal)) {
            if (controller.signal.aborted) break;
            if (event.type === "sketch") {
              latest = event;
              continue;
            }
            outcome = onEvent(turnId, event) ?? outcome;
            if (outcome === "done" && latest) {
              const current = controllerRef.current;
              current.proposeAlinaChange({
                baseRevision: latest.baseRevision ?? null,
                patch: { sketch: suggestSectionBlocks(latest.sketch, current.basis.sketch) },
              });
            }
            if (outcome) break;
          }
          break;
        } catch (error) {
          // A ticket that no longer holds: start a new conversation once, quietly.
          if (error instanceof LibraryStreamError && error.status === 409 && sessionRef.current && attempt === 0) {
            sessionRef.current = undefined;
            continue;
          }
          throw error;
        }
      }
      if (controller.signal.aborted) {
        patchTurn(turnId, { state: "stopped", notice: stoppedText() });
        return;
      }
      if (outcome !== "done") {
        // An answer that ends without its final signal also ends the conversation.
        sessionRef.current = undefined;
        notice = ALINA_UNAVAILABLE_TEXT;
      }
    } catch (error) {
      if (controller.signal.aborted) {
        patchTurn(turnId, { state: "stopped", notice: stoppedText() });
        return;
      }
      sessionRef.current = undefined;
      notice = failureText(error);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
    patchTurn(turnId, notice ? { state: "failed", notice } : { state: "done" });
  }, [chat, disabled, onEvent, patchTurn, pendingSketch, running, stoppedText]);

  useEffect(() => {
    onRunningChange?.(running);
    return () => onRunningChange?.(false);
  }, [onRunningChange, running]);

  const askForSketch = useCallback(() => {
    if (!sketchText) return;
    const { question, shortened } = sketchQuestion(sketchText);
    void ask(question, true, shortened
      ? "Gör en skiss utifrån min beskrivning. Alina får ett utdrag och de länkar som ryms. Hela texten sparas till bygget."
      : "Gör en skiss utifrån min beskrivning.");
  }, [ask, sketchText]);

  useEffect(() => {
    if (!autoRequest || !sketchText || disabled || running) return;
    // Do not spend the one click on Strict Mode's throwaway mount.
    let active = true;
    queueMicrotask(() => {
      if (active && !abortRef.current && takeSketchRequest(projectId) && !controllerRef.current.basis.sketch) askForSketch();
    });
    return () => { active = false; };
  }, [askForSketch, autoRequest, disabled, projectId, running, sketchText]);

  const stop = () => abortRef.current?.abort();

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void ask(text);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void ask(text);
    }
  };

  const { basis, proposals } = controller;

  return (
    <section aria-labelledby="prep-alina-title" className="grid min-w-0 items-start gap-4 @min-[54rem]:grid-cols-[minmax(0,1fr)_20rem]" data-testid="prep-alina-column">
      <div className="min-w-0 space-y-3">
        {proposals.length > 0 ? (
          <ul aria-label="Alinas förslag att ta ställning till" className="space-y-2">
            {proposals.map((proposal) => {
              const { title, lines } = proposalLines(proposal, basis);
              const gallery = offerGallery(proposal.patch.sketch, basis.choices);
              return (
                <li key={proposal.id} className="space-y-3 rounded-xl border border-brand-teal/30 bg-brand-teal/5 p-3">
                  <p className="text-foreground text-xs font-medium">{title}</p>
                  {proposal.patch.sketch && <SketchSite sketch={proposal.patch.sketch} photos={basis.sourcePhotos} business={controller.facts?.business}
                    galleryExcluded={basis.choices.excludedDossierIds?.includes(GALLERY_ID)} />}
                  <details open={!proposal.patch.sketch} className="text-muted-foreground text-xs">
                    <summary className="cursor-pointer font-medium text-foreground">Visa förslagets detaljer</summary>
                    <ul className="mt-2 list-disc space-y-1 pl-4">
                    {lines.map((line, index) => <li key={`${index}:${line}`} className="break-words">{line}</li>)}
                    </ul>
                  </details>
                  {proposal.patch.sketch && <SketchStyle tokens={proposal.patch.sketch.tokens} />}
                  {gallery ? (
                    <p className="text-xs">Skissen nämner ett galleri. Välj bildgalleri för att få öppningsbara bilder. Utan egna godkända bilder används märkta exempelbilder.</p>
                  ) : null}
                  <fieldset disabled={running} className="flex flex-wrap gap-2 pt-1">
                    {gallery ? (
                      <Button type="button" size="xs" disabled={disabled} onClick={() => controller.applyProposal(proposal.id, true)}>
                        Tillämpa med bildgalleri
                      </Button>
                    ) : null}
                    <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={() => controller.applyProposal(proposal.id)}>
                      <Check className="size-3" aria-hidden="true" />
                      {gallery ? "Tillämpa bara skissen" : "Tillämpa"}
                    </Button>
                    <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={() => controller.dismissProposal(proposal.id)}>
                      <X className="size-3" aria-hidden="true" />
                      Avfärda
                    </Button>
                  </fieldset>
                </li>
              );
            })}
          </ul>
        ) : null}

        {children}
      </div>
      <div className="min-w-0 space-y-3 rounded-xl border border-border/70 bg-background/60 p-4 @min-[54rem]:sticky @min-[54rem]:top-0">
        <div className="flex items-center gap-3">
          <AlinaFace size={38} />
          <div>
            <h3 id="prep-alina-title" className="text-foreground text-base font-semibold tracking-tight">
              {autoRequest && sketchText !== undefined ? "Skissa med Alina" : "Fråga Alina"}
            </h3>
            <p className="text-muted-foreground text-xs">Du godkänner varje ändring.</p>
          </div>
        </div>
        <p className="text-sm leading-relaxed text-foreground">
          {pendingSketch ? "Granska mitt förslag. När du har tillämpat det kan vi finslipa varje sektion."
            : basis.sketch ? "Klicka på Redigera i skissen eller berätta vad du vill ändra. Jag utgår från dina sparade val."
            : running ? "Jag läser ditt underlag och förbereder ett förslag."
            : "Vad ska dina besökare kunna göra på sidan? Berätta om verksamheten och vem du vill nå."}
        </p>
        {turns.length > 0 ? (
          <ol ref={conversation} aria-live="polite" className="max-h-[36dvh] space-y-3 overflow-y-auto pr-1">
            {turns.map((turn) => (
              <li key={turn.id} className="space-y-1.5">
                <p className="bg-muted/50 text-foreground ml-6 rounded-md px-2.5 py-1.5 text-sm break-words">{turn.question}</p>
                {turn.state === "running" && !turn.answer ? (
                  <p className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                    Alina tänker…
                  </p>
                ) : null}
                {turn.answer ? <p className="text-foreground text-sm leading-relaxed break-words whitespace-pre-line">{turn.answer}</p> : null}
                {turn.contact && onReviewContact && turn.state === "done" ? (
                  <div className="space-y-2 rounded-md border p-3 text-xs break-words">
                    <p>Kontaktförslag från {turn.contact.host} · {[turn.contact.email, turn.contact.phone].filter(Boolean).join(" · ")}</p>
                    <Button type="button" size="xs" variant="outline" disabled={disabled}
                      onClick={() => turn.contact && onReviewContact(turn.contact)}>
                      Granska under Om företaget
                    </Button>
                  </div>
                ) : null}
                {turn.approvalUrl && turn.state === "done" && turn === turns.at(-1) ? (
                  <div className="space-y-2 rounded-md border p-3 text-sm">
                    <p>Får Alina läsa den här sidan?</p>
                    <p className="text-muted-foreground break-all" dir="ltr">{turn.approvalUrl}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={disabled || running || pendingSketch}
                        onClick={() => void ask(`Läs sidan ${turn.approvalUrl}\nFortsätt med min förra fråga.`, true)}
                      >
                        Läs sidan
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={disabled || running}
                        onClick={() => patchTurn(turn.id, { approvalUrl: undefined })}
                      >
                        Hoppa över
                      </Button>
                    </div>
                  </div>
                ) : null}
                {turn.cards.length > 0 ? (
                  <>
                    <ul className="space-y-1">
                      {turn.cards.map((card) => (
                        <li key={card.id} className="border-border/60 rounded-md border px-2.5 py-1.5 text-xs">
                          <span className="text-foreground font-medium">{card.title}</span>
                          {card.placement ? <span className="text-muted-foreground"> · {card.placement}</span> : null}
                          <p className="text-muted-foreground mt-0.5 leading-relaxed">{card.why}</p>
                        </li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground text-xs">
                      Korten står som förslag under «Krav på sajten». Klicka «Lägg till» på dem du vill ha med.
                    </p>
                  </>
                ) : null}
                {turn.notice ? (
                  <p role={turn.state === "failed" ? "alert" : "status"} className={turn.state === "failed" ? "text-xs text-amber-200" : "text-muted-foreground text-xs"}>
                    {turn.notice}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null}

        {sketchText && !running && !basis.sketch && !proposals.some((proposal) => proposal.patch.sketch) && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={askForSketch}>
            {turns.length ? "Be om en ny skiss" : "Gör en skiss med Alina"}
          </Button>
        )}
        <form className="space-y-2" onSubmit={onSubmit}>
          {pendingSketch && <p className="text-muted-foreground text-xs">Tillämpa eller avfärda förslaget innan du frågar igen.</p>}
          <label htmlFor={inputId} className="sr-only">
            Din fråga till Alina
          </label>
          <Textarea
            id={inputId}
            value={text}
            rows={2}
            maxLength={LIBRARY_LIMITS.maxQuestionChars}
            placeholder={basis.sketch ? "Gör startsidan luftigare och lyft fram kontakt…" : "Berätta om företaget eller klistra in en webbadress…"}
            disabled={disabled}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            className="min-h-16 text-sm"
          />
          <div className="flex justify-end gap-2">
            {running ? (
              <Button type="button" size="sm" variant="outline" onClick={stop}>
                <Square className="size-3.5" aria-hidden="true" />
                Avbryt
              </Button>
            ) : null}
            <Button type="submit" size="sm" disabled={disabled || pendingSketch || running || !text.trim()}>
              {running ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <Send className="size-3.5" aria-hidden="true" />}
              Fråga Alina
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
