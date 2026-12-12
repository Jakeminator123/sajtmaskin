"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Eye, MapPin, Plus, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { LibraryProposal } from "@/lib/alina-library/contract";
import type { SketchPhase } from "@/lib/alina-library/sketch/model";
import { cn } from "@/lib/utils";
import { CompatBadge, KindLabel, OpRefusal, SourceChip } from "./lab-bits";
import type { LabOpError, LabQuestion } from "./lab-state";
import { plural } from "./lab-text";
import { guessKindFromFacts } from "./placement";

export interface ProposalsColumnProps {
  groups: LabQuestion[];
  /** Alina is answering: proposals can be opened, not added. */
  running: boolean;
  /** `@registry/name` of every library item already on the sketch. */
  onSketch: ReadonlySet<string>;
  opError: LabOpError | null;
  /** Question whose group should scroll into view (from the chat). */
  focusQuestion: { id: string; nonce: number } | null;
  onOpen(questionId: string, proposal: LibraryProposal): void;
  onQuickAdd(questionId: string, proposal: LibraryProposal): Promise<boolean>;
  onJump(phase: SketchPhase): void;
  className?: string;
}

export function proposalTarget(questionId: string, proposalId: string): string {
  return `proposal:${questionId}:${proposalId}`;
}

const timeFormat = new Intl.DateTimeFormat("sv-SE", { hour: "2-digit", minute: "2-digit" });

