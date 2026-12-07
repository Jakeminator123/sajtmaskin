import { create } from "zustand";
import type { ArmedMandate } from "@/lib/openclaw/debug/armed-mandate";
import type {
  ArmedContinuationSendOutcome,
  ArmedContinuationWatch,
} from "@/lib/openclaw/debug/armed-continuation";
import type { OpenClawPreparedFill } from "@/lib/openclaw/prepared-prompt";
import type { AgentMessageKind } from "@/lib/openclaw/agent-message-kind";
import { addCarriedSourceImage, type CarriedSourceImage } from "@/lib/openclaw/source-page";
import { clearMissionAwaitingResult } from "@/lib/openclaw/agent-action-consent";
import {
  beginCampaignFollowupSession,
  bindCampaignScriptProjectId,
  consumeAdviceRound,
  continueCampaignFollowups as applyContinueCampaignFollowups,
  markBuildStartedAnnounced,
  markFollowupsSkipped,
  markHandoffOpened,
  notifyIfFollowupsReady,
  reannounceFollowupsReady,
  readCampaignScript,
  recordCampaignFollowupReply as applyCampaignFollowupReply,
  shouldRecordCampaignFollowupInScope,
  shouldRetainCampaignScriptInScope,
  skipCurrentCampaignFollowup as applySkipCurrentCampaignFollowup,
  writeCampaignScript,
  type KostnadsfriCampaignScriptState,
} from "@/lib/kostnadsfri/agent-campaign-script";
import type { KostnadsfriFollowupId } from "@/lib/kostnadsfri/agent-followups";
import {
  activeOpenClawPowerIds,
  resolveOpenClawPowers,
  toggleOpenClawPower,
  type OpenClawPowerId,
  type OpenClawPowers,
} from "@/lib/openclaw/powers";

export type OpenClawPanelPresentation = "bubble" | "takeover";

export interface OpenClawMessage {
  alinaWait?: boolean;
  alinaSpoken?: string;
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  /** Builder-mål (chatt + version) som var aktivt när turen SKICKADES — dvs.
   * den kontext modellen faktiskt såg. Quick-edit-kortet binder sina ops hit
   * så ett förslag aldrig tyst appliceras mot en annan version (Bugbot). */
  builderTarget?: { chatId: string; versionId: string; filesRevision?: string | null } | null;
  /** User or internal turn this response answers. */
  turnId?: string;
  /** Original customer turn even when the response follows an internal turn. */
  originatingTurnId?: string;
  quickEditReceipt?: import("./quick-edit-receipt").QuickEditReceipt;
  /**
   * `internal` = maskinskapad tur (continuation, väckning, byggresultat) som
   * modellen ska se men som chatten visar som statusrad. Saknas → `chat`,
   * med prefixfallback i `agent-message-kind.ts`.
   */
  kind?: AgentMessageKind;
  /**
   * Lokalt handlingsmedgivande för den här levande turen
   * (`agent-action-consent.ts`). Sätts på en riktig användartur av komposern
   * och på en `[Byggresultat]`-tur av providern när den för ett uppdrag
   * vidare. Hydreras och persisteras aldrig.
   */
  allowBuild?: boolean;
  /** Wording of the exact proposal selected by this live customer turn. */
  proposalInstruction?: string;
  /**
   * Uppdragets ägartur för en intern tur som bär `allowBuild`: den riktiga
   * användartur vars budget turen räknas mot. Saknas på riktiga användarturer
   * (de äger sitt eget uppdrag). Hydreras och persisteras aldrig.
   */
  missionTurnId?: string | null;
  /** Aktuell, verifierad filrevision som en intern byggtur får reparera. */
  postBuildRepair?: import("./post-build-repair").PostBuildRepairGrant;
  /**
   * Builderns senaste meddelande-id när den här raden skapades. Ger den
   * gemensamma tidslinjen sin ordning (`unified-timeline.ts`). `null` = chatten
   * hade inga meddelanden; `undefined` = rad från en yta utan builder.
   */
  anchorBuilderMessageId?: string | null;
  /**
   * Antal buildermeddelanden när raden skapades. Positionsfallback när
   * ankar-id:t inte finns i listan (byggraderna har bytt id efter hydrering
   * från servern, annan webbläsare, rensad storage): raden hamnar då efter
   * buildermeddelande nummer `index` i stället för längst ner.
   */
  anchorBuilderMessageIndex?: number | null;
  /**
   * Raden kom från persisterad historik, inte från den här sessionen. Kort som
   * agerar automatiskt (armerad auto-send, direktbygg) får aldrig köra på en
   * hydrerad rad — annars startar varje omladdning gamla byggen igen.
   */
  hydrated?: boolean;
  /**
   * Svarets tur skickades med `[BYGGMEDGIVANDE] JA` (`buildConsent` i
   * `useOpenClawChat`). `false` betyder att modellen fick veta att dess
   * åtgärder bara blir förslag — då får kortet inte köra av sig självt, även
   * om befogenheten slås på innan svaret är klart. Saknas på rader som inte
   * skapats av en skickad tur. Hydreras och persisteras aldrig.
   */
  consentAtSend?: boolean;
  /** Live transport state. Only completed replies may execute action cards;
   * historical/seeded messages without this field retain their old behavior. */
  delivery?: "streaming" | "complete" | "interrupted";
}

