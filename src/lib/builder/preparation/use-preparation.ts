"use client";

/**
 * The client side of the build basis (byggunderlag, L5a PR L): mirrors the
 * Byggval store to the draft on the server and loads the draft back.
 *
 * - The store (`init-build-choices.ts`) stays the live truth for the choices;
 *   the other basis fields (prompt, theme, requirements, suggestions, sketch)
 *   live here and change through `update`.
 * - A customer change is saved as ONE `PUT` after the debounce, from the
 *   revision the client last saw (`baseRevision`). One request at a time; a
 *   change made while it runs goes out after it.
 * - `GET` loads the draft into the store, except after the customer's own
 *   change on this page: that change is saved on top instead.
 * - A stale save (409) stops the mirror in `stale` with the server's basis.
 *   Nothing is overwritten in either direction until `resolveStale` says
 *   which side wins.
 * - Alina only proposes (`suggestions`, `sketch`). A change from an older
 *   revision, or one the server turns away, becomes a proposal the customer
 *   can apply; it is never applied by itself.
 *
 * Only the preparation routes are called: never the brief, Alina or search
 * routes, and nothing polls (a `GET` runs on open, on `refresh` and when the
 * tab is shown again).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_INIT_BUILD_CHOICES,
  MAX_PAGE_COUNT_CHOICE,
  bindInitBuildChoicesToProject,
  editInitBuildChoices,
  getCurrentInitBuildChoices,
  getCustomerInitBuildChoices,
  normalizeInitDossierExclusions,
  restoreSubmittedInitBuildChoices,
  setCurrentInitBuildChoices,
  storedInitBuildChoicesSchema,
  subscribeInitBuildChoices,
  type InitBuildChoices,
} from "@/lib/builder/init-build-choices";
import { getPreparationSession } from "./preparation-session";
import { GALLERY_ID, offerGallery } from "./sketch-content";
import { sketchPalette } from "./sketch-sections";
import { toggleDossierPick } from "./dossier-picks";
import { PREPARATION_PROMPT_MAX_CHARS, preparationBasisSchema } from "./schema";
import type {
  CapacityReport,
  PreparationAuthor,
  PreparationBasisV1,
  PreparationConfirmation,
  PreparationEntry,
  PreparationFacts,
} from "./types";

/** Contract §2: one save per pause in the customer's changes. */
export const PREPARATION_SAVE_DEBOUNCE_MS = 800;

/**
 * A `keepalive` request body may be at most 64 KiB (Fetch standard); a larger
 * one is refused before it is sent. A save on leaving above this margin goes
 * as an ordinary request instead (it may not outlive the page, but it is sent).
 */
export const PREPARATION_KEEPALIVE_MAX_BYTES = 60_000;

/**
 * How long «Bekräfta och bygg» waits for the confirmation (#2255 N2). The
 * server reads the sketch's sources for at most 25 s before it refuses, so
 * this leaves room for that and the database. A confirmation that answers
 * after it is harmless: the same revision confirmed again writes nothing.
 */
export const PREPARATION_CONFIRM_TIMEOUT_MS = 40_000;

/** JSON with sorted keys and no `undefined`: two equal bases give equal text. */
function canonicalText(value: unknown): string {
  const canonical = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canonical);
    if (input && typeof input === "object") {
      return Object.fromEntries(Object.entries(input)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)]));
    }
    return input;
  };
  return JSON.stringify(canonical(value));
}

export type PreparationStatus = "idle" | "loading" | "saving" | "stale" | "error";

/** The fields a customer edits outside the store. The choices change only through the store. */
export type PreparationBasisPatch = Partial<
  Pick<PreparationBasisV1, "prompt" | "theme" | "requirements" | "suggestions" | "factSuggestions" | "sketch" | "sourcePhotos">
>;

/** What Alina may change: her own suggestions and the sketch, never a choice. */
export type PreparationAlinaPatch = Partial<Pick<PreparationBasisV1, "suggestions" | "sketch">>;

export type PreparationAlinaProposal = {
  id: string;
  /** The revision Alina's question was asked from (`null`: before the first draft). */
  baseRevision: number | null;
  patch: PreparationAlinaPatch;
};

/** A revision as the server holds it. */
export type PreparationServerBasis = { revision: number; digest: string; basis: PreparationBasisV1 };

export type PreparationConfirmResult =
  | { ok: true; confirmed: Omit<PreparationConfirmation, "startedBy">; capacity: CapacityReport }
  | { ok: false; reason: "unsaved" | "stale" | "error"; message: string }
  | { ok: false; reason: "capacity"; message: string; capacity: CapacityReport }
  /** #2256: this revision builds, or was built; a new build needs a changed basis. Nothing is read again. */
  | { ok: false; reason: "already_started"; message: string; startedBy: string | null }
  /** #2256: the sketch's component sources could not be read; nothing was confirmed. Try again. */
  | { ok: false; reason: "sources_unreadable"; message: string; items: string[] };

