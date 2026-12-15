import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_INIT_BUILD_CHOICES,
  getCurrentInitBuildChoices,
  getCustomerInitBuildChoices,
  resetInitBuildChoices,
  resetInitBuildChoicesProjectForTests,
  setCurrentInitBuildChoices,
  type InitBuildChoices,
} from "@/lib/builder/init-build-choices";
import { applySketchOp, createEmptySketch } from "@/lib/alina-library/sketch/operations";
import type { PreparationBasisV1 } from "./types";
import {
  PREPARATION_CONFIRM_TIMEOUT_MS,
  PREPARATION_SAVE_DEBOUNCE_MS,
  emptyPreparationBasis,
  usePreparation,
  type UsePreparationOptions,
} from "./use-preparation";

const PROJECT = "proj_1";
const ROUTE = `/api/projects/${PROJECT}/preparation`;
/** Contract §8: preparing never calls these. */
const FORBIDDEN = [/\/api\/ai\/brief/, /\/api\/openclaw\//, /\/preparation\/alina/, /\/api\/templates\/search/];

type Call = { method: string; url: string; body?: Record<string, unknown> };
type Draft = { revision: number; basis: PreparationBasisV1; lastSaveId: string };

function digestOf(revision: number): string {
  return revision.toString(16).padStart(64, "0");
}

function respond(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function basisWith(choices: Partial<InitBuildChoices>, rest: Partial<PreparationBasisV1> = {}): PreparationBasisV1 {
  return { ...emptyPreparationBasis(), ...rest, choices: { ...DEFAULT_INIT_BUILD_CHOICES, ...choices } };
}

/** The preparation routes as L2 answers them: revisions, idempotent save ids, 409 with `current`. */
function fakeServer(initial?: { revision: number; basis: PreparationBasisV1 }) {
  const state: { draft: Draft | null; holdGet: boolean; holdPut: boolean; dropNextPutAnswer: boolean } = {
    draft: initial ? { ...initial, lastSaveId: "seed" } : null,
    holdGet: false,
    holdPut: false,
    dropNextPutAnswer: false,
  };
  const calls: Call[] = [];
  const heldGets: Array<() => void> = [];
  const heldPuts: Array<() => void> = [];
  /** The save is done when it arrives; only its answer waits (as a slow network). */
  const answer = (response: Response) => state.holdPut
    ? new Promise<Response>((resolve) => heldPuts.push(() => resolve(response)))
    : response;
  const getBody = () => ({
    draft: state.draft && {
      revision: state.draft.revision,
      digest: digestOf(state.draft.revision),
      basis: state.draft.basis,
      updatedBy: "customer",
      confirmed: null,
    },
    facts: { business: null, lastSetAt: null },
  });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, url, ...(body && { body }) });
    if (url === ROUTE && method === "GET") {
      if (!state.holdGet) return respond(200, getBody());
      // Answered later, with the server's state at answer time.
      return new Promise<Response>((resolve) => heldGets.push(() => resolve(respond(200, getBody()))));
    }
    if (url === ROUTE && method === "PUT" && body) {
      const current = state.draft;
      const sameSave = current && current.lastSaveId === body.saveId &&
        JSON.stringify(current.basis) === JSON.stringify(body.basis);
      if (sameSave) return answer(respond(200, { revision: current.revision, digest: digestOf(current.revision) }));
      if ((current?.revision ?? null) !== body.baseRevision) {
        return answer(respond(409, {
          error: "preparation_stale",
          message: "Underlaget har ändrats sedan det lästes. Läs in det igen.",
          current: current && { revision: current.revision, digest: digestOf(current.revision), basis: current.basis },
        }));
      }
      const revision = (current?.revision ?? 0) + 1;
      state.draft = { revision, basis: body.basis as PreparationBasisV1, lastSaveId: String(body.saveId) };
      if (state.dropNextPutAnswer) {
        state.dropNextPutAnswer = false;
        throw new TypeError("network");
      }
      return answer(respond(200, { revision, digest: digestOf(revision) }));
    }
    if (url === `${ROUTE}/confirm` && method === "POST" && body && state.draft) {
      if (body.revision !== state.draft.revision) return respond(409, { error: "preparation_stale", message: "stale" });
      return respond(200, {
        confirmed: { revision: state.draft.revision, digest: digestOf(state.draft.revision), id: "confirmed_1" },
        capacity: { transport: "init-choices", items: [], digest: digestOf(99) },
      });
    }
    return respond(404, { error: "not_found" });
  });
  return {
    state,
    calls,
    fetchMock,
    puts: () => calls.filter((call) => call.method === "PUT"),
    releaseGets: () => heldGets.splice(0).forEach((release) => release()),
    releasePuts: () => heldPuts.splice(0).forEach((release) => release()),
  };
}

