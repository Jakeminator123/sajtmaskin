"use client";

import { useEffect, useMemo, useRef, type RefObject } from "react";
import {
  ArrowUp,
  ChevronDown,
  CircleAlert,
  FileText,
  Info,
  LayoutGrid,
  PencilLine,
  Square,
} from "lucide-react";
import { Streamdown } from "streamdown";
import { STREAMDOWN_PLAIN_COMPONENTS } from "@/components/builder/chat/message-markdown";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LIBRARY_LIMITS } from "@/lib/alina-library/contract";
import { cn } from "@/lib/utils";
import { AlinaFace } from "./lab-bits";
import type { LabMessage, LabQuestion, LabState } from "./lab-state";
import { formatMs, plural, STARTER_PROMPTS } from "./lab-text";

export interface ChatColumnProps {
  state: Pick<LabState, "messages" | "questions" | "running" | "project">;
  firstName: string | null;
  traceOn: boolean;
  draft: string;
  onDraftChange(value: string): void;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  /** True when the question was started; the draft is kept otherwise. */
  onAsk(text: string): boolean;
  onStop(): void;
  onProjectChange(project: Partial<LabState["project"]>): void;
  onShowProposals(questionId: string): void;
  onShowDirective(): void;
  onShowTrace(questionId: string): void;
  className?: string;
}

/** Alina's answer: safe markdown (no raw HTML), plain links. */
function AnswerText({ text }: { text: string }) {
  return (
    <div className="text-foreground/90 text-sm leading-6 [&_li]:my-0.5 [&_li]:py-0 [&_li]:pl-0.5 [&_ol]:my-2 [&_ol]:ml-0 [&_ol]:list-decimal [&_ol]:pl-4 [&_p]:my-2 first:[&_p]:mt-0 last:[&_p]:mb-0 [&_strong]:text-foreground [&_ul]:my-2 [&_ul]:ml-0 [&_ul]:list-disc [&_ul]:pl-4">
      <Streamdown mode="static" components={STREAMDOWN_PLAIN_COMPONENTS}>
        {text}
      </Streamdown>
    </div>
  );
}