interface OpenClawState {
  isOpen: boolean;
  messages: OpenClawMessage[];
  isStreaming: boolean;
  scopeKey: string;
  /** Advances on each conversation change, including a return to the same chat. */
  scopeRevision: number;
  avatarMode: boolean;
  /** How the open panel is shown. Local `avatarExpanded` in the panel only
   * widens the bubble; it must not be reused as takeover. */
  panelPresentation: OpenClawPanelPresentation;
  /** Server-reported OC_DEBUG state (from /api/openclaw/health) — read side
   * (debug context). Default false. */
  debugEnabled: boolean;
  /** Server-reported OC_EDIT state (from /api/openclaw/health) — act side.
   * Gates the armed-autonomy auto-send path on the client. Default false. */
  editEnabled: boolean;
  /** The chat's "extra befogenheter" master toggle. Must be on before any
   * power is live, even with OC_EDIT on. Off until the chat's grant has been
   * hydrated: a new builder chat then gets the defaults, an existing one its
   * persisted choice (`persist-openclaw-powers.ts`). */
  powersOn: boolean;
  /** Which powers the user ticked in the menu. Empty = nothing extra. */
  grantedPowers: OpenClawPowerId[];
  /** Active "armed autonomy" mandate (Mode A), or null when OpenClaw is passive. */
  armedMandate: ArmedMandate | null;
  /** Pending continuation watch: an armed auto-send fired and the builder turn
   * it started is being followed until it reaches a terminal state. Null when
   * nothing is awaited. See `debug/armed-continuation.ts`. */
  armedContinuation: ArmedContinuationWatch | null;
  /** Last successful OpenClaw `fill_text_field` against the builder composer.
   * Recorded only when `editEnabled` is true; the composer compares it against
   * the outgoing message to tag unedited sends as `openclaw-prepared` (see
   * `prepared-prompt.ts`). Cleared on scope change and after the draft that
   * carried it is sent. */
  preparedFill: OpenClawPreparedFill | null;
  /**
   * Kampanjmanus per slug (rådgivningskvot + hoppa-över). Persistensen är
   * slugbunden i sessionStorage så refresh på samma kampanj kan hydrera om.
   * In-memory nollställs vid byte till annan slug eller /konto; builder
   * behåller kvoten så handoff-redirecten inte tappar den.
   */
  campaignScript: KostnadsfriCampaignScriptState | null;
  /**
   * Bilder som kunden valt från en inläst webbsida och sparat för sajten, men
   * som inget bygge har fått än. En lästur ändrar ingenting, så bilden väntar
   * här tills nästa bygge i samma chatt tar emot den som bilaga.
   */
  carriedSourceImages: CarriedSourceImage[];
  carrySourceImage: (image: CarriedSourceImage) => void;
  /** Släpp bilderna med dessa adresser: ett bygge tog emot dem, eller kunden tog bort dem. */
  dropCarriedSourceImages: (urls: readonly string[]) => void;
  /** Kundens kryss «Använd i nästa bygge». Utan kryss följer bilden inte med automatiskt. */
  chooseCarriedSourceImage: (url: string, chosen: boolean) => void;