function open(options: Partial<UsePreparationOptions> = {}) {
  return renderHook((props: UsePreparationOptions) => usePreparation(props), {
    initialProps: { projectId: PROJECT, enabled: true, ...options },
  });
}

/** Lets the timers and every answered fetch run. */
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function customerPicks(choices: Partial<InitBuildChoices>) {
  act(() => {
    setCurrentInitBuildChoices({ ...getCurrentInitBuildChoices(), ...choices });
  });
}

let server: ReturnType<typeof fakeServer>;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetInitBuildChoices();
  // Every test: only the preparation routes were called.
  for (const call of server?.calls ?? []) {
    expect(call.url.startsWith(ROUTE)).toBe(true);
    for (const pattern of FORBIDDEN) expect(call.url).not.toMatch(pattern);
  }
});

function startServer(initial?: { revision: number; basis: PreparationBasisV1 }) {
  server = fakeServer(initial);
  vi.stubGlobal("fetch", server.fetchMock);
  return server;
}

describe("usePreparation: the mirror (prov 4)", () => {
  it("saves a burst of store changes as one PUT after the debounce, from the revision it last saw", async () => {
    startServer();
    const { result } = open();
    await settle();
    expect(server.calls.map(({ method }) => method)).toEqual(["GET"]);

    customerPicks({ style: "warm" });
    await settle(300);
    customerPicks({ style: "bold", siteType: "landing" });
    await settle(PREPARATION_SAVE_DEBOUNCE_MS - 1);
    expect(server.puts()).toHaveLength(0);
    await settle(1);

    expect(server.puts()).toHaveLength(1);
    const first = server.puts()[0].body!;
    expect(first).toMatchObject({ baseRevision: null, by: "customer" });
    expect(first.saveId).toMatch(/^[0-9a-f-]{36}$/);
    expect((first.basis as PreparationBasisV1).choices).toMatchObject({ style: "bold", siteType: "landing" });
    expect(result.current).toMatchObject({ status: "idle", revision: 1, dirty: false });

    customerPicks({ tone: "warm" });
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(2);
    expect(server.puts()[1].body).toMatchObject({ baseRevision: 1 });
    expect(result.current.revision).toBe(2);
  });

  it("saves a non-store field the same way, once", async () => {
    startServer();
    const { result } = open();
    await settle();
    act(() => result.current.update({ prompt: "En hemsida för ett kafé" }));
    act(() => result.current.update({ requirements: { goals: ["Fler bokningar"], tone: null, include: [], exclude: [] } }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body!.basis).toMatchObject({
      prompt: "En hemsida för ett kafé",
      requirements: { goals: ["Fler bokningar"] },
    });
  });

  it("loads the draft into the store when the customer has changed nothing, and saves nothing", async () => {
    startServer({ revision: 3, basis: basisWith({ siteType: "landing", style: "warm" }, { prompt: "Kafé Lindgren" }) });
    const { result } = open();
    await settle();

    expect(getCurrentInitBuildChoices()).toMatchObject({ siteType: "landing", style: "warm" });
    expect(result.current).toMatchObject({ revision: 3, status: "idle", dirty: false });
    expect(result.current.basis.prompt).toBe("Kafé Lindgren");
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(0);
  });

  it("keeps the customer's own change from before the open and saves it on top of the draft", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    customerPicks({ style: "minimal" });
    const { result } = open();
    await settle();

    expect(getCurrentInitBuildChoices().style).toBe("minimal");
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({ baseRevision: 2, basis: { choices: { style: "minimal" } } });
    expect(result.current.revision).toBe(3);
  });

  it("does not let a late GET answer overwrite a change the customer made meanwhile", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }, { prompt: "Kafé Lindgren" }) });
    server.state.holdGet = true;
    open();
    await settle();
    customerPicks({ style: "editorial" });
    await act(async () => {
      server.releaseGets();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(getCurrentInitBuildChoices().style).toBe("editorial");
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    // Saved on top of the draft: the fields the customer did not touch are the draft's.
    expect(server.puts()[0].body).toMatchObject({
      baseRevision: 1,
      basis: { prompt: "Kafé Lindgren", choices: { style: "editorial" } },
    });
  });

  it("stops in stale with the server's basis on 409 and overwrites neither side", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    // Another tab saves revision 2.
    server.state.draft = { revision: 2, basis: basisWith({ style: "corporate" }), lastSaveId: "other-tab" };

    customerPicks({ style: "bold" });
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    expect(result.current.status).toBe("stale");
    expect(result.current.stale).toMatchObject({ revision: 2, basis: { choices: { style: "corporate" } } });
    expect(getCurrentInitBuildChoices().style).toBe("bold");
    expect(server.state.draft?.basis.choices.style).toBe("corporate");

    // No save while stale, however long the customer keeps choosing.
    customerPicks({ tone: "playful" });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    // Saving now says so (a question to Alina waits for it, pilot 2 F3).
    let outcome: Awaited<ReturnType<typeof result.current.saveNow>> | undefined;
    await act(async () => {
      outcome = await result.current.saveNow();
    });
    expect(outcome).toEqual({ status: "stale" });
    expect(server.puts()).toHaveLength(1);

    act(() => result.current.resolveStale("mine"));
    await settle();
    expect(server.puts()).toHaveLength(2);
    expect(server.puts()[1].body).toMatchObject({ baseRevision: 2, basis: { choices: { style: "bold", tone: "playful" } } });
    expect(result.current).toMatchObject({ status: "idle", revision: 3, stale: null });
  });

  it("loads the server's side into the store when the customer keeps it", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    server.state.draft = { revision: 2, basis: basisWith({ style: "corporate" }), lastSaveId: "other-tab" };
    customerPicks({ style: "bold" });
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(result.current.status).toBe("stale");

    act(() => result.current.resolveStale("server"));
    expect(getCurrentInitBuildChoices().style).toBe("corporate");
    expect(result.current).toMatchObject({ status: "idle", revision: 2, dirty: false });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
  });

  it("reads again when the tab is shown, and does not poll", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    open();
    await settle();
    await settle(10 * 60_000);
    expect(server.calls).toHaveLength(1);

    server.state.draft = { revision: 2, basis: basisWith({ style: "corporate" }), lastSaveId: "other-tab" };
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(server.calls.map(({ method }) => method)).toEqual(["GET", "GET"]);
    expect(getCurrentInitBuildChoices().style).toBe("corporate");
  });

  it("reads and saves nothing while closed", async () => {
    startServer();
    open({ enabled: false });
    customerPicks({ style: "warm" });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.calls).toHaveLength(0);
  });
});

