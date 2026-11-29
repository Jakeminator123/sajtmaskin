"use client";

import { useEffect, useRef, useState } from "react";
import { PhoneOff, Send } from "lucide-react";
import { AlinaStage } from "@/components/avatar/alina-stage";
import { useSajtagent } from "@/components/builder/chat/sajtagent/SajtagentProvider";
import { VoiceRecorder } from "@/components/forms/voice-recorder";
import { Button } from "@/components/ui/button";
import {
  composerAllowsAgentBuild,
  isActionableSiteProposal,
  resolveComposerDecision,
  isAgentProposalReference,
  isReadOnlyComposerRequest,
  type ComposerMode,
} from "@/lib/builder/composer-route";
import { resolveAgentProposalReference } from "@/lib/builder/composer-route-reference";
import { readActiveBuilderTarget } from "@/lib/openclaw/builder-target";
import { getBuilderBridge } from "@/lib/openclaw/builder-bridge";
import { clearMissionAwaitingResult } from "@/lib/openclaw/agent-action-consent";
import { isBuilderWelcomeScope } from "@/lib/builder/studio-ui";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { studioFirstBuildBrief } from "@/lib/openclaw/agent-history";
import { parseStopDirective } from "@/lib/openclaw/debug/armed-mandate";
import { alinaSpeechVersion } from "@/lib/openclaw/alina-speech";
import { readOpenClawPowers, useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { parseOpenClawMessage } from "@/lib/openclaw/text-field-actions";

export function StudioAlinaCall({
  chatId,
  mode,
  createFirstBuild,
  submitUserBuild,
  stopQueuedBuilds,
  onClose,
}: {
  chatId: string | null;
  mode: ComposerMode;
  createFirstBuild?: (instruction: string) => Promise<boolean>;
  submitUserBuild?: (chatId: string, text: string) => boolean;
  stopQueuedBuilds?: () => void;
  onClose: () => void;
}) {
  const agent = useSajtagent();
  const scope = useOpenClawStore((state) => state.scopeKey);
  const [voice, setVoice] = useState<"checking" | "ready" | "private" | "offline">("checking");
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [turn, setTurn] = useState<{ user: string; assistant: string } | null>(null);
  const sending = useRef(false);
  const mounted = useRef(false);
  const inScope = chatId
    ? scope.endsWith(`::${chatId}`)
    : isBuilderWelcomeScope(scope);
  const ready = Boolean(voice !== "checking" && agent?.available && inScope && !agent.isStreaming);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      controller.abort();
      setVoice("offline");
    }, 10_000);
    async function checkVoice() {
      try {
        const res = await fetch("/api/alina/config", {
          cache: "no-store",
          signal: controller.signal,
        });
        const enabled = res.ok && (await res.json()).enabled === true;
        if (!controller.signal.aborted) {
          setVoice(enabled ? "ready" : [401, 403].includes(res.status) ? "private" : "offline");
        }
      } catch {
        if (!controller.signal.aborted) setVoice("offline");
      } finally {
        window.clearTimeout(timer);
      }
    }
    void checkVoice();
    return () => {
      mounted.current = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const send = async (text: string) => {
    const message = text.trim();
    if (!ready || !message || !agent || sending.current || useOpenClawStore.getState().scopeKey !== scope) return;
    if (parseStopDirective(message)) stopQueuedBuilds?.();
    const target = readActiveBuilderTarget();
    const proposal = isAgentProposalReference(message)
      ? resolveAgentProposalReference({
          text: message,
          messages: agent.messages,
          target: target?.chatId === chatId ? target : null,
        })
      : null;
    if (proposal?.kind === "clarify") {
      setNotice(proposal.message);
      return;
    }
    const allowBuild = Boolean(chatId) && composerAllowsAgentBuild({ mode, text: message });
    const armed = readOpenClawPowers().armedAutonomy;
    const decision = resolveComposerDecision({
      mode, text: message, hasChat: Boolean(chatId), welcomeConversation: !chatId,
      // Opening a call is conversational from the first turn. A short answer
      // such as a place name stays in the conversation until there is an order.
      welcomeHasTurns: !chatId,
      hasAttachments: false, agentAvailable: agent.available, agentCanBuild: armed,
    });
    if (!chatId && decision.route === "build" && composerAllowsAgentBuild({ mode, text: message })) {
      const instruction = studioFirstBuildBrief(message);
      if (!instruction) {
        setNotice("Vilken sajt vill du bygga? Beskriv det du vill ha med i första versionen.");
        return;
      }
      if (instruction.length > MAX_CHAT_MESSAGE_CHARS) {
        setNotice("Samtalet är för långt för en byggbeställning. Beskriv sajten i en ny, kortare beställning.");
        return;
      }
      if (!createFirstBuild) {
        setNotice("Byggaren är upptagen. Ditt utkast finns kvar.");
        return;
      }
      sending.current = true;
      setNotice("");
      try {
        clearMissionAwaitingResult();
        const created = await createFirstBuild(instruction);
        if (mounted.current && useOpenClawStore.getState().scopeKey === scope) {
          if (created) setDraft((current) => current.trim() === message ? "" : current);
          else setNotice("Bygget kunde inte starta. Ditt utkast finns kvar.");
        }
      } catch {
        if (mounted.current && useOpenClawStore.getState().scopeKey === scope)
          setNotice("Bygget kunde inte starta. Ditt utkast finns kvar.");
      } finally {
        sending.current = false;
      }
      return;
    }
    if (proposal?.kind === "resolved" && mode === "auto" && allowBuild && !armed && isActionableSiteProposal(proposal.reference.instruction)) {
      const bridge = getBuilderBridge();
      const { builderTarget, instruction } = proposal.reference;
      if (!bridge?.canSend() || bridge.getChatId() !== builderTarget.chatId ||
        bridge.getActiveVersionId() !== builderTarget.versionId) {
        setNotice("Förslaget behöver en ledig byggare på samma version. Ditt utkast finns kvar.");
        return;
      }
      sending.current = true;
      try {
        clearMissionAwaitingResult();
        const outcome = await bridge.sendMessage(instruction);
        if (!mounted.current || useOpenClawStore.getState().scopeKey !== scope) return;
        if (outcome.status === "failed" || outcome.status === "aborted" ||
          (outcome.status === "rejected" && !outcome.turnRecorded)) {
          setNotice("Ändringen kunde inte slutföras. Ditt utkast finns kvar.");
          return;
        }
        setDraft((current) => current.trim() === message ? "" : current);
        setNotice("Du kan följa ändringen i projektets chatt.");
      } catch {
        if (mounted.current) setNotice("Ändringen kunde inte skickas. Ditt utkast finns kvar.");
      } finally {
        sending.current = false;
      }
      return;
    }
    if (chatId && submitUserBuild && allowBuild && decision.route === "build" && !proposal) {
      if (submitUserBuild(chatId, message)) {
        setDraft("");
        setNotice("Din ändring har tagits emot i projektets byggkö.");
      } else {
        setNotice("Projektet kan inte ta emot byggändringen ännu. Ditt utkast finns kvar.");
      }
      return;
    }
    sending.current = true;
    setNotice("");
    let accepted = false;
    try {
      await agent.send(message, {
        alinaVoice: voice === "ready",
        allowBuild,
        restrictBuild: !chatId || mode === "agent" || isReadOnlyComposerRequest(message),
        allowArming: Boolean(chatId),
        proposalReference: proposal?.kind === "resolved" ? proposal.reference : undefined,
        onDispatchAccepted() {
          accepted = true;
          const state = useOpenClawStore.getState();
          if (!mounted.current || state.scopeKey !== scope) return;
          const user = state.messages.findLast((item) => item.role === "user");
          const assistant = state.messages.at(-1);
          if (user && assistant?.role === "assistant")
            setTurn({ user: user.id, assistant: assistant.id });
          setDraft((current) => (current.trim() === message ? "" : current));
        },
      });
    } catch {
      accepted = false;
    } finally {
      sending.current = false;
      if (!accepted && mounted.current) setNotice("Frågan kunde inte skickas. Försök igen.");
    }
  };
  const latest =
    inScope && turn ? agent?.messages.find((item) => item.id === turn.assistant) : undefined;
  const answer = latest ? parseOpenClawMessage(latest.content).visibleContent.trim() : "";
  const reply =
    latest?.delivery === "complete" && answer
      ? { id: latest.id, ...alinaSpeechVersion(answer, latest.alinaSpoken) }
      : null;

  return (
    <section
      aria-label="Samtal med Alina"
      className="flex max-h-[min(78dvh,42rem)] flex-col overflow-y-auto"
    >
      <div className="flex items-center justify-between border-b px-4 py-2">
        <h2 className="font-semibold">Alina</h2>
      </div>
      {voice === "ready" && inScope ? (
        <AlinaStage
          reply={reply}
          draft={draft}
          userTurn={turn?.user}
          interrupted={latest?.delivery === "interrupted"}
          waitingForModel={agent?.isStreaming && latest?.alinaWait}
        />
      ) : (
        <p role="status" className="bg-muted px-4 py-3 text-sm">
          {voice === "checking"
            ? "Ansluter till Alinas studio…"
            : voice === "private"
              ? "Bild och röst kräver ett administratörskonto i labbet."
              : voice === "offline"
                ? "Alinas bild och röst är avstängda. Du kan fortsätta i text."
                : "Öppnar projektet…"}
        </p>
      )}
      <div className="space-y-2 px-4 py-3">
        <div aria-live="polite" className="max-h-32 overflow-y-auto text-sm whitespace-pre-wrap">
          {answer || (agent?.isStreaming ? "Sajtagenten svarar…" : "")}
        </div>
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft);
          }}
        >
          <VoiceRecorder
            compact
            disabled={!ready}
            onTranscript={(text) => {
              setDraft(text);
              void send(text);
            }}
          />
          <input
            aria-label="Meddelande till Alina"
            placeholder="Skriv till Alina…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="bg-background min-w-0 flex-1 rounded-lg border px-2 py-1.5 text-sm"
          />
          <Button
            type="submit"
            size="icon-sm"
            aria-label="Skicka till Alina"
            disabled={!ready || !draft.trim()}
          >
            <Send />
          </Button>
        </form>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Avsluta samtalet"
          onClick={onClose}
        >
          <PhoneOff /> Avsluta samtalet
        </Button>
        {!agent?.available && (
          <p role="status" className="text-muted-foreground text-xs">
            {agent?.healthStatus === "checking"
              ? "Ansluter till Sajtagenten…"
              : "Sajtagenten är inte tillgänglig för tillfället."}
          </p>
        )}
        {notice && (
          <p role="alert" className="text-sm">
            {notice}
          </p>
        )}
      </div>
    </section>
  );
}
