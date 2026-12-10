"use client";

/**
 * Plusknappens «Föreslå»: kunden väljer en sektion eller beskriver behovet och
 * får två till fyra registerblock i förslagsytan.
 *
 * - Sektionschippen frågar servern direkt (`component-proposals`), utan LLM.
 * - Fritexten går till Sajtagenten när den finns i buildern; agenten äger
 *   «beskriv själv» och svarar med sitt eget förslagskort i chatten. Utan
 *   agent går texten direkt till servern som sektionen «Annat».
 *
 * Att visa, stänga eller avstå ändrar ingenting i projektet. Bara ett val
 * skickar en byggorder via `acceptComponentProposalItem`.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Sparkles } from "lucide-react";
import { useSajtagent } from "@/components/builder/chat/sajtagent/SajtagentProvider";
import {
  acceptComponentProposalItem,
  componentProposalRoutes,
  REFINE_AGENT_BUSY_MESSAGE,
  refineComponentProposalMessage,
  requestComponentProposal,
  type ComponentProposalBase,
} from "@/components/openclaw/component-proposal-actions";
import { ComponentProposalSurface } from "@/components/registry/ComponentProposalSurface";
import { readActiveBuilderTarget, type OpenClawBuilderTarget } from "@/lib/openclaw/builder-target";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import {
  COMPONENT_PROPOSAL_SECTIONS,
  componentRouteSchema,
  type ComponentProposal,
  type ComponentProposalAdjustments,
  type ComponentProposalItem,
  type ComponentProposalSection,
} from "@/lib/openclaw/component-proposal";
import { cn } from "@/lib/utils";

/** Kort behov per sektion; servern rankar registren mot det. */
export const SECTION_NEEDS = {
  Hero: "En hero-sektion överst på sidan med rubrik och knapp",
  Meny: "En meny med rätter eller tjänster och priser",
  Priser: "En prisdel med paket och priser",
  FAQ: "Vanliga frågor och svar",
  Omdömen: "Kundomdömen och recensioner",
  Kontakt: "Kontaktuppgifter och kontaktformulär",
  Galleri: "Ett bildgalleri",
  CTA: "En uppmaning till handling med tydlig knapp",
  Navigering: "En navigeringsmeny i sidhuvudet",
  Sidfot: "En sidfot med länkar och kontaktuppgifter",
} as const satisfies Record<Exclude<ComponentProposalSection, "Annat">, string>;

const CHIP_SECTIONS = COMPONENT_PROPOSAL_SECTIONS.filter(
  (section): section is keyof typeof SECTION_NEEDS => section !== "Annat",
);

const CONTEXT_EVENT = "sajtmaskin:context-updated";

function subscribeBuilderContext(onChange: () => void) {
  window.addEventListener(CONTEXT_EVENT, onChange);
  return () => window.removeEventListener(CONTEXT_EVENT, onChange);
}

/** Primitiv ögonblicksbild så `useSyncExternalStore` inte renderar i onödan. */
function targetSnapshot(): string {
  const target = readActiveBuilderTarget();
  return target ? JSON.stringify([target.chatId, target.versionId]) : "";
}

function parseTarget(snapshot: string): OpenClawBuilderTarget | null {
  if (!snapshot) return null;
  const [chatId, versionId] = JSON.parse(snapshot) as [string, string];
  return { chatId, versionId };
}

/** Nytt id per försök; samma form som förslagsroutens `componentProposalIdSchema`. */
export function newProposalId(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `plus-${random}`;
}

type Loaded = {
  proposal: ComponentProposal;
  base: ComponentProposalBase | null;
  customerRequest: string;
  target: OpenClawBuilderTarget;
};

interface PreviewPanelProposeTabProps {
  disabled?: boolean;
  /** Sidan som visas i previewn just nu. */
  currentRoute?: string | null;
}