describe("usePreparation: a first draft that answers after the customer's change (F1, #2250)", () => {
  const draftChoices = {
    siteType: "landing" as const,
    style: "warm" as const,
    variantId: "landing-warm",
    inspirationTemplateId: "XOMN4texeRO",
    dossierIds: ["gallery-lightbox"],
  };

  async function openWithHeldDraft() {
    startServer({ revision: 1, basis: basisWith(draftChoices, { prompt: "Kafé Lindgren" }) });
    server.state.holdGet = true;
    const hook = open();
    await settle();
    return hook;
  }

  async function release() {
    await act(async () => {
      server.releaseGets();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
  }

  it("keeps the draft's choices when the customer only edited a field outside the store", async () => {
    const { result } = await openWithHeldDraft();
    act(() => result.current.update({ prompt: "Ett kafé med uteservering" }));
    await release();

    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({
      baseRevision: 1,
      basis: { prompt: "Ett kafé med uteservering", choices: draftChoices },
    });
    expect(getCurrentInitBuildChoices()).toMatchObject(draftChoices);
  });

  it("takes only the choice the customer changed in the open panel; the rest come from the draft", async () => {
    await openWithHeldDraft();
    customerPicks({ tone: "playful" });
    await release();

    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({
      basis: { prompt: "Kafé Lindgren", choices: { ...draftChoices, tone: "playful" } },
    });
  });

  it("drops the draft's variant and card when the customer's change is a new style", async () => {
    await openWithHeldDraft();
    customerPicks({ style: "bold" });
    await release();

    const choices = (server.puts()[0].body!.basis as PreparationBasisV1).choices;
    expect(choices).toMatchObject({ siteType: "landing", style: "bold", dossierIds: ["gallery-lightbox"] });
    expect(choices).not.toHaveProperty("variantId");
    expect(choices).not.toHaveProperty("inspirationTemplateId");
  });

  it("keeps the whole store when the customer changed the choices before the panel opened, as on a normal open", async () => {
    customerPicks({ style: "minimal" });
    await openWithHeldDraft();
    customerPicks({ tone: "warm" });
    await release();

    const choices = (server.puts()[0].body!.basis as PreparationBasisV1).choices;
    expect(choices).toMatchObject({ siteType: "auto", style: "minimal", tone: "warm" });
    expect(choices).not.toHaveProperty("variantId");
  });
});

describe("usePreparation: a change in its debounce is saved on leaving (F2, #2250)", () => {
  it("saves at once on unmount", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result, unmount } = open();
    await settle();
    act(() => result.current.update({ prompt: "Sista ändringen" }));
    await settle(300);
    unmount();
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);

    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({ baseRevision: 1, basis: { prompt: "Sista ändringen" } });
  });

  it("saves at once when the panel closes, and the reopened panel knows the revision", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result, rerender } = open();
    await settle();
    act(() => result.current.update({ prompt: "Sista ändringen" }));
    rerender({ projectId: PROJECT, enabled: false });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    expect(result.current).toMatchObject({ revision: 2, dirty: false });

    rerender({ projectId: PROJECT, enabled: true });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
  });

  it("sends one PUT in StrictMode, none at mount", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result, unmount } = renderHook(() => usePreparation({ projectId: PROJECT, enabled: true }), { wrapper: StrictMode });
    await settle();
    expect(server.puts()).toHaveLength(0);
    act(() => result.current.update({ prompt: "Sista ändringen" }));
    unmount();
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
  });

  it("sends nothing on leaving while stale", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result, unmount } = open();
    await settle();
    server.state.draft = { revision: 2, basis: basisWith({ style: "corporate" }), lastSaveId: "other-tab" };
    customerPicks({ style: "bold" });
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(result.current.status).toBe("stale");
    act(() => result.current.update({ prompt: "Efter 409" }));
    unmount();
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
  });
});

