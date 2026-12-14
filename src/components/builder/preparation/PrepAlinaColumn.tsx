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
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Check, Loader2, Send, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  createLibraryTransport,
  LibraryStreamError,
  type LibraryTransport,
} from "@/components/alina-library/library-stream";
import { LIBRARY_LIMITS, type LibraryChatEvent, type LibraryProposal } from "@/lib/alina-library/contract";
import { SKETCH_PART_KIND_LABEL, type LibrarySketch } from "@/lib/alina-library/sketch/model";
import type { PreparationAlinaProposal, PreparationController } from "@/lib/builder/preparation/use-preparation";
import type { PreparationBasisV1 } from "@/lib/builder/preparation/types";

export const ALINA_UNAVAILABLE_TEXT = "Alina svarar inte just nu. Du kan bygga från det som är sparat.";
const SIGNED_OUT_TEXT = "Logga in igen för att fråga Alina.";
const NOT_HERE_TEXT = "Alina är inte tillgänglig här just nu. Du kan bygga från det som är sparat.";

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

/**
 * What a sketch proposal would change, in lines the customer can read before
 * deciding: every added part, and functions and connections said as such.
 */
export function describeSketchChange(current: LibrarySketch | null, next: LibrarySketch | null): string[] {
  if (!next) return ["Tar bort skissen."];
  const before = new Map((current?.parts ?? []).map((part) => [part.id, part]));
  const lines = next.parts.filter((part) => !before.has(part.id)).map((part) => {
    if (part.kind === "capability") {
      return part.hard
        ? `Ny koppling: ${part.title} (kräver ett eget konto och kopplas i ett senare steg)`
        : `Ny funktion: ${part.title}`;
    }
    return `Ny ${SKETCH_PART_KIND_LABEL[part.kind].toLowerCase()}: ${part.title}`;
  });
  const kept = new Set(next.parts.map((part) => part.id));
  const removed = [...before.values()].filter((part) => !kept.has(part.id));
  if (removed.length > 0) lines.push(`Tar bort: ${removed.map((part) => part.title).join(", ")}`);
  if (lines.length === 0) lines.push("Ändrar delar som redan finns på skissen.");
  return lines;
}

function proposalLines(proposal: PreparationAlinaProposal, basis: PreparationBasisV1): { title: string; lines: string[] } {
  if ("sketch" in proposal.patch) {
    return { title: "Ändring på skissen", lines: describeSketchChange(basis.sketch, proposal.patch.sketch ?? null) };
  }
  const known = new Set(basis.suggestions.map((item) => item.id));
  const fresh = (proposal.patch.suggestions ?? []).filter((item) => !known.has(item.id));
  return {
    title: "Förslag till kraven",
    lines: fresh.length > 0 ? fresh.map((item) => item.text) : ["Inga nya förslag utöver dem du redan har."],
  };
}