function ProjectPanel({
  project,
  onChange,
}: {
  project: LabState["project"];
  onChange: ChatColumnProps["onProjectChange"];
}) {
  const filled = Boolean(project.name.trim() || project.text.trim());
  return (
    <Collapsible className="border-border/70 border-b">
      <CollapsibleTrigger className="group hover:bg-muted/40 focus-visible:ring-ring flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset">
        <FileText className="text-muted-foreground size-4" aria-hidden="true" />
        <span className="font-medium">Om projektet</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">
          {filled ? project.name.trim() || "Beskrivning ifylld" : "Inte ifyllt"}
        </span>
        <ChevronDown
          className="text-muted-foreground size-4 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2.5 px-4 pt-1 pb-4">
        <div className="space-y-1">
          <label htmlFor="lab-project-name" className="text-muted-foreground text-xs font-medium">
            Namn
          </label>
          <Input
            id="lab-project-name"
            value={project.name}
            maxLength={120}
            placeholder="Till exempel Salong Lugn"
            onChange={(e) => onChange({ name: e.target.value })}
            className="h-8"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="lab-project-text" className="text-muted-foreground text-xs font-medium">
            Vad Alina ska veta
          </label>
          <Textarea
            id="lab-project-text"
            value={project.text}
            maxLength={4_000}
            placeholder="Bransch, ton, vad besökarna ska göra, färger ni redan har …"
            onChange={(e) => onChange({ text: e.target.value })}
            className="max-h-40 min-h-20 text-sm"
          />
        </div>
        <p className="text-muted-foreground text-xs">Alina får det här med varje fråga.</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function QuestionMeta({
  question,
  traceOn,
  onShowProposals,
  onShowDirective,
  onShowTrace,
}: {
  question: LabQuestion;
  traceOn: boolean;
  onShowProposals(): void;
  onShowDirective(): void;
  onShowTrace(): void;
}) {
  const items: React.ReactNode[] = [];
  if (question.proposals.length) {
    items.push(
      <button key="p" type="button" onClick={onShowProposals} className={metaChip}>
        <LayoutGrid className="size-3.5" aria-hidden="true" />
        {plural(question.proposals.length, "förslag", "förslag")}
      </button>,
    );
  }
  for (const [i, label] of question.sketchChanges.entries()) {
    items.push(
      <span key={`s${i}`} className={cn(metaChip, "cursor-default hover:bg-transparent")}>
        <PencilLine className="text-brand-teal size-3.5" aria-hidden="true" />
        <span className="truncate">Ändrade skissen: {label}</span>
      </span>,
    );
  }
  if (question.wroteDirective) {
    items.push(
      <button key="d" type="button" onClick={onShowDirective} className={metaChip}>
        <FileText className="size-3.5" aria-hidden="true" />
        Skrev en byggorder
      </button>,
    );
  }
  if (traceOn && (question.trace.length || question.usage)) {
    const ms = question.usage?.ms ?? question.trace.reduce((sum, t) => sum + t.ms, 0);
    items.push(
      <button key="t" type="button" onClick={onShowTrace} className={cn(metaChip, "font-mono text-[11px]")}>
        {plural(question.usage?.toolCalls ?? question.trace.length, "uppslag", "uppslag")}, {formatMs(ms)}
      </button>,
    );
  }
  if (!items.length) return null;
  return <div className="mt-2 flex flex-wrap gap-1.5 pl-8">{items}</div>;
}

const metaChip =
  "text-muted-foreground hover:text-foreground hover:bg-muted/60 border-border/70 inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

function Notice({ message }: { message: LabMessage }) {
  const Icon = message.tone === "error" ? CircleAlert : Info;
  return (
    <p
      className={cn(
        "flex items-start gap-2 pl-8 text-xs leading-5",
        message.tone === "error" ? "text-brand-warm" : "text-muted-foreground",
      )}
    >
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{message.text}</span>
    </p>
  );
}

function Working({ question, traceOn }: { question: LabQuestion | undefined; traceOn: boolean }) {
  const recent = question?.trace.slice(-4) ?? [];
  return (
    <div className="flex items-start gap-2" aria-live="polite">
      <span className="relative mt-0.5 shrink-0">
        <span
          className="bg-brand-teal/25 absolute inset-0 animate-ping rounded-full [animation-duration:1.8s] motion-reduce:hidden"
          aria-hidden="true"
        />
        <AlinaFace size={24} className="relative" />
      </span>
      <div className="min-w-0 pt-0.5">
        <p className="fx-shimmer-text text-sm">
          Alina letar i biblioteket …{question && question.round > 0 ? ` varv ${question.round}` : ""}
        </p>
        {traceOn && recent.length ? (
          <ul className="mt-1.5 flex flex-wrap gap-1" aria-label="Senaste uppslagen">
            {recent.map((t, i) => (
              <li
                key={`${t.tool}-${i}-${question?.trace.length}`}
                className={cn(
                  "rounded-full border px-1.5 py-px font-mono text-[10.5px]",
                  t.ok ? "border-brand-teal/30 text-brand-teal" : "border-brand-warm/40 text-brand-warm",
                )}
              >
                {t.tool}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

function EmptyChat({ firstName, onPick }: { firstName: string | null; onPick(text: string): void }) {
  return (
    <div className="flex flex-1 flex-col justify-end gap-5 pb-2">
      <div className="flex items-start gap-3">
        <AlinaFace size={52} className="ring-2" />
        <div className="min-w-0 pt-1">
          <p className="font-[family-name:var(--font-heading)] text-lg leading-snug font-medium tracking-tight">
            {firstName ? `Hej ${firstName}. Vad ska vi bygga?` : "Hej. Vad ska vi bygga?"}
          </p>
          <p className="text-muted-foreground mt-1 text-sm leading-6">
            Jag letar bland drygt tiotusen byggblock och lägger fram förslag. Du väljer vad som hamnar på skissen.
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        <p className="text-muted-foreground text-xs font-medium">Prova med</p>
        <div className="flex flex-col items-start gap-1.5">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onPick(prompt)}
              className="border-border hover:border-brand-teal/50 hover:bg-brand-teal/[0.06] focus-visible:ring-ring rounded-2xl rounded-bl-md border px-3 py-1.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ChatColumn(props: ChatColumnProps) {
  const { state, traceOn, draft, onDraftChange, composerRef, onAsk, onStop } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const running = state.running ? state.questions.find((q) => q.id === state.running) : undefined;
  const byQuestion = useMemo(() => {
    const map = new Map<string, LabMessage[]>();
    for (const m of state.messages) map.set(m.questionId, [...(map.get(m.questionId) ?? []), m]);
    return map;
  }, [state.messages]);
  const traceSize = running?.trace.length ?? 0;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [state.messages.length, state.running, traceSize, traceOn]);

  const send = () => {
    const text = draft.trim();
    if (!text || state.running) return;
    if (onAsk(text)) onDraftChange("");
  };

  return (
    <section aria-label="Samtal med Alina" className={cn("bg-card/40 flex min-h-0 flex-col", props.className)}>
      <ProjectPanel project={state.project} onChange={props.onProjectChange} />

      <div ref={scrollRef} className="scrollbar-thin flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4">
        {state.questions.length === 0 ? (
          <EmptyChat
            firstName={props.firstName}
            onPick={(text) => {
              onDraftChange(text);
              composerRef.current?.focus();
            }}
          />
        ) : (
          <ol className="mt-auto space-y-5">
            {state.questions.map((question) => {
              const messages = byQuestion.get(question.id) ?? [];
              const customer = messages.find((m) => m.role === "customer");
              const rest = messages.filter((m) => m.role !== "customer");
              return (
                <li key={question.id} className="space-y-3">
                  {customer ? (
                    <div className="flex justify-end pl-8">
                      <p className="bg-primary/[0.12] border-primary/25 rounded-2xl rounded-br-md border px-3 py-2 text-sm leading-6 whitespace-pre-wrap">
                        {customer.text}
                      </p>
                    </div>
                  ) : null}
                  {rest.map((m) =>
                    m.role === "alina" ? (
                      <div key={m.id} className="flex items-start gap-2">
                        <AlinaFace size={24} className="mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <AnswerText text={m.text} />
                        </div>
                      </div>
                    ) : (
                      <Notice key={m.id} message={m} />
                    ),
                  )}
                  {question.status === "running" ? (
                    <Working question={question} traceOn={traceOn} />
                  ) : (
                    <QuestionMeta
                      question={question}
                      traceOn={traceOn}
                      onShowProposals={() => props.onShowProposals(question.id)}
                      onShowDirective={props.onShowDirective}
                      onShowTrace={() => props.onShowTrace(question.id)}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <form
        className="border-border/70 border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="border-input bg-background focus-within:border-ring focus-within:ring-ring/40 relative rounded-xl border transition-[box-shadow,border-color] focus-within:ring-[3px]">
          <label htmlFor="lab-composer" className="sr-only">
            Fråga Alina
          </label>
          <Textarea
            id="lab-composer"
            ref={composerRef}
            value={draft}
            maxLength={LIBRARY_LIMITS.maxQuestionChars}
            rows={2}
            placeholder={state.running ? "Alina svarar …" : "Fråga Alina om en del av sidan"}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            className="max-h-40 min-h-[4.5rem] resize-none border-0 bg-transparent pr-12 shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
          <div className="absolute right-2 bottom-2">
            {state.running ? (
              <Button type="button" size="icon-sm" variant="secondary" onClick={onStop} aria-label="Stoppa svaret">
                <Square className="size-3.5 fill-current" aria-hidden="true" />
              </Button>
            ) : (
              <Button type="submit" size="icon-sm" disabled={!draft.trim()} aria-label="Skicka frågan">
                <ArrowUp aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        <p className="text-muted-foreground mt-1.5 px-1 text-[11px]">Enter skickar, Shift+Enter ger ny rad.</p>
      </form>
    </section>
  );
}