describe("usePreparation: a save that answers after the panel closed (F7, #2250)", () => {
  /** A save is sent and its answer held; the customer changes again within the debounce. */
  async function saveInFlightThenChangeAgain() {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const hook = open();
    await settle();
    server.state.holdPut = true;
    act(() => hook.result.current.update({ prompt: "Första ändringen" }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    act(() => hook.result.current.update({ prompt: "Sista ändringen" }));
    return hook;
  }

  async function answerHeldSaves() {
    server.state.holdPut = false;
    await act(async () => {
      server.releasePuts();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
  }

  it("sends the change on unmount from the revision the held save got", async () => {
    const { unmount } = await saveInFlightThenChangeAgain();
    unmount();
    await answerHeldSaves();

    expect(server.puts()).toHaveLength(2);
    expect(server.puts()[1].body).toMatchObject({ baseRevision: 2, basis: { prompt: "Sista ändringen" } });
    expect(server.state.draft).toMatchObject({ revision: 3, basis: { prompt: "Sista ändringen" } });
  });

  it("shows no stale state when the closed panel opens again, and keeps the customer's latest basis", async () => {
    const { result, rerender } = await saveInFlightThenChangeAgain();
    rerender({ projectId: PROJECT, enabled: false });
    await answerHeldSaves();
    expect(server.puts()[1].body).toMatchObject({ baseRevision: 2 });

    rerender({ projectId: PROJECT, enabled: true });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(result.current).toMatchObject({ status: "idle", revision: 3, dirty: false, stale: null });
    expect(result.current.basis.prompt).toBe("Sista ändringen");
    expect(server.puts()).toHaveLength(2);
  });

  it("moves the revision forward for Alina's held save too, and gives her change back as a proposal", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result, rerender } = open();
    await settle();
    server.state.holdPut = true;
    const suggestion = { id: "s1", text: "Lägg till öppettider", by: "alina" as const };
    let alina: Promise<"applied" | "proposal"> | undefined;
    act(() => {
      alina = result.current.submitAlinaChange({ baseRevision: 1, patch: { suggestions: [suggestion] } });
    });
    act(() => result.current.update({ prompt: "Kundens ändring" }));
    rerender({ projectId: PROJECT, enabled: false });
    await answerHeldSaves();

    await expect(alina).resolves.toBe("proposal");
    expect(server.puts().map(({ body }) => [body!.by, body!.baseRevision])).toEqual([["alina", 1], ["customer", 2]]);
    expect(server.state.draft?.revision).toBe(3);

    rerender({ projectId: PROJECT, enabled: true });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(result.current).toMatchObject({ status: "idle", revision: 3, stale: null });
    expect(result.current.basis.suggestions).toEqual([]);
    expect(result.current.proposals).toEqual([expect.objectContaining({ patch: { suggestions: [suggestion] } })]);
  });
});

describe("usePreparation: the guest's return (prov 5)", () => {
  const resumeSaveId = "0b5c1f6e-8a3d-4c2b-9e7f-1a2b3c4d5e6f";

  it("saves the first draft once, with the save id kept over the sign-in", async () => {
    startServer();
    // ChatInterface restored the guest's choices from the pending draft.
    customerPicks({ siteType: "portfolio", style: "minimal" });
    const first = open({ resumeSaveId });
    await settle();

    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({
      baseRevision: null,
      saveId: resumeSaveId,
      by: "customer",
      basis: { choices: { siteType: "portfolio", style: "minimal" } },
    });
    expect(first.result.current.revision).toBe(1);

    // The panel mounts again (same return): the draft exists, so no second save.
    first.unmount();
    open({ resumeSaveId });
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
  });

  it("says when saving now leaves the change unsaved (pilot 2 F3)", async () => {
    startServer();
    const { result } = open();
    await settle();
    customerPicks({ style: "warm" });
    server.state.dropNextPutAnswer = true;
    let outcome: Awaited<ReturnType<typeof result.current.saveNow>> | undefined;
    await act(async () => {
      outcome = await result.current.saveNow();
    });
    expect(outcome).toEqual({ status: "error", message: "Underlaget kunde inte sparas. Kontrollera anslutningen." });
    expect(result.current).toMatchObject({ status: "error", dirty: true });
  });

  it("resends a lost answer with the same save id and gets the same revision", async () => {
    startServer();
    customerPicks({ style: "warm" });
    server.state.dropNextPutAnswer = true;
    const { result } = open({ resumeSaveId });
    await settle();
    expect(result.current.status).toBe("error");
    expect(server.state.draft?.revision).toBe(1);

    let outcome: Awaited<ReturnType<typeof result.current.saveNow>> | undefined;
    await act(async () => {
      outcome = await result.current.saveNow();
    });
    expect(outcome).toEqual({ status: "saved" });
    expect(server.puts().map(({ body }) => body!.saveId)).toEqual([resumeSaveId, resumeSaveId]);
    expect(result.current).toMatchObject({ status: "idle", revision: 1, dirty: false });
    expect(server.state.draft?.revision).toBe(1);
  });
});

describe("usePreparation: Alina proposes (prov 6)", () => {
  const suggestion = { id: "s1", text: "Lägg till öppettider", by: "alina" as const };

  it("keeps a sketch change as a proposal even from the current revision, and saves it only on the customer's click (L5c PR N)", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();

    act(() => result.current.proposeAlinaChange({ baseRevision: 2, patch: { sketch: null } }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(0);
    expect(result.current.proposals).toEqual([expect.objectContaining({ baseRevision: 2, patch: { sketch: null } })]);

    act(() => result.current.dismissProposal(result.current.proposals[0].id));
    expect(result.current.proposals).toEqual([]);
    expect(server.puts()).toHaveLength(0);
  });

  it("saves the gallery and the sketch together only on the explicit combined click", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    const step = applySketchOp(createEmptySketch(), { op: "add_part", kind: "section", title: "Studion", note: "Bildgalleri" }, "alina");
    if (!step.ok) throw new Error(step.reason);
    act(() => result.current.proposeAlinaChange({ baseRevision: 2, patch: { sketch: step.sketch } }));
    expect(result.current.basis.choices.dossierIds).toBeUndefined();
    act(() => result.current.applyProposal(result.current.proposals[0].id, true));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({
      by: "customer", baseRevision: 2,
      basis: { choices: { style: "warm", dossierIds: ["gallery-lightbox"] }, sketch: { parts: [{ title: "Studion" }] } },
    });
  });

  it("a first sketch on a draft without one is a proposal; the customer's click saves it with the sketch", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    expect(result.current.basis.sketch).toBeNull();

    const step = applySketchOp(createEmptySketch(), { op: "add_part", kind: "section", title: "Välkommen", route: "/" }, "alina");
    if (!step.ok) throw new Error(step.reason);
    act(() => result.current.proposeAlinaChange({ baseRevision: 2, patch: { sketch: step.sketch } }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(0);
    expect(result.current.basis.sketch).toBeNull();

    act(() => result.current.applyProposal(result.current.proposals[0].id));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({
      by: "customer",
      baseRevision: 2,
      basis: { sketch: { routes: [{ path: "/" }], parts: [{ title: "Välkommen", route: "/" }] } },
    });
    expect(result.current).toMatchObject({ revision: 3, dirty: false, proposals: [] });
  });

  it("reads from the GET whether this account can ask Alina, without asking her (L5c PR N)", async () => {
    startServer();
    const { result } = open();
    await settle();
    expect(result.current.alinaAvailable).toBe(false);

    const getBody = server.fetchMock.getMockImplementation()!;
    server.fetchMock.mockImplementationOnce(async (input, init) => {
      const response = await getBody(input, init);
      return respond(200, { ...(await response.json()), alina: { available: true } });
    });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.alinaAvailable).toBe(true);
  });

  it("turns a late change from an older revision into a proposal, without a request", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();

    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.submitAlinaChange({ baseRevision: 1, patch: { suggestions: [suggestion] } });
    });
    expect(outcome).toBe("proposal");
    expect(server.puts()).toHaveLength(0);
    expect(result.current.basis.suggestions).toEqual([]);
    expect(result.current.proposals).toEqual([expect.objectContaining({ baseRevision: 1, patch: { suggestions: [suggestion] } })]);

    // The customer applies it: one save, by the customer.
    act(() => result.current.applyProposal(result.current.proposals[0].id));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(1);
    expect(server.puts()[0].body).toMatchObject({ by: "customer", baseRevision: 2, basis: { suggestions: [suggestion] } });
    expect(result.current.proposals).toEqual([]);
  });

  it("saves a change from the current revision as Alina's, and proposes it when the server turns it away", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();

    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.submitAlinaChange({ baseRevision: 2, patch: { suggestions: [suggestion] } });
    });
    expect(outcome).toBe("applied");
    expect(server.puts()[0].body).toMatchObject({ by: "alina", baseRevision: 2 });
    expect(result.current.basis.suggestions).toEqual([suggestion]);
    expect(result.current.revision).toBe(3);

    // Another tab moved on: the server answers 409 and nothing is applied.
    server.state.draft = { revision: 4, basis: basisWith({ style: "corporate" }), lastSaveId: "other-tab" };
    const later = { ...suggestion, id: "s2", text: "Visa menyn" };
    await act(async () => {
      outcome = await result.current.submitAlinaChange({ baseRevision: 3, patch: { suggestions: [later] } });
    });
    expect(outcome).toBe("proposal");
    expect(result.current.basis.suggestions).toEqual([suggestion]);
    expect(result.current.status).toBe("idle");
    expect(getCurrentInitBuildChoices().style).toBe("warm");
  });

  it("proposes while the customer's own change waits", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    customerPicks({ style: "bold" });

    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.submitAlinaChange({ baseRevision: 2, patch: { suggestions: [suggestion] } });
    });
    expect(outcome).toBe("proposal");
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts().map(({ body }) => body!.by)).toEqual(["customer"]);
  });
});

