"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, MapPin, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LibraryProposal } from "@/lib/alina-library/contract";
import { cn } from "@/lib/utils";
import { CompatBadge, KindLabel, SourceChip } from "./lab-bits";
import type { LabQuestion } from "./lab-state";
import { plural } from "./lab-text";
import { guessKindFromFacts } from "./placement";

export interface ProposalsColumnProps {
  groups: LabQuestion[];
  registries: { namespace: string; licence: string; customer: boolean }[];
  customerCatalogue: boolean;
  onCustomerCatalogue(value: boolean): void;
  hasQuestions: boolean;
  running: boolean;
  /** Question whose group should scroll into view (from the chat). */
  focusQuestion: { id: string; nonce: number } | null;
  onOpen(proposal: LibraryProposal): void;
  className?: string;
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
  onOpen,
}: {
  proposal: LibraryProposal;
  questionId: string;
  onOpen(): void;
}) {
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
              Byggblocket finns inte i biblioteket.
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
      </div>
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
        <details open={!props.hasQuestions} className="mb-4 rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">Sajtmaskins register · {props.registries.length}</summary>
          <label className="my-3 flex items-center gap-2">
            <input type="checkbox" checked={props.customerCatalogue} disabled={props.hasQuestions}
              onChange={(event) => props.onCustomerCatalogue(event.target.checked)} />
            Prova katalogsökning med kundens licensfilter
          </label>
          {props.hasQuestions && <p className="text-muted-foreground text-xs">Starta ett nytt samtal för att byta filter.</p>}
          <ul className="divide-y">
            {props.registries.map((registry) => (
              <li key={registry.namespace} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
                <code className="text-xs">{registry.namespace}</code>
                <span className="text-muted-foreground text-xs">{registry.licence}</span>
                {!registry.customer && <span className="ml-auto text-xs">Bara i admin</span>}
              </li>
            ))}
          </ul>
        </details>
        {groups.length === 0 ? (
          <div className="text-muted-foreground flex flex-col items-start gap-2 px-1 text-sm leading-6">
            <p className="text-foreground/90 font-medium">Här lägger Alina fram byggblock.</p>
            <p>
              Be Alina leta upp en sektion eller effekt och jämför förslagen här.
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
                  {group.proposals.map((proposal) => (
                    <ProposalCard
                      key={proposal.id}
                      proposal={proposal}
                      questionId={group.id}
                      onOpen={() => props.onOpen(proposal)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
