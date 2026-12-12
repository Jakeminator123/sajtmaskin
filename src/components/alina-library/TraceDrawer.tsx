"use client";

import { useEffect, useRef } from "react";
import { ChevronRight, CircleCheck, CircleX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { LibraryTraceEvent } from "@/lib/alina-library/contract";
import { cn } from "@/lib/utils";
import type { LabQuestion } from "./lab-state";
import { formatBytes, formatCount, formatMs, LANE_LABEL, plural } from "./lab-text";

function argsText(args: unknown): string {
  try {
    return JSON.stringify(args, null, 2) ?? "";
  } catch {
    return String(args);
  }
}

function Lookup({ event }: { event: LibraryTraceEvent }) {
  const args = argsText(event.args);
  return (
    <li className="border-border/60 border-b py-2 last:border-b-0">
      <details className="group">
        <summary className="focus-visible:ring-ring grid cursor-pointer list-none grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-2 rounded-sm focus-visible:ring-2 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
          {event.ok ? (
            <CircleCheck className="text-brand-teal mt-0.5 size-3.5" aria-label="Lyckades" />
          ) : (
            <CircleX className="text-brand-warm mt-0.5 size-3.5" aria-label="Misslyckades" />
          )}
          <span className="min-w-0">
            <span className="flex items-center gap-1.5">
              <ChevronRight className="text-muted-foreground size-3 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
              <span className="truncate font-mono text-xs">{event.tool}</span>
            </span>
            <span className="text-muted-foreground block pl-[18px] text-xs leading-5">{event.summary}</span>
          </span>
          <span className="text-muted-foreground flex flex-col items-end font-mono text-[11px] leading-5 tabular-nums">
            <span>{formatMs(event.ms)}</span>
            <span>
              {formatBytes(event.bytes)}
              {event.truncated ? <span className="text-brand-amber ml-1 font-sans">kortad</span> : null}
            </span>
          </span>
        </summary>
        <pre className="bg-muted/40 scrollbar-thin mt-2 ml-[24px] max-h-56 overflow-auto rounded-md p-2.5 font-mono text-[11px] leading-4">
          {args || "(inga argument)"}
        </pre>
      </details>
    </li>
  );
}

function QuestionTrace({ question, focused }: { question: LabQuestion; focused: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "start" });
  }, [focused]);
  const rounds = new Map<number, LibraryTraceEvent[]>();
  for (const event of question.trace) rounds.set(event.round, [...(rounds.get(event.round) ?? []), event]);
  const usage = question.usage;
  return (
    <section
      ref={ref}
      aria-label={`Vad som hände: ${question.text}`}
      className={cn("scroll-mt-4 space-y-3 rounded-xl border p-4", focused ? "border-primary/40" : "border-border/70")}
    >
      <header className="space-y-2">
        <p className="text-sm leading-6">«{question.text}»</p>
        {usage ? (
          <dl className="text-muted-foreground grid grid-cols-3 gap-x-4 gap-y-1 text-xs sm:grid-cols-6">
            {(
              [
                ["Nivå", LANE_LABEL[usage.lane]],
                ["Varv", formatCount(usage.rounds)],
                ["Uppslag", formatCount(usage.toolCalls)],
                ["Tokens in", formatCount(usage.promptTokens)],
                ["Tokens ut", formatCount(usage.completionTokens)],
                ["Tid", formatMs(usage.ms)],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="text-foreground/90 font-mono text-[11.5px] tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-muted-foreground text-xs">
            {question.status === "running" ? "Pågår …" : question.status === "stopped" ? "Stoppad" : "Ingen summering"}
          </p>
        )}
      </header>
      {rounds.size === 0 ? (
        <p className="text-muted-foreground text-xs">Inga uppslag i biblioteket.</p>
      ) : (
        <ol className="space-y-3">
          {[...rounds.entries()].map(([round, events]) => (
            <li key={round}>
              <p className="text-muted-foreground mb-1 text-xs font-medium">
                Varv {round}, {plural(events.length, "uppslag", "uppslag")}
              </p>
              <ul>
                {events.map((event, i) => (
                  <Lookup key={`${round}-${i}`} event={event} />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** "Visa vad som hände": every lookup Alina made, per question, newest first. */
export function TraceDrawer({
  open,
  onOpenChange,
  questions,
  focusId,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  questions: LabQuestion[];
  focusId: string | null;
}) {
  const newestFirst = [...questions].reverse();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" showCloseButton={false} className="w-full gap-0 p-0 sm:max-w-[560px]">
        <SheetHeader className="border-border/70 flex-row items-start gap-3 border-b px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1">
            <SheetTitle className="font-[family-name:var(--font-heading)] text-lg tracking-tight">Vad som hände</SheetTitle>
            <SheetDescription className="text-xs leading-5">
              Alinas uppslag i biblioteket, med argument, tid och storlek. Kortad betyder att hon fick en förkortad
              version av svaret.
            </SheetDescription>
          </div>
          <SheetClose asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Stäng" className="dark:hover:bg-foreground/[0.07]">
              <X aria-hidden="true" />
            </Button>
          </SheetClose>
        </SheetHeader>
        <div className="scrollbar-thin flex-1 space-y-4 overflow-y-auto px-5 py-5">
          {newestFirst.length === 0 ? (
            <p className="text-muted-foreground text-sm">Inget har hänt än. Ställ en fråga till Alina.</p>
          ) : (
            newestFirst.map((q) => <QuestionTrace key={q.id} question={q} focused={q.id === focusId} />)
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