type Turn = {
  id: string;
  question: string;
  answer: string | null;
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
>;

export interface PrepAlinaColumnProps {
  projectId: string;
  controller: PrepAlinaController;
  disabled?: boolean;
  /** Tests and the browser check inject a canned transport; the default is the project's route. */
  transport?: LibraryTransport;
}

export function PrepAlinaColumn({ projectId, controller, disabled = false, transport }: PrepAlinaColumnProps) {
  const inputId = useId();
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [running, setRunning] = useState(false);
  const sessionRef = useRef<string | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  // The latest controller, read after awaits (the suggestions a card is merged into).
  const controllerRef = useRef(controller);
  useEffect(() => {
    controllerRef.current = controller;
  }, [controller]);

  const chat = useMemo(
    () => transport ?? createLibraryTransport({ endpoint: preparationAlinaEndpoint(projectId), authMessage: SIGNED_OUT_TEXT }),
    [projectId, transport],
  );

  // A running answer stops with the column. (The panel keys the column by project:
  // another project is another conversation.)
  useEffect(() => () => abortRef.current?.abort(), []);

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
      case "sketch":
        // The sketch reaches the build: never applied without the customer's click.
        controllerRef.current.proposeAlinaChange({ baseRevision: event.baseRevision ?? null, patch: { sketch: event.sketch } });
        return null;
      case "done":
        return "done";
      case "error":
        return "failed";
      default:
        // `round`; the route sends no trace or directive to the customer.
        return null;
    }
  }, [patchTurn]);

  const ask = useCallback(async (raw: string) => {
    const question = raw.trim().slice(0, LIBRARY_LIMITS.maxQuestionChars);
    if (!question || running || disabled) return;
    turnCounter += 1;
    const turnId = `t${turnCounter}`;
    setText("");
    setRunning(true);
    setTurns((all) => [...all, { id: turnId, question, answer: null, cards: [], state: "running", notice: null }]);
    const controller = new AbortController();
    abortRef.current = controller;
    // The customer's waiting change is saved first: Alina reads the project from the server.
    await controllerRef.current.saveNow().catch(() => undefined);
    let outcome: "done" | "failed" | null = null;
    let notice: string | null = null;
    try {
      for (let attempt = 0; attempt < 2 && outcome === null; attempt += 1) {
        try {
          const request = { question, ...(sessionRef.current ? { session: sessionRef.current } : {}) };
          for await (const event of chat(request, controller.signal)) {
            if (controller.signal.aborted) break;
            outcome = onEvent(turnId, event) ?? outcome;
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
        patchTurn(turnId, { state: "stopped", notice: "Frågan avbröts." });
        return;
      }
      if (outcome !== "done") {
        // An answer that ends without its final signal also ends the conversation.
        sessionRef.current = undefined;
        notice = ALINA_UNAVAILABLE_TEXT;
      }
    } catch (error) {
      if (controller.signal.aborted) {
        patchTurn(turnId, { state: "stopped", notice: "Frågan avbröts." });
        return;
      }
      sessionRef.current = undefined;
      notice = failureText(error);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
    patchTurn(turnId, notice ? { state: "failed", notice } : { state: "done" });
  }, [chat, disabled, onEvent, patchTurn, running]);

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
    <section aria-labelledby="prep-alina-title" className="space-y-3" data-testid="prep-alina-column">
      <div>
        <h3 id="prep-alina-title" className="text-foreground text-sm font-semibold tracking-tight">
          Fråga Alina
        </h3>
        <p className="text-muted-foreground text-xs leading-relaxed">
          Alina föreslår, du väljer. Inget läggs till förrän du klickar, och samtalet följer inte med till bygget.
        </p>
      </div>

      {proposals.length > 0 ? (
        <ul aria-label="Alinas förslag att ta ställning till" className="space-y-2">
          {proposals.map((proposal) => {
            const { title, lines } = proposalLines(proposal, basis);
            return (
              <li key={proposal.id} className="border-brand-blue/30 bg-brand-blue/5 space-y-1.5 rounded-md border px-3 py-2">
                <p className="text-foreground text-xs font-medium">{title}</p>
                <ul className="text-muted-foreground list-disc space-y-0.5 pl-4 text-xs">
                  {lines.map((line) => <li key={line}>{line}</li>)}
                </ul>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={() => controller.applyProposal(proposal.id)}>
                    <Check className="size-3" aria-hidden="true" />
                    Tillämpa
                  </Button>
                  <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={() => controller.dismissProposal(proposal.id)}>
                    <X className="size-3" aria-hidden="true" />
                    Avfärda
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {turns.length > 0 ? (
        <ol aria-live="polite" className="space-y-3">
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

      <form className="space-y-2" onSubmit={onSubmit}>
        <label htmlFor={inputId} className="sr-only">
          Din fråga till Alina
        </label>
        <Textarea
          id={inputId}
          value={text}
          rows={2}
          maxLength={LIBRARY_LIMITS.maxQuestionChars}
          placeholder="Till exempel: vilka funktioner passar en frisör?"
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
          <Button type="submit" size="sm" disabled={disabled || running || !text.trim()}>
            {running ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <Send className="size-3.5" aria-hidden="true" />}
            Fråga Alina
          </Button>
        </div>
      </form>
    </section>
  );
}