/** How `saveNow` went (pilot 2 F3: a question to Alina waits for it). */
export type PreparationSaveOutcome =
  | { status: "saved" }
  | { status: "stale" }
  | { status: "error"; message: string };

export interface PreparationController {
  status: PreparationStatus;
  /** The basis as the customer sees it now (the store's choices included). */
  basis: PreparationBasisV1;
  /** The last revision the server accepted, `null` before the first draft. */
  revision: number | null;
  digest: string | null;
  confirmed: PreparationConfirmation | null;
  facts: PreparationFacts | null;
  /** A change waits for its save. */
  dirty: boolean;
  /** In `stale`: the server's revision (`null` if the draft is gone). Resolve with `resolveStale`. */
  stale: PreparationServerBasis | null;
  error: string | null;
  proposals: PreparationAlinaProposal[];
  /** A customer edit of the non-store fields; saved after the debounce. */
  update(patch: PreparationBasisPatch): void;
  /**
   * Sends a waiting change now instead of after the debounce, and says how it
   * went: `stale` when another tab saved first, `error` when the waiting change
   * is not on the server (its message is the panel's own error text).
   */
  saveNow(): Promise<PreparationSaveOutcome>;
  /** Reads the draft again (the store follows unless the customer's change waits). */
  refresh(): Promise<void>;
  /** `server`: load the server's basis. `mine`: save this tab's basis on top of it. */
  resolveStale(keep: "server" | "mine"): void;
  /** Alina's change, from the revision her question was asked from. */
  submitAlinaChange(change: { baseRevision: number | null; patch: PreparationAlinaPatch }): Promise<"applied" | "proposal">;
  /**
   * Alina's change as a proposal only, whatever its revision: for what would
   * reach the build (the sketch), so it is never applied without the
   * customer's click (L5c PR N).
   */
  proposeAlinaChange(change: { baseRevision: number | null; patch: PreparationAlinaPatch }): void;
  /**
   * From the click on «Bekräfta och bygg» until the confirmation answers:
   * Alina's changes are proposals only, and a save of hers that lands after
   * the click is not confirmed (PR #2259 F2).
   */
  holdAlinaChanges(held: boolean): void;
  /** The server says this account can ask Alina here (the `GET`; configuration and audience, no call to her). */
  alinaAvailable: boolean;
  applyProposal(id: string, withGallery?: boolean): void;
  dismissProposal(id: string): void;
  /** Saves a waiting change, then confirms the saved revision. */
  confirm(acknowledgedCapacity?: string): Promise<PreparationConfirmResult>;
}

export interface UsePreparationOptions {
  projectId: string | null;
  /** Nothing is read, saved or listened to while false (the panel is closed). */
  enabled: boolean;
  entry?: PreparationEntry;
  /**
   * The guest's return (`PendingBuilderDraft.preparationSaveId`): when the
   * project has no draft yet, the first draft is saved at once with this id,
   * so a resent save writes the same revision.
   */
  resumeSaveId?: string | null;
  debounceMs?: number;
}

type ServerState = { revision: number | null; digest: string | null; basis: PreparationBasisV1 | null };

type View = {
  status: PreparationStatus;
  local: Omit<PreparationBasisV1, "choices">;
  choices: InitBuildChoices;
  server: ServerState;
  confirmed: PreparationConfirmation | null;
  facts: PreparationFacts | null;
  dirty: boolean;
  stale: PreparationServerBasis | null;
  error: string | null;
  proposals: PreparationAlinaProposal[];
  alinaAvailable: boolean;
};

/** `leaving`: the panel closes or unmounts; the waiting change is sent anyway. */
type FlushOptions = { leaving?: boolean };

type PutResult =
  | { kind: "ok"; revision: number; digest: string }
  | { kind: "stale"; current: PreparationServerBasis | null }
  | { kind: "error"; message: string; unanswered?: true };

export function emptyPreparationBasis(entry: PreparationEntry = "builder"): PreparationBasisV1 {
  return {
    version: 1,
    entry,
    prompt: "",
    choices: { ...DEFAULT_INIT_BUILD_CHOICES },
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals: [], tone: null, include: [], exclude: [] },
    suggestions: [],
    factSuggestions: { registerAddress: null },
    sketch: null,
  };
}

/**
 * The store's choices as the basis carries them: known fields only, in one
 * order (two equal sets compare equal), the page count within the first
 * build's limit, no card without its variant, no main action outside the picks.
 */