function Facts({ proposal }: { proposal: LibraryProposal }) {
  const { facts } = proposal;
  return (
    <dl className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <div>
        <dt className="sr-only">Passform</dt>
        <dd>
          <CompatBadge compatibility={facts.compatibility} />
        </dd>
      </div>
      <div>
        <dt className="sr-only">Filer</dt>
        <dd>{plural(facts.fileCount, "fil", "filer")}</dd>
      </div>
      <div>
        <dt className="sr-only">Paket</dt>
        <dd>{plural(facts.dependencies.length, "paket", "paket")}</dd>
      </div>
      {facts.license ? (
        <div>
          <dt className="sr-only">Licens</dt>
          <dd>{facts.license}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function ProposalCard({
  proposal,
  questionId,
  added,
  locked,
  error,
  onOpen,
  onQuickAdd,
  onJump,
}: {
  proposal: LibraryProposal;
  questionId: string;
  added: boolean;
  /** Alina is answering: the card can be looked at but not added. */
  locked: boolean;
  error: LabOpError | null;
  onOpen(): void;
  onQuickAdd(): Promise<boolean>;
  onJump(phase: SketchPhase): void;
}) {
  const [busy, setBusy] = useState(false);
  const [justAdded, setJustAdded] = useState(false);
  const titleId = `proposal-${questionId}-${proposal.id}`.replace(/[^a-zA-Z0-9_-]/g, "-");

  if (!proposal.facts.exists) {
    return (
      <article
        aria-labelledby={titleId}
        className="border-border/60 rounded-xl border border-dashed px-4 py-3.5"
      >
        <div className="flex items-start gap-2.5">
          <SearchX className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1.5">
            <h4 id={titleId} className="text-muted-foreground text-sm font-medium">
              {proposal.title}
            </h4>
            <SourceChip source={proposal.ref} />
            <p className="text-muted-foreground text-xs leading-5">
              Byggblocket finns inte i biblioteket. Alina kan ha gissat fel namn, så det går inte att lägga på
              skissen.
            </p>
          </div>
        </div>
      </article>
    );
  }

  const kind = guessKindFromFacts(proposal.ref, proposal.facts);
  return (
    <article
      aria-labelledby={titleId}
      className="group/card border-border bg-card hover:border-foreground/20 relative rounded-xl border transition-colors"
    >
      <div className="space-y-3 px-4 pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <KindLabel kind={kind} />
          <SourceChip source={proposal.ref} className="max-w-[60%]" />
        </div>
        <h4 id={titleId} className="font-[family-name:var(--font-heading)] text-[15px] leading-snug font-semibold tracking-tight">
          {proposal.title}
        </h4>
        <p className="text-foreground/85 text-[13.5px] leading-[1.6]">{proposal.why}</p>
        {proposal.placement ? (
          <p className="text-muted-foreground flex items-start gap-1.5 text-xs leading-5">
            <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{proposal.placement}</span>
          </p>
        ) : null}
        {proposal.adaptations.length ? (
          <ul className="flex flex-wrap gap-1" aria-label="Anpassningar">
            {proposal.adaptations.map((a) => (
              <li key={a} className="bg-foreground/[0.06] text-foreground/85 rounded-md px-1.5 py-0.5 text-[11.5px] leading-4">
                {a}
              </li>
            ))}
          </ul>
        ) : null}
        <Facts proposal={proposal} />
      </div>
      <div className="border-border/70 flex items-center gap-2 border-t px-3 py-2">
        <Button type="button" variant="ghost" size="sm" onClick={onOpen} className="gap-1.5">
          <Eye aria-hidden="true" />
          Visa
        </Button>
        {added || justAdded ? (
          <span className="text-brand-teal ml-1 inline-flex items-center gap-1 text-xs">
            <Check className="size-3.5" aria-hidden="true" />
            På skissen
          </span>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant={added ? "outline" : "default"}
          className="ml-auto gap-1.5"
          disabled={busy || locked}
          onClick={async () => {
            setBusy(true);
            try {
              const ok = await onQuickAdd();
              if (ok) setJustAdded(true);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Spinner className="size-3.5" /> : <Plus aria-hidden="true" />}
          {added ? "Lägg till igen" : "Lägg på skissen"}
        </Button>
      </div>
      {error ? <OpRefusal error={error} onJump={onJump} className="mx-3 mb-3" /> : null}
    </article>
  );
}

export function ProposalsColumn(props: ProposalsColumnProps) {
  const { groups, focusQuestion } = props;
  const groupRefs = useRef(new Map<string, HTMLElement>());
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    if (!focusQuestion) return;
    const el = groupRefs.current.get(focusQuestion.id);
    if (!el) return;
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    const show = window.setTimeout(() => setFlash(focusQuestion.id), 0);
    const hide = window.setTimeout(() => setFlash(null), 1400);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [focusQuestion]);

  const total = groups.reduce((sum, g) => sum + g.proposals.length, 0);

  return (
    <section aria-label="Alinas förslag" className={cn("flex min-h-0 flex-col", props.className)}>
      <header className="border-border/70 flex items-baseline gap-2 border-b px-4 py-3">
        <h3 className="font-[family-name:var(--font-heading)] text-base font-semibold tracking-tight">Förslag</h3>
        {total ? <span className="text-muted-foreground text-xs">{plural(total, "byggblock", "byggblock")}</span> : null}
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {groups.length === 0 ? (
          <div className="text-muted-foreground flex h-full flex-col items-start justify-center gap-2 px-1 text-sm leading-6">
            <p className="text-foreground/90 font-medium">Här lägger Alina fram byggblock.</p>
            <p>
              Fråga om en del av sidan, så letar hon i biblioteket och visar några att välja mellan. Inget hamnar på
              skissen förrän du väljer det.
            </p>
            {props.running ? <p className="fx-shimmer-text">Alina letar just nu …</p> : null}
          </div>
        ) : (
          <div className="space-y-7">
            {groups.map((group) => (
              <section
                key={group.id}
                ref={(el) => {
                  if (el) groupRefs.current.set(group.id, el);
                  else groupRefs.current.delete(group.id);
                }}
                aria-label={`Förslag till: ${group.text}`}
                className={cn(
                  "scroll-mt-3 space-y-2.5 rounded-xl transition-shadow duration-500",
                  flash === group.id && "ring-brand-teal/50 ring-2 ring-offset-4 ring-offset-[hsl(var(--background))]",
                )}
              >
                <header className="flex items-baseline gap-2 px-0.5">
                  <p className="text-muted-foreground line-clamp-2 min-w-0 flex-1 text-xs leading-5">
                    <span className="text-foreground/80">«{group.text}»</span>
                  </p>
                  <time
                    dateTime={new Date(group.askedAt).toISOString()}
                    className="text-muted-foreground/80 shrink-0 text-[11px] tabular-nums"
                  >
                    {timeFormat.format(group.askedAt)}
                  </time>
                </header>
                <div className="space-y-2.5">
                  {group.proposals.map((proposal) => {
                    const target = proposalTarget(group.id, proposal.id);
                    return (
                      <ProposalCard
                        key={proposal.id}
                        proposal={proposal}
                        questionId={group.id}
                        added={props.onSketch.has(`${proposal.ref.registry}/${proposal.ref.name}`)}
                        locked={props.running}
                        error={props.opError?.target === target ? props.opError : null}
                        onOpen={() => props.onOpen(group.id, proposal)}
                        onQuickAdd={() => props.onQuickAdd(group.id, proposal)}
                        onJump={props.onJump}
                      />
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