  toggle: () => void;
  open: () => void;
  close: () => void;
  setScope: (scopeKey: string) => void;
  addMessage: (msg: OpenClawMessage) => void;
  /**
   * Fyll på med persisterad historik (`agent-history.ts`). Inkommande rader
   * läggs FÖRE det som redan finns i minnet (de är äldre), och rader vars id
   * redan finns hoppas över så en kampanjsådd eller en pågående tur aldrig
   * dubbleras.
   */
  hydrateMessages: (incoming: OpenClawMessage[]) => void;
  updateAssistantMessage: (id: string, content: string) => void;
  setAssistantDelivery: (id: string, delivery: NonNullable<OpenClawMessage["delivery"]>) => void;
  setStreaming: (v: boolean) => void;
  clearMessages: () => void;
  setAvatarMode: (v: boolean) => void;
  setPanelPresentation: (v: OpenClawPanelPresentation) => void;
  setDebugEnabled: (v: boolean) => void;
  setEditEnabled: (v: boolean) => void;
  /** Press/release the master toggle. Releasing it disarms (see below). */
  setPowersOn: (v: boolean) => void;
  /** Tick/untick one power. Unticking armed autonomy disarms (see below). */
  toggleGrantedPower: (id: OpenClawPowerId) => void;
  /** Restore a persisted grant after a chat/scope change. */
  hydratePowers: (next: { powersOn: boolean; grantedPowers: OpenClawPowerId[] }) => void;
  setArmedMandate: (mandate: ArmedMandate | null) => void;
  setArmedContinuation: (watch: ArmedContinuationWatch | null) => void;
  /** Let the builder send that an armed auto-send started name itself, so its
   * outcome can be matched to the exact turn. First claim wins. */
  bindArmedContinuationSend: (sendSeq: number) => void;
  /** Report how that named send ended (`SendMessageOutcome`). The handshake
   * resumes only on a send that says it ran, so this is what separates a
   * finished build from a refusal that left the old version standing. */
  settleArmedContinuationSend: (
    sendSeq: number,
    outcome: ArmedContinuationSendOutcome,
  ) => void;
  setPreparedFill: (fill: OpenClawPreparedFill | null) => void;
  hydrateCampaignScript: (slug: string) => void;
  markCampaignHandoffOpened: (slug: string) => void;
  beginCampaignFollowups: (questionIds: KostnadsfriFollowupId[]) => void;
  recordCampaignFollowupReply: (text: string) => "inactive" | "pending" | "complete";
  skipCurrentCampaignFollowup: () => "inactive" | "pending" | "complete";
  skipCampaignFollowups: () => void;
  continueCampaignFollowups: () => void;
  bindCampaignProjectId: (projectId: string) => void;
  consumeCampaignAdviceRound: () => "ok" | "exhausted" | "inactive";
  markCampaignBuildStartedAnnounced: () => void;
}

/**
 * Withdrawing a power must take the state it authorized with it. Releasing the
 * button (or unticking armed autonomy) while a mandate is running would
 * otherwise leave a live watch that keeps auto-sending under authority the user
 * just revoked — the same reasoning as `setArmedMandate` dropping its watch.
 * Clearing the prepared fill once nothing is granted keeps the composer from
 * tagging a later send with a fast lane the user no longer allows.
 */