export function basisChoicesFromStore(choices: InitBuildChoices): InitBuildChoices {
  const dossierIds = choices.dossierIds?.length ? [...new Set(choices.dossierIds)] : undefined;
  const picks = normalizeInitDossierExclusions({
    ...(dossierIds && { dossierIds }),
    ...(choices.excludedDossierIds?.length && { excludedDossierIds: choices.excludedDossierIds }),
  });
  return {
    buildTarget: choices.buildTarget,
    siteType: choices.siteType,
    pageCount: Math.max(0, Math.min(Math.trunc(choices.pageCount) || 0, MAX_PAGE_COUNT_CHOICE)),
    complexity: choices.complexity,
    style: choices.style,
    colorMode: choices.colorMode,
    tone: choices.tone,
    ...(choices.hero && { hero: choices.hero }),
    ...(choices.variantId && { variantId: choices.variantId }),
    ...(choices.variantId && choices.inspirationTemplateId && { inspirationTemplateId: choices.inspirationTemplateId }),
    ...(picks.dossierIds && { dossierIds: picks.dossierIds }),
    ...(picks.excludedDossierIds && { excludedDossierIds: picks.excludedDossierIds }),
    ...(choices.primaryDossierId && dossierIds?.includes(choices.primaryDossierId) && { primaryDossierId: choices.primaryDossierId }),
  };
}

function choicesKey(choices: InitBuildChoices): string {
  return JSON.stringify(basisChoicesFromStore(choices));
}

function withoutChoices(basis: PreparationBasisV1): Omit<PreparationBasisV1, "choices"> {
  const { choices: _choices, ...rest } = basis;
  return rest;
}