describe("usePreparation: confirm", () => {
  it("saves the waiting change first, then confirms that revision", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    customerPicks({ style: "bold" });

    let confirmed: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    await act(async () => {
      confirmed = await result.current.confirm();
    });
    expect(server.calls.map(({ method }) => method)).toEqual(["GET", "PUT", "POST"]);
    expect(server.calls[2].body).toEqual({ revision: 2, digest: digestOf(2) });
    expect(confirmed).toMatchObject({ ok: true, confirmed: { revision: 2 } });
    expect(result.current.confirmed).toMatchObject({ revision: 2, startedBy: null });
  });

  it("saves no late Alina change during the confirmation, and confirms the revision the customer saw (PR #2259 F2)", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    const suggestion = { id: "s1", text: "Lägg till öppettider", by: "alina" as const };

    // The click: from here Alina's change is a proposal, never a save.
    act(() => result.current.holdAlinaChanges(true));
    let outcome: string | undefined;
    let confirmed: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    await act(async () => {
      const late = result.current.submitAlinaChange({ baseRevision: 2, patch: { suggestions: [suggestion] } });
      confirmed = await result.current.confirm();
      outcome = await late;
    });
    act(() => result.current.holdAlinaChanges(false));

    expect(outcome).toBe("proposal");
    expect(server.puts()).toHaveLength(0);
    expect(server.calls.at(-1)).toMatchObject({ method: "POST", body: { revision: 2, digest: digestOf(2) } });
    expect(confirmed).toMatchObject({ ok: true, confirmed: { revision: 2 } });
    expect(result.current.revision).toBe(2);
    // Nothing is cut silently: her change waits for the customer.
    expect(result.current.proposals).toEqual([expect.objectContaining({ patch: { suggestions: [suggestion] } })]);
  });

  it("does not confirm a revision Alina saved after the click (PR #2259 F2)", async () => {
    startServer({ revision: 2, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    server.state.holdPut = true;
    const suggestion = { id: "s1", text: "Lägg till öppettider", by: "alina" as const };
    let alina: Promise<"applied" | "proposal"> | undefined;
    act(() => {
      alina = result.current.submitAlinaChange({ baseRevision: 2, patch: { suggestions: [suggestion] } });
    });

    // Her save was on its way when the customer clicked.
    act(() => result.current.holdAlinaChanges(true));
    let confirmed: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    await act(async () => {
      const confirming = result.current.confirm();
      server.releasePuts();
      confirmed = await confirming;
    });
    await expect(alina).resolves.toBe("applied");
    expect(confirmed).toMatchObject({ ok: false, reason: "stale" });
    expect(server.calls.filter((call) => call.method === "POST")).toHaveLength(0);

    // The customer sees the new revision and confirms again.
    act(() => result.current.holdAlinaChanges(false));
    act(() => result.current.holdAlinaChanges(true));
    await act(async () => {
      confirmed = await result.current.confirm();
    });
    expect(confirmed).toMatchObject({ ok: true, confirmed: { revision: 3 } });
  });
});

