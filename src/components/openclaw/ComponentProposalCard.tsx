"use client";

/**
 * Sajtagentens `propose_components` i chatten: ett kompakt kort som hämtar det
 * serverlösta förslaget och öppnar förslagsytan med stora förhandsvisningar.
 *
 * Kortet läser bara. Ett bygge startar först när kunden väljer ett alternativ;
 * att stänga ytan eller avstå lämnar projektet orört.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { BlockPreview } from "@/components/registry/BlockPreview";
import { ComponentProposalSurface, proposalHeading } from "@/components/registry/ComponentProposalSurface";
import { classifyAgentMessage } from "@/lib/openclaw/agent-message-kind";
import { resolveAgentBuildOrder } from "@/lib/openclaw/agent-build-order";
import type { OpenClawBuilderTarget } from "@/lib/openclaw/builder-target";
import { useSajtagent } from "@/components/builder/chat/sajtagent/SajtagentProvider";
import type {
  ComponentProposalAdjustments,
  ComponentProposalItem,
  OpenClawProposeComponentsAction,
} from "@/lib/openclaw/component-proposal";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import {
  acceptComponentProposalItem,
  componentProposalRoutes,
  REFINE_AGENT_BUSY_MESSAGE,
  refineComponentProposalMessage,
  requestComponentProposal,
  type ComponentProposalFetchResult,
} from "./component-proposal-actions";

type Disposition = "sent" | "declined";

const resolvedProposals = new Map<string, Disposition>();
const proposalsInFlight = new Set<string>();
const openedOnce = new Set<string>();

export function resetComponentProposalCardsForTests(): void {
  resolvedProposals.clear();
  proposalsInFlight.clear();
  openedOnce.clear();
}

const CARD_CLASS = "border-border bg-card text-card-foreground min-w-0 space-y-2 rounded-xl border p-3";
const STATUS_CLASS = "text-muted-foreground text-xs";

export function ComponentProposalCard({ action, messageId, target }: {
  action: OpenClawProposeComponentsAction;
  messageId: string;
  target: OpenClawBuilderTarget;
}) {
  const agent = useSajtagent();
  const messages = useOpenClawStore((state) => state.messages);
  const scopeKey = useOpenClawStore((state) => state.scopeKey);
  const order = resolveAgentBuildOrder(messages, messageId);
  const lastCustomerId = messages.findLast((message) =>
    message.role === "user" && classifyAgentMessage(message) === "chat")?.id;
  // Bara förslaget för kundens senaste fråga går att välja; ett äldre förslag
  // kan gälla en sida som redan har byggts om.
  const isLive = Boolean(order && order.agentCustomerTurnId === lastCustomerId);
  const customerRequest = order?.originalCustomerPrompt ?? action.need;
  const key = `${scopeKey}:${messageId}`;

  const [fetched, setFetched] = useState<ComponentProposalFetchResult | null>(null);
  const [disposition, setDisposition] = useState(() => resolvedProposals.get(key));
  const [open, setOpen] = useState(false);
  const [route, setRoute] = useState(action.route);
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [afterSend, setAfterSend] = useState<string | null>(null);
  const enabled = isLive && !disposition;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void requestComponentProposal({
      chatId: target.chatId,
      versionId: target.versionId,
      proposalId: messageId,
      customerRequest,
      action,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setFetched(result);
      if (!result.ok) return;
      setRoute(componentProposalRoutes(result.proposal, result.base)[0]);
      // Öppna ytan en gång när förslaget kommer; därefter styr kunden själv.
      if (!openedOnce.has(key)) {
        openedOnce.add(key);
        setOpen(true);
      }
    });
    return () => controller.abort();
    // `action` är stabil per meddelande (tolkas ur meddelandets text).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, target.chatId, target.versionId, messageId, customerRequest, key]);

  if (disposition) {
    return (
      <>
        <p role="status" className={STATUS_CLASS}>
          {disposition === "sent" ? "Blockvalet skickades till byggmotorn." : "Du avstod från förslagen. Inget ändrades."}
        </p>
        {afterSend ? <p role="alert" className={STATUS_CLASS}>{afterSend}</p> : null}
      </>
    );
  }
  if (!isLive) {
    return (
      <p role="status" className={STATUS_CLASS}>
        Blockförslaget hör till en tidigare fråga. Be om ett nytt förslag om du vill välja.
      </p>
    );
  }
  if (!fetched) return <p role="status" className={STATUS_CLASS}>Hämtar blockförslag…</p>;
  if (!fetched.ok) return <p role="status" className={STATUS_CLASS}>{fetched.message}</p>;

  const { proposal, base } = fetched;
  const routes = componentProposalRoutes(proposal, base);
  const busy = pendingItemId !== null;

  const decline = () => {
    if (proposalsInFlight.has(key) || resolvedProposals.has(key)) return;
    resolvedProposals.set(key, "declined");
    setDisposition("declined");
    setOpen(false);
  };

  // Andra förslag: kundens beskrivning blir en ny fråga till Alina. Det här
  // kortet hör då till en tidigare fråga och går inte längre att välja från.
  // En fråga som inte gick iväg (Alina strömmar ett annat svar) får aldrig se
  // skickad ut: rutan står då kvar med ett besked.
  const refine = agent?.available
    ? (description: string) => {
        if (proposalsInFlight.has(key) || resolvedProposals.has(key)) return;
        if (useOpenClawStore.getState().isStreaming) {
          setError(REFINE_AGENT_BUSY_MESSAGE);
          return;
        }
        setError(null);
        setOpen(false);
        void agent.send(refineComponentProposalMessage(description), {
          onDispatchOutcome: (outcome) => {
            if (outcome !== "not-started") return;
            setError(REFINE_AGENT_BUSY_MESSAGE);
            setOpen(true);
          },
        });
      }
    : undefined;

  const accept = async (item: ComponentProposalItem, adjustments: ComponentProposalAdjustments) => {
    if (proposalsInFlight.has(key) || resolvedProposals.has(key)) return;
    proposalsInFlight.add(key);
    setPendingItemId(item.id);
    setError(null);
    let accepted = false;
    // Kortet släpps när buildern har tagit emot valet, inte när bygget är klart
    // minuter senare. Valet räknas då som skickat och går inte att göra om.
    const markSent = () => {
      accepted = true;
      resolvedProposals.set(key, "sent");
      setDisposition("sent");
      setOpen(false);
      setPendingItemId(null);
    };
    try {
      const result = await acceptComponentProposalItem({
        proposal, item, route, adjustments, base, target, order, customerRequest,
        isCancelled: () => {
          const current = useOpenClawStore.getState();
          return current.scopeKey !== scopeKey || current.messages.findLast((message) =>
            message.role === "user" && classifyAgentMessage(message) === "chat")?.id !== lastCustomerId;
        },
        onAccepted: markSent,
      });
      if (accepted) {
        // Bygget startade men avbröts eller misslyckades; byggloggen äger resten.
        if (!result.ok) setAfterSend(result.error);
      } else if (result.ok) {
        markSent();
      } else {
        setError(result.error);
      }
    } finally {
      proposalsInFlight.delete(key);
      if (!accepted) setPendingItemId(null);
    }
  };

  return (
    <div className={CARD_CLASS}>
      <p className="text-sm font-medium">{proposalHeading(proposal)}</p>
      <ul className="flex list-none gap-2 overflow-x-auto p-0">
        {proposal.items.map((item) => (
          <li key={item.id} className="w-24 shrink-0">
            <div className="bg-muted aspect-[4/3] w-full overflow-hidden rounded-md border">
              <BlockPreview
                preview={item.preview}
                size="thumb"
                label={item.title}
                hints={{ name: item.id, title: item.title, category: item.category, section: proposal.section }}
              />
            </div>
            <p className="text-muted-foreground mt-1 truncate text-[11px]">{item.title}</p>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => setOpen(true)}>
          {proposal.items.length > 1 ? "Visa förslagen" : "Visa förslaget"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={decline}>Avstå</Button>
      </div>
      {busy && !open ? <p role="status" className={STATUS_CLASS}>Skickar blockvalet till byggmotorn…</p> : null}
      {error && !open ? <p role="alert" className="text-destructive text-xs">{error}</p> : null}
      <ComponentProposalSurface
        open={open}
        // Ytan går att stänga under utskicket: valet fortsätter i kortet, och
        // ett nej syns här under med beskedet.
        onOpenChange={setOpen}
        proposal={proposal}
        routes={routes}
        route={route}
        onRouteChange={setRoute}
        busy={busy}
        pendingItemId={pendingItemId}
        error={error}
        onAccept={(item, adjustments) => void accept(item, adjustments)}
        onDecline={decline}
        onRefine={refine}
      />
    </div>
  );
}