function revokeStaleAutonomy(
  state: Pick<OpenClawState, "editEnabled" | "armedMandate" | "armedContinuation" | "preparedFill">,
  next: { powersOn: boolean; grantedPowers: OpenClawPowerId[] },
): Partial<OpenClawState> {
  const powers = resolveOpenClawPowers({
    editEnabled: state.editEnabled,
    powersOn: next.powersOn,
    granted: next.grantedPowers,
  });
  return {
    ...next,
    ...(powers.armedAutonomy ? {} : { armedMandate: null, armedContinuation: null }),
    ...(powers.any ? {} : { preparedFill: null }),
  };
}

export const useOpenClawStore = create<OpenClawState>()((set) => ({
  isOpen: false,
  messages: [],
  isStreaming: false,
  scopeKey: "global",
  scopeRevision: 0,
  // Text first: opening the chat must not start Alina's stage (talserver jobs)
  // by itself. The user can opt into the avatar from the panel.
  avatarMode: false,
  panelPresentation: "bubble",
  debugEnabled: false,
  editEnabled: false,
  powersOn: false,
  grantedPowers: [],
  armedMandate: null,
  armedContinuation: null,
  preparedFill: null,
  campaignScript: null,
  carriedSourceImages: [],
  carrySourceImage: (image) =>
    set((state) => ({ carriedSourceImages: addCarriedSourceImage(state.carriedSourceImages, image) })),
  dropCarriedSourceImages: (urls) =>
    set((state) => {
      const remaining = state.carriedSourceImages.filter((image) => !urls.includes(image.url));
      return remaining.length === state.carriedSourceImages.length ? state : { carriedSourceImages: remaining };
    }),
  chooseCarriedSourceImage: (url, chosen) =>
    set((state) => ({
      carriedSourceImages: state.carriedSourceImages.map((image) =>
        image.url === url ? { ...image, chosenForBuild: chosen } : image),
    })),

  toggle: () =>
    set((s) => ({
      isOpen: !s.isOpen,
      ...(s.isOpen
        ? { panelPresentation: "bubble" as const, avatarMode: false }
        : {}),
    })),
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false, panelPresentation: "bubble", avatarMode: false }),
  setScope: (scopeKey) =>
    set((state) =>
      state.scopeKey === scopeKey
        ? state
        : {
            scopeKey,
            scopeRevision: state.scopeRevision + 1,
            isOpen: false,
            messages: [],
            isStreaming: false,
            // A mandate is scoped to one builder context — drop it on scope change
            // so autonomy never leaks across chats/sites.
            armedMandate: null,
            armedContinuation: null,
            // Same scoping: a prepared fill belongs to one composer context.
            preparedFill: null,
            // A saved picture waits for the next build of the chat it was chosen in.
            carriedSourceImages: [],
            // Powers are granted for the context the user was looking at. Moving
            // to another chat/site must not carry the grant along silently — the
            // user re-presses the button where they actually want it.
            powersOn: false,
            grantedPowers: [],
            // Campaign handoff may turn the avatar on. That opt-in must not
            // follow the user to another page or a later FAB open.
            avatarMode: false,
            panelPresentation: "bubble",
            ...(state.campaignScript &&
            !shouldRetainCampaignScriptInScope(state.campaignScript, scopeKey)
              ? { campaignScript: null }
              : {}),
          },
    ),

  addMessage: (msg) => set((s) => ({ messages: [...s.messages, msg] })),

  hydrateMessages: (incoming) =>
    set((s) => {
      if (incoming.length === 0) return s;
      const known = new Set(s.messages.map((message) => message.id));
      const fresh = incoming.filter((message) => !known.has(message.id));
      if (fresh.length === 0) return s;
      return { messages: [...fresh, ...s.messages] };
    }),

  updateAssistantMessage: (id, content) =>
    set((s) => ({
      messages: s.messages.map((message) =>
        message.id === id && message.role === "assistant" ? { ...message, content } : message,
      ),
    })),

  setAssistantDelivery: (id, delivery) =>
    set((s) => ({
      messages: s.messages.map((message) =>
        message.id === id && message.role === "assistant" ? { ...message, delivery } : message,
      ),
    })),

  setStreaming: (v) => set({ isStreaming: v }),
  clearMessages: () => set({ messages: [] }),
  setAvatarMode: (v) => set({ avatarMode: v }),
  setPanelPresentation: (panelPresentation) => set({ panelPresentation }),
  setDebugEnabled: (v) => set({ debugEnabled: v }),
  // Losing the env gate withdraws the grant with it. Otherwise a health check
  // that dips to false and back — a failed fetch is enough — would silently
  // restore powers the user pressed for earlier, without a fresh press.
  setEditEnabled: (v) =>
    set((s) =>
      v
        ? { editEnabled: true }
        : {
            editEnabled: false,
            ...revokeStaleAutonomy(
              { ...s, editEnabled: false },
              { powersOn: false, grantedPowers: [] },
            ),
          },
    ),
  setPowersOn: (v) =>
    set((s) => revokeStaleAutonomy(s, { powersOn: v, grantedPowers: s.grantedPowers })),
  toggleGrantedPower: (id) =>
    set((s) => {
      const grantedPowers = toggleOpenClawPower(s.grantedPowers, id);
      return revokeStaleAutonomy(s, { powersOn: s.powersOn, grantedPowers });
    }),
  hydratePowers: (next) => set((s) => revokeStaleAutonomy(s, next)),
  // Any mandate change cancels a pending continuation. Disarming ("stopp", the
  // stop button, a spent counter) must not leave a watch that outlives its
  // mandate — and a freshly armed mandate must not inherit the previous run's
  // watch (Bugbot). The auto-send card re-registers its watch after this call.
  setArmedMandate: (mandate) => set({ armedMandate: mandate, armedContinuation: null }),
  setArmedContinuation: (watch) => set({ armedContinuation: watch }),
  // Only the first send may claim the watch. The auto-send is the one that
  // registered it, so a later OpenClaw-prepared send the user posts by hand
  // during the same run cannot rename the turn out from under it.
  bindArmedContinuationSend: (sendSeq) =>
    set((s) =>
      s.armedContinuation && s.armedContinuation.sendSeq === null
        ? { armedContinuation: { ...s.armedContinuation, sendSeq } }
        : {},
    ),
  // Only the send that claimed the watch may report on it. Every other sender
  // in the builder — a manual retry, a catalogue insert, a plan decision — can
  // succeed or fail while the autonomous turn runs, and none of those outcomes
  // says anything about the mandate's own turn.
  settleArmedContinuationSend: (sendSeq, outcome) =>
    set((s) =>
      s.armedContinuation && s.armedContinuation.sendSeq === sendSeq
        ? { armedContinuation: { ...s.armedContinuation, sendOutcome: outcome } }
        : {},
    ),
  setPreparedFill: (fill) => set({ preparedFill: fill }),
  hydrateCampaignScript: (slug) =>
    set(() => {
      const campaignScript = readCampaignScript(slug);
      writeCampaignScript(campaignScript);
      return { campaignScript };
    }),
  markCampaignHandoffOpened: (slug) =>
    set((s) => {
      const base = s.campaignScript?.slug === slug ? s.campaignScript : readCampaignScript(slug);
      const campaignScript = markHandoffOpened(base);
      writeCampaignScript(campaignScript);
      return { campaignScript };
    }),
  beginCampaignFollowups: (questionIds) =>
    set((s) => {
      if (!s.campaignScript) return s;
      const campaignScript = beginCampaignFollowupSession(s.campaignScript, questionIds);
      writeCampaignScript(campaignScript);
      return { campaignScript };
    }),
  recordCampaignFollowupReply: (text) => {
    let result: "inactive" | "pending" | "complete" = "inactive";
    set((s) => {
      if (!s.campaignScript) {
        result = "inactive";
        return s;
      }
      if (!shouldRecordCampaignFollowupInScope(s.campaignScript, s.scopeKey)) {
        result = "inactive";
        return s;
      }
      const next = applyCampaignFollowupReply(s.campaignScript, text);
      result = next.result;
      if (next.state === s.campaignScript) return s;
      writeCampaignScript(next.state);
      notifyIfFollowupsReady(s.campaignScript, next.state);
      return { campaignScript: next.state };
    });
    return result;
  },
  skipCurrentCampaignFollowup: () => {
    let result: "inactive" | "pending" | "complete" = "inactive";
    set((s) => {
      if (!s.campaignScript) {
        result = "inactive";
        return s;
      }
      const next = applySkipCurrentCampaignFollowup(s.campaignScript);
      result = next.result;
      if (next.state === s.campaignScript) return s;
      writeCampaignScript(next.state);
      notifyIfFollowupsReady(s.campaignScript, next.state);
      return { campaignScript: next.state };
    });
    return result;
  },
  skipCampaignFollowups: () =>
    set((s) => {
      if (!s.campaignScript) return s;
      if (s.campaignScript.followupsCompleted) {
        reannounceFollowupsReady(s.campaignScript);
        return s;
      }
      const campaignScript = markFollowupsSkipped(s.campaignScript);
      writeCampaignScript(campaignScript);
      notifyIfFollowupsReady(s.campaignScript, campaignScript);
      return { campaignScript };
    }),
  continueCampaignFollowups: () =>
    set((s) => {
      if (!s.campaignScript) return s;
      if (s.campaignScript.followupsCompleted) {
        reannounceFollowupsReady(s.campaignScript);
        return s;
      }
      const campaignScript = applyContinueCampaignFollowups(s.campaignScript);
      writeCampaignScript(campaignScript);
      notifyIfFollowupsReady(s.campaignScript, campaignScript);
      return { campaignScript };
    }),
  bindCampaignProjectId: (projectId) =>
    set((s) => {
      if (!s.campaignScript) return s;
      const campaignScript = bindCampaignScriptProjectId(s.campaignScript, projectId);
      writeCampaignScript(campaignScript);
      return { campaignScript };
    }),
  consumeCampaignAdviceRound: () => {
    let result: "ok" | "exhausted" | "inactive" = "inactive";
    set((s) => {
      if (!s.campaignScript) {
        result = "inactive";
        return s;
      }
      const next = consumeAdviceRound(s.campaignScript);
      result = next.result;
      if (next.result === "exhausted") return s;
      writeCampaignScript(next.state);
      return { campaignScript: next.state };
    });
    return result;
  },
  markCampaignBuildStartedAnnounced: () =>
    set((s) => {
      if (!s.campaignScript || s.campaignScript.buildStartedAnnounced) return s;
      const campaignScript = markBuildStartedAnnounced(s.campaignScript);
      writeCampaignScript(campaignScript);
      return { campaignScript };
    }),
}));

/**
 * Effective powers for callers outside React (event handlers, the builder
 * composer). Components use `useOpenClawPowers` so they re-render on a change.
 */
export function readOpenClawPowers(): OpenClawPowers {
  const { editEnabled, powersOn, grantedPowers } = useOpenClawStore.getState();
  return resolveOpenClawPowers({ editEnabled, powersOn, granted: grantedPowers });
}

/**
 * An explicit read-only turn or a stop revokes pending automatic work,
 * including old replies and a mission waiting for its build result.
 */
export function revokeOpenClawBuildConsent(): void {
  clearMissionAwaitingResult();
  useOpenClawStore.setState((state) => ({
    armedMandate: null,
    armedContinuation: null,
    messages: state.messages.map((message) =>
      message.role === "user" && message.allowBuild === true
        ? { ...message, allowBuild: false }
        : message,
    ),
  }));
}

/** The live grant as ids, for the chat request body. */
export function readActiveOpenClawPowerIds(): OpenClawPowerId[] {
  const { editEnabled, powersOn, grantedPowers } = useOpenClawStore.getState();
  return activeOpenClawPowerIds({ editEnabled, powersOn, granted: grantedPowers });
}