describe("usePreparation: review of #2250 taken in PR M", () => {
  afterEach(() => resetInitBuildChoicesProjectForTests());

  it("keeps the variant the customer chose in the same change as a new style, before the first draft answered", async () => {
    startServer({
      revision: 1,
      basis: basisWith({ siteType: "landing", style: "warm", variantId: "landing-warm", inspirationTemplateId: "XOMN4texeRO" }),
    });
    server.state.holdGet = true;
    open();
    await settle();
    customerPicks({ style: "bold", variantId: "landing-bold" });
    await act(async () => {
      server.releaseGets();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);

    const choices = (server.puts()[0].body!.basis as PreparationBasisV1).choices;
    expect(choices).toMatchObject({ siteType: "landing", style: "bold", variantId: "landing-bold" });
    // The draft's card belonged to the draft's variant.
    expect(choices).not.toHaveProperty("inspirationTemplateId");
    expect(getCurrentInitBuildChoices().variantId).toBe("landing-bold");
  });

  it("sends a save on leaving with keepalive only under the 64 kB limit, counted in bytes", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const small = open();
    await settle();
    act(() => small.result.current.update({ prompt: "Liten ändring" }));
    small.unmount();
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    const keepaliveOf = (index: number) =>
      (server.fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT")[index]![1] as RequestInit).keepalive;
    expect(keepaliveOf(0)).toBe(true);

    // 45 000 characters, 90 000 bytes: over the limit only when counted as bytes.
    const big = open();
    await settle();
    const long = Array.from({ length: 30 }, (_, index) => `${index}`.padEnd(500, "å"));
    act(() => big.result.current.update({ requirements: { goals: long, tone: null, include: long, exclude: long } }));
    big.unmount();
    await settle(10 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(2);
    expect(keepaliveOf(1)).toBeUndefined();
    expect(server.state.draft?.revision).toBe(3);
  });

  it("takes its own save whose answer was lost quietly instead of «changed in another tab» (F3)", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    server.state.dropNextPutAnswer = true;
    act(() => result.current.update({ prompt: "Första ändringen" }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(result.current.status).toBe("error");
    expect(server.state.draft?.revision).toBe(2);

    act(() => result.current.update({ prompt: "Andra ändringen" }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);

    expect(server.puts().map(({ body }) => body!.baseRevision)).toEqual([1, 1, 2]);
    expect(result.current).toMatchObject({ status: "idle", stale: null, revision: 3, dirty: false });
    expect(server.state.draft).toMatchObject({ revision: 3, basis: { prompt: "Andra ändringen" } });
  });

  it("still says «changed in another tab» when the server holds another basis", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result } = open();
    await settle();
    server.state.dropNextPutAnswer = true;
    act(() => result.current.update({ prompt: "Första ändringen" }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    server.state.draft = { revision: 3, basis: basisWith({ style: "corporate" }), lastSaveId: "other-tab" };
    act(() => result.current.update({ prompt: "Andra ändringen" }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(result.current.status).toBe("stale");
    expect(result.current.stale).toMatchObject({ revision: 3 });
  });

  it("does not stay in «Sparar…» when a refused save answers after the panel closed", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { result, rerender } = open();
    await settle();
    server.state.draft = { revision: 2, basis: basisWith({ style: "corporate" }), lastSaveId: "other-tab" };
    server.state.holdPut = true;
    act(() => result.current.update({ prompt: "Min ändring" }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(result.current.status).toBe("saving");

    rerender({ projectId: PROJECT, enabled: false });
    await act(async () => {
      server.releasePuts();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.status).toBe("idle");
  });

  it("resets the store's choices and the customer flag when the page moves to another project", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const { rerender } = open();
    await settle();
    customerPicks({ style: "bold", siteType: "landing" });
    rerender({ projectId: "proj_2", enabled: false });
    expect(getCurrentInitBuildChoices()).toEqual(DEFAULT_INIT_BUILD_CHOICES);
    expect(getCustomerInitBuildChoices()).toBeUndefined();
  });
});

// Review of #2255, N2: the confirmation has its own time limit, so the panel is
// never locked waiting for an answer that does not come.
describe("usePreparation: the confirmation's time limit", () => {
  it("gives up after the limit with a text that says nothing started, and a later click confirms again", async () => {
    startServer({ revision: 1, basis: basisWith({ style: "warm" }) });
    const serve = server.fetchMock.getMockImplementation()!;
    let hang = true;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (hang && String(input) === `${ROUTE}/confirm`) {
        server.calls.push({ method: "POST", url: String(input) });
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }
      return serve(input, init);
    }));
    const { result } = open();
    await settle();

    let answer: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    // Nothing in the view changes until it answers, so the call need not sit inside act().
    void result.current.confirm().then((value) => {
      answer = value;
    });
    await settle(PREPARATION_CONFIRM_TIMEOUT_MS - 1);
    expect(answer).toBeUndefined();
    await settle(1);
    expect(answer).toEqual({
      ok: false,
      reason: "error",
      message: "Bekräftelsen svarade inte i tid, så inget bygge har startat. Försök igen.",
    });

    hang = false;
    let again: Awaited<ReturnType<typeof result.current.confirm>> | undefined;
    await act(async () => {
      again = await result.current.confirm();
    });
    expect(again).toMatchObject({ ok: true, confirmed: { revision: 1 } });
  });
});