export function PreviewPanelProposeTab({ disabled, currentRoute }: PreviewPanelProposeTabProps) {
  const agent = useSajtagent();
  const agentAvailable = Boolean(agent?.available);
  const target = parseTarget(useSyncExternalStore(subscribeBuilderContext, targetSnapshot, () => ""));
  const route = currentRoute && componentRouteSchema.safeParse(currentRoute).success ? currentRoute : "/";

  const [text, setText] = useState("");
  const [loading, setLoading] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [open, setOpen] = useState(false);
  const [selectedRoute, setSelectedRoute] = useState("/");
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Synkront lås: ett dubbelklick hinner före nästa rendering.
  const sendingRef = useRef(false);

  useEffect(() => () => abortRef.current?.abort(), []);

  const requestProposal = useCallback(
    async (section: ComponentProposalSection, need: string, label: string) => {
      if (!target) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(label);
      setStatus(null);
      setAcceptError(null);
      const result = await requestComponentProposal({
        chatId: target.chatId,
        versionId: target.versionId,
        proposalId: newProposalId(),
        customerRequest: need,
        action: { type: "propose_components", need, section, route, candidates: undefined, queries: undefined },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setLoading(null);
      if (!result.ok) {
        setStatus(result.message);
        return;
      }
      setLoaded({ proposal: result.proposal, base: result.base, customerRequest: need, target });
      setSelectedRoute(componentProposalRoutes(result.proposal, result.base)[0]);
      setOpen(true);
    },
    [target, route],
  );

  const submitText = () => {
    const need = text.trim();
    if (need.length < 3) return;
    if (agentAvailable && agent) {
      void agent.send(need);
      setText("");
      setStatus("Alina tar fram förslag och svarar i chatten.");
      return;
    }
    void requestProposal("Annat", need.slice(0, 240), "text");
  };

  const accept = async (item: ComponentProposalItem, adjustments: ComponentProposalAdjustments) => {
    if (!loaded || sendingRef.current) return;
    sendingRef.current = true;
    setPendingItemId(item.id);
    setAcceptError(null);
    let accepted = false;
    // Ytan släpps när buildern har tagit emot valet, inte när bygget är klart
    // minuter senare. Därefter rör utskicket inte ett nytt förslag i fliken.
    const markSent = () => {
      accepted = true;
      sendingRef.current = false;
      setPendingItemId(null);
      setOpen(false);
      setLoaded(null);
      setStatus("Blockvalet skickades till byggmotorn.");
    };
    try {
      const result = await acceptComponentProposalItem({
        proposal: loaded.proposal,
        item,
        route: selectedRoute,
        adjustments,
        base: loaded.base,
        target: loaded.target,
        order: null,
        customerRequest: loaded.customerRequest,
        onAccepted: markSent,
      });
      if (accepted) {
        // Bygget startade men avbröts eller misslyckades; byggloggen äger resten.
        if (!result.ok) setStatus(result.error);
      } else if (result.ok) {
        markSent();
      } else {
        // Ytan kan ha stängts under utskicket: öppna den med beskedet så valet går att göra om.
        setAcceptError(result.error);
        setOpen(true);
      }
    } finally {
      if (!accepted) {
        sendingRef.current = false;
        setPendingItemId(null);
      }
    }
  };

  const decline = () => {
    setOpen(false);
    setLoaded(null);
  };

  // Andra förslag: Alina tar frågan när hon finns, annars söker servern om
  // med kundens beskrivning i samma sektion.
  const refine = (description: string) => {
    if (!loaded || pendingItemId) return;
    const section = loaded.proposal.section;
    if (!agentAvailable || !agent) {
      decline();
      void requestProposal(section, description, "text");
      return;
    }
    // En fråga som inte gick iväg får aldrig se skickad ut: förslaget står då kvar.
    if (useOpenClawStore.getState().isStreaming) {
      setAcceptError(REFINE_AGENT_BUSY_MESSAGE);
      return;
    }
    decline();
    setStatus("Alina tar fram nya förslag och svarar i chatten.");
    void agent.send(refineComponentProposalMessage(description), {
      onDispatchOutcome: (outcome) => {
        if (outcome === "not-started") setStatus(REFINE_AGENT_BUSY_MESSAGE);
      },
    });
  };

  if (!target) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center">
        <Sparkles className="h-6 w-6 text-zinc-600" aria-hidden />
        <p className="text-[11px] leading-snug text-zinc-500">
          Förslag kräver en byggd version av sajten. Beskriv sajten i chatten först.
        </p>
      </div>
    );
  }

  // Under utskicket (sekunder) väntar chippen, så ett nej hör till förslaget som skickades.
  const busy = Boolean(disabled) || loading !== null || pendingItemId !== null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
      <div>
        <p className="text-[11px] font-medium text-violet-100">Föreslå block för</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {CHIP_SECTIONS.map((section) => (
            <button
              key={section}
              type="button"
              disabled={busy}
              onClick={() => void requestProposal(section, SECTION_NEEDS[section], section)}
              className={cn(
                "rounded-full border border-violet-800/60 bg-violet-950/30 px-2.5 py-1 text-[11px] text-violet-200 transition",
                "hover:bg-violet-900/40 disabled:cursor-not-allowed disabled:opacity-50",
                loading === section && "bg-violet-900/60",
              )}
            >
              {section}
            </button>
          ))}
        </div>
      </div>

      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          submitText();
        }}
      >
        <label htmlFor="propose-need" className="text-[11px] font-medium text-violet-100">
          Beskriv vad du behöver
        </label>
        <textarea
          id="propose-need"
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={3}
          maxLength={240}
          disabled={busy}
          placeholder="T.ex. en tidslinje över företagets historia"
          className="resize-none rounded-md border border-violet-900/50 bg-zinc-900/60 px-2 py-1.5 text-[12px] text-zinc-100 placeholder:text-zinc-600 focus:border-violet-700 focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy || text.trim().length < 3}
          className="self-end rounded-md border border-violet-800/60 bg-violet-950/30 px-3 py-1.5 text-[11px] font-medium text-violet-200 transition hover:bg-violet-900/40 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {agentAvailable ? "Fråga Alina" : "Föreslå"}
        </button>
      </form>

      {loading !== null ? (
        <p role="status" className="text-[11px] text-zinc-500">Hämtar blockförslag…</p>
      ) : pendingItemId && !open ? (
        <p role="status" className="text-[11px] text-zinc-500">Skickar blockvalet till byggmotorn…</p>
      ) : status ? (
        <p role="status" className="text-[11px] leading-snug text-zinc-400">{status}</p>
      ) : null}

      {loaded ? (
        <ComponentProposalSurface
          open={open}
          onOpenChange={(next) => {
            if (next) setOpen(true);
            // Under utskicket stängs bara ytan: valet är på väg, och ett nej öppnar den igen.
            else if (pendingItemId) setOpen(false);
            else decline();
          }}
          proposal={loaded.proposal}
          routes={componentProposalRoutes(loaded.proposal, loaded.base)}
          route={selectedRoute}
          onRouteChange={setSelectedRoute}
          busy={pendingItemId !== null}
          pendingItemId={pendingItemId}
          error={acceptError}
          onAccept={(item, adjustments) => void accept(item, adjustments)}
          onDecline={decline}
          onRefine={refine}
        />
      ) : null}
    </div>
  );
}