function initialView(entry: PreparationEntry): View {
  return {
    status: "idle",
    local: withoutChoices(emptyPreparationBasis(entry)),
    choices: basisChoicesFromStore(getCurrentInitBuildChoices()),
    server: { revision: null, digest: null, basis: null },
    confirmed: null,
    facts: null,
    dirty: false,
    stale: null,
    error: null,
    proposals: [],
    alinaAvailable: false,
  };
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function messageOf(body: Record<string, unknown>, fallback: string): string {
  return typeof body.message === "string" && body.message ? body.message : fallback;
}

function readServerBasis(value: unknown): PreparationServerBasis | null {
  if (!value || typeof value !== "object") return null;
  const current = value as Record<string, unknown>;
  const basis = preparationBasisSchema.safeParse(current.basis);
  if (typeof current.revision !== "number" || typeof current.digest !== "string" || !basis.success) return null;
  return { revision: current.revision, digest: current.digest, basis: basis.data };
}

function readConfirmed(value: unknown): PreparationConfirmation | null {
  if (!value || typeof value !== "object") return null;
  const confirmed = (value as { confirmed?: unknown }).confirmed;
  return confirmed && typeof confirmed === "object" ? (confirmed as PreparationConfirmation) : null;
}

function preparationUrl(projectId: string, confirm = false): string {
  return `/api/projects/${encodeURIComponent(projectId)}/preparation${confirm ? "/confirm" : ""}`;
}

export function usePreparation({
  projectId,
  enabled,
  entry = "builder",
  resumeSaveId = null,
  debounceMs = PREPARATION_SAVE_DEBOUNCE_MS,
}: UsePreparationOptions): PreparationController {
  const [view, setView] = useState<View>(() => initialView(entry));
  const viewRef = useRef<View>(view);
  const publish = useCallback((patch: Partial<View>) => {
    viewRef.current = { ...viewRef.current, ...patch };
    setView(viewRef.current);
  }, []);

  /** Bumped on open, close and project change: an older answer is dropped. */
  const epochRef = useRef(0);
  const projectRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  /** Counts customer changes; a save that sent an older count leaves the newer ones dirty. */
  const editSeqRef = useRef(0);
  /** The id of the unacknowledged save and the basis it carries: a retry of the same basis resends the id. */
  const pendingSaveRef = useRef<{ id: string; key: string } | null>(null);
  const resumeRef = useRef<string | null>(resumeSaveId);
  /** The non-store fields the customer edited on this page (kept when a first draft arrives late). */
  const editedFieldsRef = useRef(new Set<keyof PreparationBasisPatch>());
  /** The choice fields the customer changed while the panel was open (merged onto a late first draft). */
  const editedChoiceFieldsRef = useRef(new Set<keyof InitBuildChoices>());
  /** The customer had changed the choices before the panel opened: then the store wins whole, as on a normal open. */
  const choicesChangedBeforeOpenRef = useRef(false);
  /** Set while the hook writes the store itself, so it is not read as the customer's change. */
  const applyingRef = useRef(false);
  /**
   * The basis of a save whose answer never came (a network error): the server
   * may hold it. A later 409 whose `current` is exactly this basis is this
   * page's own save, not another tab's.
   */
  const unansweredSaveRef = useRef<PreparationBasisV1 | null>(null);
  const flushRef = useRef<(options?: FlushOptions) => Promise<void>>(async () => {});
  /**
   * PR #2259 F2: set from the click on «Bekräfta och bygg» until the
   * confirmation has answered. Meanwhile Alina's change is a proposal, never a
   * save, so the confirmed revision is the one the customer saw. The count of
   * Alina's applied saves tells a save that landed after the click.
   */
  const alinaHoldRef = useRef<{ held: boolean; savesAtHold: number }>({ held: false, savesAtHold: 0 });
  const alinaSavesRef = useRef(0);

  useEffect(() => {
    if (resumeSaveId && viewRef.current.server.revision === null) resumeRef.current = resumeSaveId;
  }, [resumeSaveId]);

  const currentBasis = useCallback((): PreparationBasisV1 => ({
    ...viewRef.current.local,
    choices: basisChoicesFromStore(getCurrentInitBuildChoices()),
  }), []);

  /** The draft's choices into the store; they stay the customer's own (SM-144). */
  const loadChoicesIntoStore = useCallback((choices: InitBuildChoices) => {
    applyingRef.current = true;
    try {
      if (!restoreSubmittedInitBuildChoices(choices, { asCustomerChoice: true })) {
        const parsed = storedInitBuildChoicesSchema.safeParse(choices);
        if (parsed.success) setCurrentInitBuildChoices(parsed.data);
      }
    } finally {
      applyingRef.current = false;
    }
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const schedule = useCallback(() => {
    clearTimer();
    if (viewRef.current.status === "stale") return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void flushRef.current();
    }, debounceMs);
  }, [clearTimer, debounceMs]);

  const markDirty = useCallback(() => {
    editSeqRef.current += 1;
    publish({ dirty: true, choices: basisChoicesFromStore(getCurrentInitBuildChoices()) });
    schedule();
  }, [publish, schedule]);

  const put = useCallback(async (
    body: { baseRevision: number | null; saveId: string; by: PreparationAuthor; basis: PreparationBasisV1 },
    keepalive = false,
  ): Promise<PutResult> => {
    if (!projectId) return { kind: "error", message: "Projektet saknas." };
    const text = JSON.stringify(body);
    // A save sent while the panel closes may outlive the page, but only a
    // body under the keepalive limit is sent that way at all.
    const outlivesPage = keepalive && new TextEncoder().encode(text).byteLength <= PREPARATION_KEEPALIVE_MAX_BYTES;
    try {
      const response = await fetch(preparationUrl(projectId), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: text,
        ...(outlivesPage && { keepalive: true }),
      });
      const json = await readJson(response);
      if (response.ok && typeof json.revision === "number" && typeof json.digest === "string") {
        return { kind: "ok", revision: json.revision, digest: json.digest };
      }
      if (response.status === 409) return { kind: "stale", current: readServerBasis(json.current) };
      return { kind: "error", message: messageOf(json, "Underlaget kunde inte sparas.") };
    } catch {
      // No answer: the server may have saved it.
      return { kind: "error", message: "Underlaget kunde inte sparas. Kontrollera anslutningen.", unanswered: true };
    }
  }, [projectId]);

  /**
   * An accepted save whose answer came after its epoch: recorded only for the
   * same project and only forward (a newer revision this page already knows
   * wins). Revision, digest and the basis that was saved; nothing else.
   */
  const recordSavedRevision = useCallback((
    saved: { revision: number; digest: string },
    basis: PreparationBasisV1,
  ): boolean => {
    if (projectRef.current !== projectId) return false;
    const known = viewRef.current.server.revision;
    if (known !== null && known >= saved.revision) return false;
    publish({ server: { revision: saved.revision, digest: saved.digest, basis } });
    return true;
  }, [projectId, publish]);

  const flush = useCallback(async (options: FlushOptions = {}): Promise<void> => {
    clearTimer();
    if (!projectId || (!enabled && !options.leaving)) return;
    if (inFlightRef.current) {
      // One request at a time; the change goes out when this one has answered.
      await inFlightRef.current;
      // Another project's state may have replaced this one meanwhile.
      if (options.leaving && projectRef.current !== projectId) return;
      return flushRef.current(options);
    }
    const start = viewRef.current;
    if (!start.dirty || start.status === "stale") return;
    const parsed = preparationBasisSchema.safeParse(currentBasis());
    if (!parsed.success) {
      publish({ status: "error", error: "Underlaget innehåller ett val som inte kan sparas." });
      return;
    }
    const key = JSON.stringify(parsed.data);
    if (pendingSaveRef.current?.key !== key) {
      const resumeId = resumeRef.current;
      resumeRef.current = null;
      pendingSaveRef.current = { id: resumeId ?? crypto.randomUUID(), key };
    }
    const saveId = pendingSaveRef.current.id;
    const sentSeq = editSeqRef.current;
    const epoch = epochRef.current;
    // A save sent on leaving still lands in this project's state (a reopened
    // panel reads it); any other answer belongs to the epoch that sent it.
    const stillCurrent = () => (options.leaving ? projectRef.current === projectId : epoch === epochRef.current);
    publish({ status: "saving", error: null });
    const run = (async () => {
      const result = await put(
        { baseRevision: start.server.revision, saveId, by: "customer", basis: parsed.data },
        Boolean(options.leaving),
      );
      if (result.kind === "ok") unansweredSaveRef.current = null;
      if (result.kind === "error" && result.unanswered) unansweredSaveRef.current = parsed.data;
      if (!stillCurrent()) {
        // The panel closed meanwhile. An accepted save of this project still
        // moves the revision forward, so the next save (also the one sent on
        // leaving) starts from it; the basis and choices in the view stay.
        if (result.kind === "ok" && recordSavedRevision(result, parsed.data)) {
          if (pendingSaveRef.current?.id === saveId) pendingSaveRef.current = null;
          publish({
            dirty: editSeqRef.current !== sentSeq,
            ...(viewRef.current.status === "saving" && { status: "idle" as const }),
          });
        } else if (viewRef.current.status === "saving") {
          // A refused or lost save after closing: nothing is being saved any more.
          publish({ status: "idle" });
        }
        return;
      }
      if (result.kind === "ok") {
        pendingSaveRef.current = null;
        const dirty = editSeqRef.current !== sentSeq;
        publish({ status: "idle", server: { revision: result.revision, digest: result.digest, basis: parsed.data }, dirty, error: null });
        if (dirty) schedule();
        return;
      }
      if (result.kind === "stale") {
        // This page's own save whose answer was lost (or this very basis): the
        // server already holds it. Not another tab: take its revision quietly
        // and save what changed since on top of it.
        const current = result.current;
        const own = current && [unansweredSaveRef.current, parsed.data].some((basis) =>
          basis !== null && canonicalText(basis) === canonicalText(current.basis));
        if (current && own) {
          unansweredSaveRef.current = null;
          pendingSaveRef.current = null;
          const sameAsSent = canonicalText(current.basis) === canonicalText(parsed.data);
          const dirty = !sameAsSent || editSeqRef.current !== sentSeq;
          publish({ status: "idle", server: { revision: current.revision, digest: current.digest, basis: current.basis }, dirty, error: null });
          if (dirty) schedule();
          return;
        }
        clearTimer();
        publish({ status: "stale", stale: result.current, error: null });
        return;
      }
      publish({ status: "error", error: result.message });
    })();
    inFlightRef.current = run;
    try {
      await run;
    } finally {
      if (inFlightRef.current === run) inFlightRef.current = null;
    }
  }, [clearTimer, currentBasis, enabled, projectId, publish, put, recordSavedRevision, schedule]);

  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  const load = useCallback(async (): Promise<void> => {
    if (!projectId || !enabled) return;
    const epoch = epochRef.current;
    if (viewRef.current.server.revision === null && !viewRef.current.dirty) publish({ status: "loading", error: null });
    const keepStatus = (): PreparationStatus => {
      const status = viewRef.current.status;
      return status === "loading" ? "idle" : status;
    };
    let json: Record<string, unknown>;
    try {
      const response = await fetch(preparationUrl(projectId), { method: "GET" });
      json = await readJson(response);
      if (epoch !== epochRef.current) return;
      if (!response.ok) {
        const status = viewRef.current.status === "stale" ? "stale" : "error";
        publish({ status, error: messageOf(json, "Underlaget kunde inte läsas.") });
        return;
      }
    } catch {
      if (epoch !== epochRef.current) return;
      const status = viewRef.current.status === "stale" ? "stale" : "error";
      publish({ status, error: "Underlaget kunde inte läsas. Kontrollera anslutningen." });
      return;
    }
    const facts = (json.facts ?? null) as PreparationFacts | null;
    const alina = json.alina && typeof json.alina === "object" ? (json.alina as { available?: unknown }) : null;
    if ((alina?.available === true) !== viewRef.current.alinaAvailable) publish({ alinaAvailable: alina?.available === true });
    const draft = readServerBasis(json.draft);
    const current = viewRef.current;
    if (!draft) {
      publish({ facts, status: keepStatus(), error: null });
      // The guest's return: the first draft is saved at once, with the id kept over the sign-in.
      if (resumeRef.current && current.server.revision === null && !inFlightRef.current) {
        editSeqRef.current += 1;
        publish({ dirty: true });
        await flushRef.current();
      }
      return;
    }
    // A draft exists: a resend after the return would be a second save.
    resumeRef.current = null;
    const confirmed = readConfirmed(json.draft);
    if (current.dirty || inFlightRef.current || current.status === "stale") {
      // The customer's waiting change wins on this page; its save shows whether it is stale.
      if (current.server.revision === null && !inFlightRef.current && current.status !== "stale") {
        // The first answer came after the change: it is saved on top of this
        // draft, which keeps every field the customer has not edited here.
        const edited = Object.fromEntries([...editedFieldsRef.current].map((field) => [field, current.local[field]]));
        // The choices too: untouched, they are the draft's; changed in the open
        // panel, only those fields are the customer's (a new style or site
        // type drops the draft's variant and card); changed before the panel
        // opened, the store wins whole, as on a normal open.
        if (getCustomerInitBuildChoices() === undefined) {
          loadChoicesIntoStore(draft.basis.choices);
        } else if (!choicesChangedBeforeOpenRef.current && editedChoiceFieldsRef.current.size > 0) {
          const store = basisChoicesFromStore(getCurrentInitBuildChoices());
          const picked: Partial<InitBuildChoices> = Object.fromEntries(
            [...editedChoiceFieldsRef.current].map((field) => [field, store[field]]));
          const merged = editInitBuildChoices(draft.basis.choices, picked);
          // A variant (and its card) the customer picked in the same change
          // as a new style or site type is theirs: the edit rule only drops
          // the draft's own variant, never the one just chosen (PR M).
          if (picked.variantId) {
            merged.variantId = picked.variantId;
            if (picked.inspirationTemplateId) merged.inspirationTemplateId = picked.inspirationTemplateId;
          }
          loadChoicesIntoStore(merged);
        }
        publish({
          facts, confirmed, status: keepStatus(),
          local: { ...withoutChoices(draft.basis), ...edited },
          choices: basisChoicesFromStore(getCurrentInitBuildChoices()),
          server: { revision: draft.revision, digest: draft.digest, basis: draft.basis },
        });
        if (!timerRef.current) schedule();
        return;
      }
      publish({ facts, confirmed, status: keepStatus() });
      if (current.dirty && !timerRef.current && !inFlightRef.current && current.status !== "stale") schedule();
      return;
    }
    // The customer changed the choices since the last revision this page knew
    // (or, before any, on this page at all): theirs stay and are saved on top.
    const synced = current.server.basis?.choices;
    const store = getCurrentInitBuildChoices();
    const customerChanged = synced ? choicesKey(store) !== choicesKey(synced) : getCustomerInitBuildChoices() !== undefined;
    if (!customerChanged) loadChoicesIntoStore(draft.basis.choices);
    publish({
      facts,
      confirmed,
      status: "idle",
      error: null,
      local: withoutChoices(draft.basis),
      server: { revision: draft.revision, digest: draft.digest, basis: draft.basis },
      choices: basisChoicesFromStore(getCurrentInitBuildChoices()),
    });
    if (customerChanged && choicesKey(store) !== choicesKey(draft.basis.choices)) markDirty();
  }, [enabled, loadChoicesIntoStore, markDirty, projectId, publish, schedule]);

  /**
   * Close, unmount or project change: a fresh epoch drops every older answer,
   * and a change still in its debounce is sent now instead of lost. Only a
   * waiting timer counts, so StrictMode's extra mount and cleanup (nothing
   * waits yet) and the stale state (it keeps no timer) send nothing.
   */
  const leave = useCallback(() => {
    const waiting = timerRef.current !== null;
    epochRef.current += 1;
    clearTimer();
    const { dirty, status } = viewRef.current;
    if (waiting && dirty && status !== "stale") void flushRef.current({ leaving: true });
  }, [clearTimer]);

  // The store's choices belong to one project: B never saves A's (PR M).
  // Before the open effect, so a switch resets the store before B's draft loads.
  useEffect(() => {
    bindInitBuildChoicesToProject(projectId);
  }, [projectId]);

  // Open, close and project change.
  useEffect(() => {
    epochRef.current += 1;
    clearTimer();
    if (!enabled || !projectId) return;
    if (projectRef.current !== projectId) {
      // Another project's draft, proposals and waiting change are not this one's.
      const switched = projectRef.current !== null;
      projectRef.current = projectId;
      if (switched) {
        pendingSaveRef.current = null;
        editedFieldsRef.current.clear();
        editedChoiceFieldsRef.current.clear();
        viewRef.current = initialView(entry);
      }
    }
    if (viewRef.current.server.revision === null && !viewRef.current.dirty) {
      choicesChangedBeforeOpenRef.current = getCustomerInitBuildChoices() !== undefined;
    }
    void load();
    return leave;
  }, [clearTimer, enabled, entry, leave, load, projectId]);

  // The store is the live truth for the choices: the customer's change there is saved.
  useEffect(() => {
    if (!enabled || !projectId) return;
    return subscribeInitBuildChoices(() => {
      if (applyingRef.current) return;
      // A reset after a build start, or a hydrated order, is not the customer's change.
      if (!getCustomerInitBuildChoices()) return;
      const before = viewRef.current.choices;
      const after = basisChoicesFromStore(getCurrentInitBuildChoices());
      if (JSON.stringify(after) === JSON.stringify(before)) return;
      const local = viewRef.current.local;
      const sketch = local.sketch;
      if (sketch && after.colorMode !== before.colorMode && after.colorMode !== "auto") {
        const mode = after.colorMode;
        const palette = sketchPalette({ theme: local.theme, choices: after }, mode);
        const tokens = { ...sketch.tokens, mode, ...palette };
        if (!palette.background && mode !== sketch.tokens.mode) tokens.background = null;
        publish({ local: { ...local, sketch: { ...sketch, tokens } } });
        editedFieldsRef.current.add("sketch");
      }
      for (const field of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof InitBuildChoices>) {
        if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) editedChoiceFieldsRef.current.add(field);
      }
      markDirty();
    });
  }, [enabled, markDirty, projectId, publish]);

  // Another tab may have saved: read again when this one is shown. No polling.
  useEffect(() => {
    if (!enabled || !projectId || typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [enabled, load, projectId]);

  const update = useCallback((patch: PreparationBasisPatch) => {
    const local = { ...viewRef.current.local, ...patch };
    if (typeof patch.prompt === "string") local.prompt = patch.prompt.slice(0, PREPARATION_PROMPT_MAX_CHARS);
    for (const field of Object.keys(patch) as (keyof PreparationBasisPatch)[]) editedFieldsRef.current.add(field);
    publish({ local });
    markDirty();
  }, [markDirty, publish]);

  const saveNow = useCallback(async (): Promise<PreparationSaveOutcome> => {
    await flushRef.current();
    const { status, dirty, error } = viewRef.current;
    if (status === "stale") return { status: "stale" };
    // Only a change that is still waiting counts: an older read error leaves the saved draft as it is.
    if (status === "error" && dirty) return { status: "error", message: error ?? "Underlaget kunde inte sparas." };
    return { status: "saved" };
  }, []);

  const refresh = useCallback(() => load(), [load]);

  const resolveStale = useCallback((keep: "server" | "mine") => {
    const { stale, status } = viewRef.current;
    if (status !== "stale") return;
    const server: ServerState = stale
      ? { revision: stale.revision, digest: stale.digest, basis: stale.basis }
      : { revision: null, digest: null, basis: null };
    pendingSaveRef.current = null;
    if (keep === "server" && stale) {
      loadChoicesIntoStore(stale.basis.choices);
      publish({
        status: "idle", stale: null, dirty: false, error: null, server,
        local: withoutChoices(stale.basis),
        choices: basisChoicesFromStore(getCurrentInitBuildChoices()),
      });
      return;
    }
    // This tab's basis, saved on top of the revision it now knows.
    editSeqRef.current += 1;
    publish({ status: "idle", stale: null, dirty: true, error: null, server });
    void flushRef.current();
  }, [loadChoicesIntoStore, publish]);

  const submitAlinaChange = useCallback(async (
    { baseRevision, patch }: { baseRevision: number | null; patch: PreparationAlinaPatch },
  ): Promise<"applied" | "proposal"> => {
    const propose = (): "proposal" => {
      publish({ proposals: [...viewRef.current.proposals, { id: crypto.randomUUID(), baseRevision, patch }] });
      return "proposal";
    };
    const current = viewRef.current;
    // Asked from another revision, while the customer's change waits, or while the
    // customer confirms or the build starts: never applied by itself.
    if (!projectId || !enabled || alinaHoldRef.current.held || getPreparationSession().starting ||
        current.status === "stale" || current.dirty || inFlightRef.current ||
        baseRevision !== current.server.revision) {
      return propose();
    }
    const parsed = preparationBasisSchema.safeParse({ ...currentBasis(), ...patch });
    if (!parsed.success) return propose();
    const sentLocal = current.local;
    const epoch = epochRef.current;
    publish({ status: "saving" });
    const request = put({ baseRevision, saveId: crypto.randomUUID(), by: "alina", basis: parsed.data });
    const settled = request.then(() => undefined);
    inFlightRef.current = settled;
    let result: PutResult;
    try {
      result = await request;
    } finally {
      if (inFlightRef.current === settled) inFlightRef.current = null;
    }
    if (epoch !== epochRef.current) {
      // The panel closed meanwhile: an accepted save still moves this
      // project's revision forward (the next save starts from it), but the
      // change is not applied to the view; the customer gets it as a proposal.
      if (result.kind === "ok" && recordSavedRevision(result, parsed.data) && viewRef.current.status === "saving") {
        publish({ status: "idle" });
      }
      return propose();
    }
    if (result.kind !== "ok") {
      if (viewRef.current.status === "saving") publish({ status: "idle" });
      return propose();
    }
    // A field the customer edited while Alina's save ran keeps the customer's value.
    const local = { ...viewRef.current.local };
    if (patch.suggestions && local.suggestions === sentLocal.suggestions) local.suggestions = patch.suggestions;
    if ("sketch" in patch && local.sketch === sentLocal.sketch) local.sketch = patch.sketch ?? null;
    alinaSavesRef.current += 1;
    publish({ status: "idle", local, server: { revision: result.revision, digest: result.digest, basis: parsed.data } });
    return "applied";
  }, [currentBasis, enabled, projectId, publish, put, recordSavedRevision]);

  const holdAlinaChanges = useCallback((held: boolean) => {
    alinaHoldRef.current = { held, savesAtHold: alinaSavesRef.current };
  }, []);

  const proposeAlinaChange = useCallback((
    { baseRevision, patch }: { baseRevision: number | null; patch: PreparationAlinaPatch },
  ) => {
    const proposals = viewRef.current.proposals;
    if ("sketch" in patch && proposals.some((item) => "sketch" in item.patch)) return;
    publish({ proposals: [...proposals, { id: crypto.randomUUID(), baseRevision, patch }] });
  }, [publish]);

  const applyProposal = useCallback((id: string, withGallery = false) => {
    const proposal = viewRef.current.proposals.find((item) => item.id === id);
    if (!proposal) return;
    if (withGallery) {
      const current = getCurrentInitBuildChoices();
      if (!offerGallery(proposal.patch.sketch, current)) return;
      setCurrentInitBuildChoices(toggleDossierPick(current, GALLERY_ID));
    }
    publish({ proposals: viewRef.current.proposals.filter((item) => item.id !== id) });
    update(proposal.patch);
  }, [publish, update]);

  const dismissProposal = useCallback((id: string) => {
    publish({ proposals: viewRef.current.proposals.filter((item) => item.id !== id) });
  }, [publish]);

  const confirm = useCallback(async (acknowledgedCapacity?: string): Promise<PreparationConfirmResult> => {
    await flushRef.current();
    const hold = alinaHoldRef.current;
    if (hold.held && alinaSavesRef.current !== hold.savesAtHold) {
      // Alina's save that was already on its way landed after the click: the
      // customer has not seen that revision, so it is not confirmed.
      return { ok: false, reason: "stale", message: "Underlaget ändrades medan du bekräftade. Läs igenom det och bekräfta igen." };
    }
    const current = viewRef.current;
    const { revision, digest } = current.server;
    if (!projectId || current.dirty || current.status === "stale" || revision === null || !digest) {
      return { ok: false, reason: "unsaved", message: "Underlaget är inte sparat ännu." };
    }
    // Our own timer (not `AbortSignal.timeout`), so the panel is never locked longer than this.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), PREPARATION_CONFIRM_TIMEOUT_MS);
    try {
      const response = await fetch(preparationUrl(projectId, true), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision, digest, ...(acknowledgedCapacity && { acknowledgedCapacity }) }),
        signal: timeout.signal,
      });
      const json = await readJson(response);
      const message = messageOf(json, "Underlaget kunde inte bekräftas.");
      if (response.ok && json.confirmed && typeof json.confirmed === "object") {
        const confirmed = json.confirmed as Omit<PreparationConfirmation, "startedBy">;
        publish({ confirmed: { ...confirmed, startedBy: null } });
        return { ok: true, confirmed, capacity: json.capacity as CapacityReport };
      }
      if (response.status === 409 && json.error === "preparation_already_started") {
        return { ok: false, reason: "already_started", message,
          startedBy: typeof json.startedBy === "string" ? json.startedBy : null };
      }
      if (response.status === 503 && json.error === "preparation_sources_unreadable") {
        const items = Array.isArray(json.items) ? json.items.filter((item): item is string => typeof item === "string") : [];
        return { ok: false, reason: "sources_unreadable", message, items };
      }
      if (response.status === 409) {
        // Another writer saved after this tab: read again before a new confirmation.
        void load();
        return { ok: false, reason: "stale", message };
      }
      if (response.status === 422 && json.capacity) {
        return { ok: false, reason: "capacity", message, capacity: json.capacity as CapacityReport };
      }
      return { ok: false, reason: "error", message };
    } catch {
      return {
        ok: false,
        reason: "error",
        message: timeout.signal.aborted
          ? "Bekräftelsen svarade inte i tid, så inget bygge har startat. Försök igen."
          : "Underlaget kunde inte bekräftas. Kontrollera anslutningen.",
      };
    } finally {
      clearTimeout(timer);
    }
  }, [load, projectId, publish]);

  const basis = useMemo<PreparationBasisV1>(() => ({ ...view.local, choices: view.choices }), [view.local, view.choices]);

  return {
    status: view.status,
    basis,
    revision: view.server.revision,
    digest: view.server.digest,
    confirmed: view.confirmed,
    facts: view.facts,
    dirty: view.dirty,
    stale: view.stale,
    error: view.error,
    proposals: view.proposals,
    update,
    saveNow,
    refresh,
    resolveStale,
    submitAlinaChange,
    proposeAlinaChange,
    holdAlinaChanges,
    alinaAvailable: view.alinaAvailable,
    applyProposal,
    dismissProposal,
    confirm,
  };
}
