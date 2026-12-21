/**
 * L5b PR M, prov 3: opening, choosing and colouring the preparation reads and
 * saves only the build basis and the static catalogs; nothing calls a model
 * (contract §8). Also the confirm bar: capacity notice, start from the
 * confirmed revision, the server's refusal, and Esc.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogResponse } from "@/components/builder/preview-panel/PreviewPanelDossiers.test-support";
import {
  DEFAULT_INIT_BUILD_CHOICES,
  getCurrentInitBuildChoices,
  resetInitBuildChoices,
  resetInitBuildChoicesProjectForTests,
  setCurrentInitBuildChoices,
} from "@/lib/builder/init-build-choices";
import {
  claimPreparationSession,
  closePreparationSession,
  getPreparationAlinaShown,
  getPreparationSession,
  openPreparationSession,
  reportPreparationStartRefusal,
  resumePreparationSession,
  takeSketchRequest,
} from "@/lib/builder/preparation/preparation-session";
import type { CustomerInitCatalogResponse } from "@/lib/builder/preparation/customer-init-catalog";
import { resetPreparationCatalogsForTests } from "@/lib/builder/preparation/use-preparation-catalogs";
import { emptyPreparationBasis, PREPARATION_SAVE_DEBOUNCE_MS } from "@/lib/builder/preparation/use-preparation";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import type { PreparationBasisV1 } from "@/lib/builder/preparation/types";
import type { DesignTheme } from "@/lib/builder/theme-presets";
import { publishWelcomeComposer, type WelcomeStartOptions } from "@/lib/builder/welcome-composer-bridge";
import { WelcomeStart } from "./WelcomeStart";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }) }));

const PROJECT = "proj_1";
const ROUTE = `/api/projects/${PROJECT}/preparation`;
/** Contract §8: preparing never calls these. */
const FORBIDDEN = [/\/api\/ai\/brief/, /\/api\/openclaw\//, /\/preparation\/alina/, /\/api\/templates\/search/];
/** Everything the open panel may read or write. */
const ALLOWED = [
  new RegExp(`^${ROUTE}(/confirm)?$`),
  /^\/api\/dossiers\/catalog$/,
  /^\/api\/builder\/init-catalog(\?|$)/,
  new RegExp(`^/api/projects/${PROJECT}/preferences$`),
  // Only after the confirmation said the revision already builds (#2256): the link to that build.
  new RegExp(`^/api/projects/${PROJECT}/chat$`),
];

const INIT_CATALOG: CustomerInitCatalogResponse = {
  success: true,
  scaffolds: [{
    siteType: "landing",
    scaffoldId: "landing-page",
    variants: [
      { id: "landing-warm", label: "Varm", motif: "Mjuka former", colorMode: "light",
        cards: [{ templateId: "tpl_a", title: "Kort A", still: "/a.png" }] },
      { id: "landing-bold", label: "Djärv", motif: "Stora rubriker", colorMode: "dark",
        cards: [{ templateId: "tpl_b", title: "Kort B", still: "/b.png" }] },
    ],
  }],
  suggestedDossierIds: ["gallery-lightbox"],
};

const DEFERRED_PAGE = {
  transport: "init-choices",
  items: [{ key: "pages", limit: 3, requested: 4, outcome: "deferred", ids: ["om-oss"], customerText: "Sidan Om oss byggs i nästa steg." }],
  digest: "c".repeat(64),
};

type Call = { method: string; url: string; body?: Record<string, unknown> };

function respond(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

type ServerOptions = {
  capacityFirst?: boolean;
  holdConfirm?: Promise<void>;
  confirmAnswer?: { status: number; body: unknown };
  /** L5c PR N: the GET says this account can ask Alina. */
  alina?: boolean;
  /** The one test that asks her: her route answers with this NDJSON and may be called. */
  alinaAnswer?: string;
};

function fakeServer(options: ServerOptions = {}) {
  let business: Record<string, unknown> | null = null;
  const state = { revision: 0, basis: null as PreparationBasisV1 | null, confirmations: 0 };
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, url, ...(body && { body }) });
    const digest = state.revision.toString(16).padStart(64, "0");
    if (url === ROUTE && method === "GET") {
      return respond(200, {
        draft: state.basis && { revision: state.revision, digest, basis: state.basis, updatedBy: "customer", confirmed: null },
        facts: { business, lastSetAt: business?.lastSetAt ?? null },
        alina: { available: options.alina === true },
      });
    }
    if (url === ROUTE && method === "PUT" && body) {
      if ((state.revision || null) !== body.baseRevision) return respond(409, { error: "preparation_stale", current: null });
      state.revision += 1;
      state.basis = body.basis as PreparationBasisV1;
      return respond(200, { revision: state.revision, digest: state.revision.toString(16).padStart(64, "0") });
    }
    if (url === `${ROUTE}/confirm` && method === "POST" && body) {
      if (options.holdConfirm) await options.holdConfirm;
      if (options.confirmAnswer) return respond(options.confirmAnswer.status, options.confirmAnswer.body);
      if (options.capacityFirst && body.acknowledgedCapacity !== DEFERRED_PAGE.digest) {
        return respond(422, { error: "preparation_capacity", message: "Allt ryms inte.", capacity: DEFERRED_PAGE });
      }
      state.confirmations += 1;
      return respond(200, {
        confirmed: { revision: state.revision, digest, id: `confirmed_${state.confirmations}` },
        capacity: options.capacityFirst ? DEFERRED_PAGE : { transport: "init-choices", items: [], digest: "0".repeat(64) },
      });
    }
    if (url === `${ROUTE}/alina` && method === "POST" && options.alinaAnswer !== undefined) {
      return new Response(options.alinaAnswer, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    if (url === "/api/dossiers/catalog") return respond(200, catalogResponse());
    if (url.startsWith("/api/builder/init-catalog")) return respond(200, INIT_CATALOG);
    if (url === `/api/projects/${PROJECT}/preferences`) {
      if (method === "PATCH" && body?.business) {
        business = { ...body.business, lastSetAt: "2026-12-01T10:00:00Z" };
      }
      return respond(200, { success: true, preferences: { business } });
    }
    if (url === `/api/projects/${PROJECT}/chat`) return respond(200, { chatId: "chat_started" });
    return respond(404, { error: "not_found" });
  });
  return { state, calls, fetchMock, options, puts: () => calls.filter((call) => call.method === "PUT") };
}

let server: ReturnType<typeof fakeServer>;

function startServer(options?: ServerOptions) {
  server = fakeServer(options);
  vi.stubGlobal("fetch", server.fetchMock);
  return server;
}

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderWelcome(designTheme: DesignTheme = "off") {
  const onDesignThemeChange = vi.fn();
  const props = (theme: DesignTheme) => ({
    preparation: { projectId: PROJECT, signedIn: true, onRequestSignIn: vi.fn() },
    hasPrefilledPrompt: false,
    designTheme: theme,
    onDesignThemeChange,
    themeLocked: false,
  });
  const view = render(<WelcomeStart {...props(designTheme)} />);
  return { ...view, onDesignThemeChange, setTheme: (theme: DesignTheme) => view.rerender(<WelcomeStart {...props(theme)} />) };
}

/** The row's own button; the label also stands, hidden, in the row's action names. */
function rowButton(label: string): HTMLElement {
  return screen.getAllByText(label)
    .map((element) => element.closest("button")!)
    .find((button) => !/^(Välj bort|Huvudknapp)/.test(button.textContent ?? ""))!;
}

let start: ReturnType<typeof vi.fn<(options?: WelcomeStartOptions) => void>>;

beforeEach(() => {
  vi.useFakeTimers();
  start = vi.fn<(options?: WelcomeStartOptions) => void>();
  publishWelcomeComposer({ draft: "Ett kafé i Malmö med uteservering", start, startPrepared: start });
  // The customer chose the site type in Byggförval before opening.
  setCurrentInitBuildChoices({ ...DEFAULT_INIT_BUILD_CHOICES, siteType: "landing" });
});

afterEach(() => {
  // Every test: only the basis, the static catalogs and the company facts were called.
  // The one test that asks Alina (pilot 2 F3) may call her route, after the customer's question only.
  const alinaRoute = `${ROUTE}/alina`;
  const asksAlina = server?.options.alinaAnswer !== undefined;
  for (const call of server?.calls ?? []) {
    if (asksAlina && call.url === alinaRoute && call.method === "POST") continue;
    for (const pattern of FORBIDDEN) expect(call.url).not.toMatch(pattern);
    expect(ALLOWED.some((pattern) => pattern.test(call.url))).toBe(true);
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  publishWelcomeComposer(null);
  closePreparationSession();
  resetInitBuildChoices();
  resetInitBuildChoicesProjectForTests();
  resetPreparationCatalogsForTests();
});

describe("PreparationPanel: no model call while preparing (prov 3)", () => {
  it("opens, picks, deselects, chooses an expression, a card and a palette with only basis and catalog requests", async () => {
    startServer();
    const { setTheme } = renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();

    // Opening reads and saves nothing else (no PUT on open, contract §3.2).
    expect(server.calls.map(({ method, url }) => `${method} ${url}`).sort()).toEqual([
      "GET /api/builder/init-catalog?siteType=landing",
      "GET /api/dossiers/catalog",
      `GET ${ROUTE}`,
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Varm/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Kort A/ }));
    fireEvent.click(rowButton("Klarna Checkout"));
    fireEvent.click(screen.getByRole("button", { name: "Välj bort Bildgalleri med lightbox" }));
    setTheme("blue");
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);

    expect(server.puts()).toHaveLength(1);
    const basis = server.puts()[0].body!.basis as PreparationBasisV1;
    expect(basis.choices).toMatchObject({
      siteType: "landing",
      variantId: "landing-warm",
      inspirationTemplateId: "tpl_a",
      dossierIds: ["klarna-checkout"],
      excludedDossierIds: ["gallery-lightbox"],
    });
    expect(basis.theme).toEqual({ designThemePreset: "blue", themeColors: null });
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("Sparat");

    // The company part reads the project's facts, nothing more.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Om företaget" }));
    await settle();
    expect(server.calls.some(({ url }) => url === `/api/projects/${PROJECT}/preferences`)).toBe(true);
    expect(start).not.toHaveBeenCalled();
  });

  it("drops the card when the customer changes the expression, and offers only that expression's cards", async () => {
    startServer();
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Varm/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Kort A/ }));
    expect(getCurrentInitBuildChoices().inspirationTemplateId).toBe("tpl_a");

    fireEvent.click(screen.getByRole("button", { name: /^Djärv/ }));
    await settle();
    expect(getCurrentInitBuildChoices()).toMatchObject({ variantId: "landing-bold" });
    expect(getCurrentInitBuildChoices()).not.toHaveProperty("inspirationTemplateId");
    const cards = screen.getByRole("list", { name: "Inspirationskort" });
    expect(within(cards).queryByText("Kort A")).toBeNull();
    expect(within(cards).getByText("Kort B")).toBeTruthy();
  });
});

describe("PreparationPanel: confirm and build", () => {
  it("shows the capacity notice, waits for the acknowledgement, then starts from the confirmed revision", async () => {
    startServer({ capacityFirst: true });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();

    fireEvent.click(screen.getByRole("button", { name: /Bekräfta och bygg/ }));
    await settle();
    // The composer's text was saved as the basis's prompt before the confirmation.
    expect(server.puts()[0].body!.basis).toMatchObject({ prompt: "Ett kafé i Malmö med uteservering" });
    expect(screen.getByText("Sidan Om oss byggs i nästa steg.")).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    const build = screen.getByRole("button", { name: /Bekräfta och bygg/ }) as HTMLButtonElement;
    expect(build.disabled).toBe(true);

    fireEvent.click(screen.getByRole("checkbox"));
    expect(build.disabled).toBe(false);
    fireEvent.click(build);
    await settle();

    const confirms = server.calls.filter(({ url }) => url === `${ROUTE}/confirm`);
    expect(confirms.at(-1)!.body).toMatchObject({ revision: 1, acknowledgedCapacity: DEFERRED_PAGE.digest });
    expect(start).toHaveBeenCalledExactlyOnceWith({ preparation: { revision: 1 } });
    expect(getPreparationSession().starting).toBe(true);

    // The hook is off once the build is handed over: a late store change saves nothing.
    const puts = server.puts().length;
    act(() => setCurrentInitBuildChoices({ ...getCurrentInitBuildChoices(), tone: "warm" }));
    await settle(5 * PREPARATION_SAVE_DEBOUNCE_MS);
    expect(server.puts()).toHaveLength(puts);
  });

  it("offers nothing to start while the composer cannot send", async () => {
    startServer();
    publishWelcomeComposer({ draft: "", start: null });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    expect((screen.getByRole("button", { name: /Bekräfta och bygg/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Skriv vad du vill bygga i chatten först/)).toBeTruthy();
  });

  it("shows the server's refusal of an already started build with a link, and starts nothing by itself", async () => {
    startServer();
    openPreparationSession(PROJECT);
    reportPreparationStartRefusal({
      reason: "preparation_already_started",
      message: "Ett bygge från den här bekräftelsen pågår redan eller är klart.",
      startedBy: "11111111-1111-4111-8111-111111111111",
      chatId: "chat_started",
      chatHref: "/builder?chatId=chat_started&project=proj_1",
    });
    renderWelcome();
    await settle(5 * PREPARATION_SAVE_DEBOUNCE_MS);

    expect(screen.getByRole("alert").textContent).toMatch(/redan startat/);
    expect(screen.getByRole("link", { name: "Öppna bygget" }).getAttribute("href")).toBe("/builder?chatId=chat_started&project=proj_1");
    expect(screen.getByRole("button", { name: /Bekräfta igen och bygg/ })).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  it("asks for a new confirmation after a changed basis, free and without a model", async () => {
    startServer();
    openPreparationSession(PROJECT);
    reportPreparationStartRefusal({
      reason: "preparation_unconfirmed_changes", message: "x", startedBy: null, chatId: null, chatHref: null,
    });
    renderWelcome();
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/bekräfta igen/);
    fireEvent.click(screen.getByRole("button", { name: /Bekräfta igen och bygg/ }));
    await settle();
    expect(start).toHaveBeenCalledExactlyOnceWith({ preparation: { revision: 1 } });
  });

  // Review of #2255, F-B: a text the chat would route elsewhere (a web address,
  // a video order) still starts from the basis; the plain start is off for it.
  it("starts from the basis when the chat would route the text elsewhere", async () => {
    startServer();
    publishWelcomeComposer({ draft: "Bygg som https://exempel.se", start: null, startPrepared: start });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    expect(screen.queryByText(/Skriv vad du vill bygga i chatten först/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Bekräfta och bygg/ }));
    await settle();
    expect(start).toHaveBeenCalledExactlyOnceWith({ preparation: { revision: 1 } });
  });

  it("locks choices, requirements and company facts while the confirmation runs (F-A)", async () => {
    let release!: () => void;
    startServer({ holdConfirm: new Promise<void>((resolve) => { release = resolve; }) });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Bekräfta och bygg/ }));
    await settle();

    // The confirmation waits: neither part can change the basis.
    const variant = screen.getByRole("button", { name: /^Varm/ });
    expect(variant.closest("fieldset[disabled]")).not.toBeNull();
    fireEvent.click(variant);
    expect(getCurrentInitBuildChoices()).not.toHaveProperty("variantId");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Om företaget" }));
    await settle();
    expect(screen.getByPlaceholderText(/Till exempel: fler bokningar/).closest("fieldset[disabled]")).not.toBeNull();
    expect(screen.getByLabelText("Telefon").closest("fieldset[disabled]")).not.toBeNull();

    await act(async () => release());
    await settle();
    expect(start).toHaveBeenCalledExactlyOnceWith({ preparation: { revision: 1 } });
  });

  it("confirms and starts once on a double click while the confirmation waits (F-D)", async () => {
    let release!: () => void;
    startServer({ holdConfirm: new Promise<void>((resolve) => { release = resolve; }) });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    const build = screen.getByRole("button", { name: /Bekräfta och bygg/ });
    fireEvent.click(build);
    fireEvent.click(build);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Bekräfta och bygg/ }));
    await act(async () => release());
    await settle();

    expect(server.calls.filter(({ url }) => url === `${ROUTE}/confirm`)).toHaveLength(1);
    // One start is one order: `useCreateChat` gives it one `x-build-request-id`.
    expect(start).toHaveBeenCalledExactlyOnceWith({ preparation: { revision: 1 } });
  });
});

// #2256: the confirmation itself can refuse an already started revision, or
// fail to read the sketch's sources. Neither reads the basis again in a loop.
describe("PreparationPanel: the confirmation's own refusals", () => {
  async function confirmOnce(confirmAnswer: { status: number; body: unknown }) {
    startServer({ confirmAnswer });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Bekräfta och bygg/ }));
    await settle();
    return () => server.calls.filter(({ method, url }) => method === "GET" && url === ROUTE).length;
  }

  it("shows 409 preparation_already_started like the start's refusal: a link, no new reading, no start", async () => {
    const reads = await confirmOnce({ status: 409, body: {
      error: "preparation_already_started",
      message: "Den här versionen av underlaget har redan börjat byggas.",
      confirmation: { id: "confirmed_1" },
      startedBy: "11111111-1111-4111-8111-111111111111",
    } });
    const readsAfter = reads();
    await settle(5 * PREPARATION_SAVE_DEBOUNCE_MS);

    expect(screen.getByRole("alert").textContent).toMatch(/redan startat/);
    expect(screen.queryByText(/ändrades medan du bekräftade/)).toBeNull();
    expect(screen.getByRole("link", { name: "Öppna bygget" }).getAttribute("href")).toBe("/builder?chatId=chat_started&project=proj_1");
    expect(getPreparationSession().refusal).toMatchObject({
      reason: "preparation_already_started", startedBy: "11111111-1111-4111-8111-111111111111", chatId: "chat_started",
    });
    // Nothing read again, nothing confirmed again by itself, nothing started.
    expect(reads()).toBe(readsAfter);
    expect(server.calls.filter(({ url }) => url === `${ROUTE}/confirm`)).toHaveLength(1);
    expect(start).not.toHaveBeenCalled();
  });

  it("shows 503 preparation_sources_unreadable with the parts and a try-again, and starts nothing", async () => {
    await confirmOnce({ status: 503, body: {
      error: "preparation_sources_unreadable",
      message: "Skissens komponenter kunde inte hämtas just nu, så inget bekräftades. Försök igen om en stund.",
      items: ["@magicui/marquee"],
    } });
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert).toMatch(/inget bekräftades/);
    expect(alert).toContain("@magicui/marquee");
    expect(alert).toMatch(/Försök igen/);
    expect(start).not.toHaveBeenCalled();
    // Trying again is the next step: the button is open.
    expect((screen.getByRole("button", { name: /Bekräfta och bygg/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});

// Review of #2255, N1: «Esc lämnar panelen utan start». While the confirmation
// runs the panel cannot be left, and a confirmation that answers after the
// panel was closed some other way starts nothing.
describe("PreparationPanel: leaving during the confirmation", () => {
  async function confirmHeld() {
    let release!: () => void;
    startServer({ holdConfirm: new Promise<void>((resolve) => { release = resolve; }) });
    const view = renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Bekräfta och bygg/ }));
    await settle();
    return { ...view, release: async () => { await act(async () => release()); await settle(); } };
  }

  it("keeps the panel on Esc and offers no way back while the confirmation runs", async () => {
    const { release } = await confirmHeld();
    fireEvent.keyDown(screen.getByRole("region", { name: "Förbered bygget" }), { key: "Escape" });
    expect(getPreparationSession().open).toBe(true);
    expect((screen.getByRole("button", { name: /Tillbaka till Bygg direkt/ }) as HTMLButtonElement).disabled).toBe(true);
    await release();
    // The customer stayed, so the confirmed basis starts.
    expect(start).toHaveBeenCalledExactlyOnceWith({ preparation: { revision: 1 } });
  });

  it("starts nothing when the panel was closed another way before the confirmation answered", async () => {
    const { release } = await confirmHeld();
    act(() => closePreparationSession());
    await release();
    expect(start).not.toHaveBeenCalled();
    expect(getPreparationSession().starting).toBe(false);
    // The confirmation itself went through: it is free and the customer can build later.
    expect(server.state.confirmations).toBe(1);
  });

  it("starts nothing when the panel unmounted before the confirmation answered", async () => {
    const { release, unmount } = await confirmHeld();
    unmount();
    await release();
    expect(start).not.toHaveBeenCalled();
  });

  it("starts nothing when the project changed before the confirmation answered", async () => {
    const { release } = await confirmHeld();
    act(() => claimPreparationSession("proj_other"));
    await release();
    expect(start).not.toHaveBeenCalled();
  });
});

// Follow-up after the browser check and the reviews of #2255, #2259 and #2260.
describe("PreparationPanel: follow-up after the browser check", () => {
  async function openPanel() {
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
  }

  it("releases the build only when the reviewed street has been saved and read back", async () => {
    startServer();
    server.state.revision = 1;
    server.state.basis = { ...emptyPreparationBasis(), prompt: "Ett kafé i Malmö", sketch: buildSketch([
      { op: "add_part", kind: "section", title: "Vi finns på Storgatan 7" },
    ], "Kafé") };
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Granska adress" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Fyll i tomma kontaktfält" }));
    expect((screen.getByLabelText("Gatuadress") as HTMLInputElement).value).toBe("Storgatan 7");
    const build = () => screen.getByRole("button", { name: /Bekräfta och bygg/ }) as HTMLButtonElement;
    expect(build().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Spara uppgifter" }));
    await settle();
    expect(server.calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      business: { contact: { address: { street: "Storgatan 7", postalCode: "", city: "" } } },
    });
    expect(screen.getByText(/Adressen som används i bygget är Storgatan 7/)).toBeTruthy();
    expect(build().disabled).toBe(false);
  });

  it("offers a decision before a sketch street can silently disappear from the build", async () => {
    startServer();
    server.state.revision = 1;
    server.state.basis = { ...emptyPreparationBasis(), prompt: "Ett kafé i Malmö", sketch: buildSketch([
      { op: "add_part", kind: "section", title: "Vi finns på Åvägen 14" },
    ], "Kafé") };
    await openPanel();
    const confirm = screen.getByRole("button", { name: /Bekräfta och bygg/ }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Granska adress" }));
    await settle();
    expect(screen.getByText("Från skissen · Åvägen 14")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fortsätt utan adress" }));
    expect(confirm.disabled).toBe(false);
    expect(server.state.confirmations).toBe(0);
  });

  it("says the level the build runs on, as the composer names it, and no price", async () => {
    startServer();
    publishWelcomeComposer({ draft: "Ett kafé i Malmö med uteservering", start, startPrepared: start, tierLabel: "Mellan" });
    await openPanel();
    const line = screen.getByText(/Bygget körs på nivån Mellan/).textContent ?? "";
    expect(line).toContain("Att bekräfta är gratis.");
    expect(line).not.toMatch(/\d/);
  });

  it("says no level when the composer does not name one", async () => {
    startServer();
    await openPanel();
    expect(screen.queryByText(/Bygget körs på nivån/)).toBeNull();
  });

  it.each([
    ["preparation_sources_changed", 409, /uppdaterats sedan du bekräftade/],
    ["preparation_sources_unreadable", 503, /Felet är vårt och inget har dragits/],
    ["preparation_not_latest", 409, /bekräftats på nytt/],
  ])("gives %s its own line with what to do, not the server's text", async (reason, _status, text) => {
    startServer();
    openPreparationSession(PROJECT);
    reportPreparationStartRefusal({ reason, message: "SERVERNS TEXT", startedBy: null, chatId: null, chatHref: null });
    renderWelcome();
    await settle();
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert).toMatch(text);
    expect(alert).not.toContain("SERVERNS TEXT");
    expect(screen.getByRole("button", { name: /Bekräfta igen och bygg/ })).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  it("lists what to change below the text when the plan refuses the sketch", async () => {
    startServer();
    openPreparationSession(PROJECT);
    reportPreparationStartRefusal({
      reason: "preparation_sketch_rejected", message: "SERVERNS TEXT", startedBy: null, chatId: null, chatHref: null,
      items: ["Sidan Galleri saknar innehåll.", "Bokningen kräver ett eget konto."],
    });
    renderWelcome();
    await settle();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/Ändra det som står nedan/);
    expect(within(alert).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Sidan Galleri saknar innehåll.",
      "Bokningen kräver ett eget konto.",
    ]);
  });

  it("says that changed company facts alone are no new basis for an already started build (#2255 N3)", async () => {
    startServer();
    openPreparationSession(PROJECT);
    reportPreparationStartRefusal({
      reason: "preparation_already_started", message: "x", startedBy: null, chatId: null, chatHref: null,
    });
    renderWelcome();
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/Ändrade företagsuppgifter räcker inte/);
  });

  it("focuses the panel without scrolling its heading against the card's edge", async () => {
    startServer();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await openPanel();
    const region = screen.getByRole("region", { name: "Förbered bygget" });
    expect(focus.mock.contexts).toContain(region);
    expect(focus.mock.calls[focus.mock.contexts.indexOf(region)]).toEqual([{ preventScroll: true }]);
    focus.mockRestore();
  });

  it("marks the company part's examples as examples, not filled-in values", async () => {
    startServer();
    await openPanel();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Om företaget" }));
    await settle();
    for (const label of ["Telefon", "E-post", "Organisationsnummer", "Gatuadress", "Postnummer", "Ort"]) {
      const input = screen.getByLabelText(label) as HTMLInputElement;
      expect(input.value).toBe("");
      expect(input.placeholder).toMatch(/^t\.ex\. /);
    }
  });
});

describe("PreparationPanel: keyboard", () => {
  it("leaves the panel with Esc, saves the waiting change and starts nothing", async () => {
    startServer();
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Varm/ }));
    const region = screen.getByRole("region", { name: "Förbered bygget" });
    fireEvent.keyDown(region, { key: "Escape" });
    await settle();

    expect(getPreparationSession().open).toBe(false);
    expect(server.puts()).toHaveLength(1);
    expect(start).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Förbered bygget" })).toBeNull();
    // Focus goes back to the button that opened the panel.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Förbered/ }));
  });
});

describe("Fri text → Alina", () => {
  const prompt = "Gör om https://exempel.se med en tydlig meny och uteservering.";
  const proposal = buildSketch([{ op: "add_part", kind: "section", title: "Lunchmeny" }], "Restaurang");
  proposal.tokens = { ...proposal.tokens, accent: "#147a71", fontHeading: "Playfair Display", motion: "minimal" };
  const alinaAnswer = [
    { type: "sketch", baseRevision: 1, sketch: proposal },
    { type: "done", usage: { lane: "fast", rounds: 1, toolCalls: 1, promptTokens: 1, completionTokens: 1, ms: 1 } },
  ].map((event) => JSON.stringify(event)).join("\n") + "\n";
  function welcome() {
    publishWelcomeComposer({ draft: prompt, start, startPrepared: start });
    return render(<StrictMode><WelcomeStart
      preparation={{ projectId: PROJECT, signedIn: true, onRequestSignIn: vi.fn(), freeform: true }}
      hasPrefilledPrompt themeLocked={false}
    /></StrictMode>);
  }
  const sketchButton = () => screen.getByRole("button", { name: "Gör en skiss med Alina" });
  const confirm = () => screen.getByRole("button", { name: "Bekräfta och bygg" }) as HTMLButtonElement;

  it("reopens the saved project from its sketch link without asking, saving or building", async () => {
    const url = window.location.href;
    try {
      startServer({ alina: true, alinaAnswer });
      server.state.revision = 3;
      server.state.basis = { ...emptyPreparationBasis(), prompt, sketch: proposal };
      window.history.replaceState(null, "", "/builder?project=" + PROJECT + "&skiss=1&buildMethod=freeform");
      welcome();
      await settle();
      expect(screen.getByText("Lunchmeny")).toBeTruthy();
      expect(server.calls.every((call) => call.method === "GET")).toBe(true);
      expect(start).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: /Tillbaka till Bygg direkt/ }));
      await settle();
      expect(window.location.search).not.toContain("skiss=");
      expect(window.location.search).toContain("buildMethod=freeform");
      fireEvent.click(sketchButton());
      await settle();
      expect(window.location.search).toContain("skiss=1");
      expect(server.calls.filter((call) => call.url === ROUTE + "/alina")).toHaveLength(0);
    } finally {
      window.history.replaceState(null, "", url);
    }
  });

  it("only starts on click and sends the ordinary draft directly without preparation", async () => {
    startServer();
    welcome();
    await settle();
    expect(sketchButton()).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Bygg direkt" }));
    expect(start.mock.calls).toEqual([[]]);
    expect(server.calls).toHaveLength(0);
  });

  it("saves the latest words, asks once, waits for application, and starts only the confirmed sketch", async () => {
    startServer({ alina: true, alinaAnswer });
    welcome();
    const latest = prompt + " Lägg till öppettider.";
    act(() => publishWelcomeComposer({ draft: latest, start, startPrepared: start }));
    fireEvent.click(sketchButton());
    await settle();
    const questions = () => server.calls.filter((call) => call.url === ROUTE + "/alina");
    expect(questions()).toHaveLength(1);
    expect(questions()[0].body?.question).toContain(latest);
    expect(server.calls.indexOf(server.puts()[0])).toBeLessThan(server.calls.indexOf(questions()[0]));
    expect(server.state.basis?.prompt).toBe(latest);
    expect(server.state.basis?.sketch).toBeNull();
    expect(screen.getByText("accentfärg #147a71")).toBeTruthy();
    expect(screen.getByText(/Rubriker i Playfair Display/)).toBeTruthy();
    expect(screen.getByText(/diskreta rörelser/)).toBeTruthy();
    expect(confirm().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Tillämpa" }));
    await settle(PREPARATION_SAVE_DEBOUNCE_MS);
    expect(screen.getByText("Lunchmeny")).toBeTruthy();
    expect(screen.getByText("accentfärg #147a71")).toBeTruthy();
    expect(server.state.basis?.sketch?.parts[0]?.title).toBe("Lunchmeny");
    expect(start).not.toHaveBeenCalled();
    expect(confirm().disabled).toBe(false);
    fireEvent.click(confirm());
    await settle();
    expect(questions()).toHaveLength(1);
    expect(start).toHaveBeenCalledWith({ preparation: { revision: server.state.revision } });
  });

  it("allows a return to direct build when Alina is unavailable and never contacts her", async () => {
    startServer();
    welcome();
    fireEvent.click(sketchButton());
    await settle();
    expect(screen.getByText(/Alina är inte tillgänglig/)).toBeTruthy();
    expect(confirm().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Tillbaka till Bygg direkt/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Bygg direkt" }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(server.state.confirmations).toBe(0);
  });

  it("keeps a long order, middle link and final request within their respective limits", async () => {
    startServer({ alina: true, alinaAnswer });
    welcome();
    const long = "Bygg en salong. " + "Beskrivning ".repeat(285) + "https://salong.se/hitta " +
      "Öppet ".repeat(600) + "Avsluta med kontakt.";
    act(() => publishWelcomeComposer({ draft: long, start, startPrepared: start }));
    fireEvent.click(sketchButton());
    await settle();
    expect(server.state.basis?.prompt).toBe(long);
    const sent = String(server.calls.find((c) => c.url === ROUTE + "/alina")?.body?.question);
    expect(sent.length).toBeLessThanOrEqual(4000);
    for (const word of ["Bygg en salong.", "https://salong.se/hitta", "Avsluta med kontakt."]) expect(sent).toContain(word);
    expect(screen.getByText(/Alina får ett utdrag/)).toBeTruthy();
  });

  it("asks the customer to shorten an order that cannot be saved in full", () => {
    startServer();
    welcome();
    act(() => publishWelcomeComposer({ draft: "x".repeat(20001), start, startPrepared: start }));
    expect((sketchButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/20 000 tecken/)).toBeTruthy();
    expect(server.calls).toHaveLength(0);
  });

  it("lets a guest sign in before requesting the sketch, including a full page return", async () => {
    startServer({ alina: true, alinaAnswer });
    const onRequestSignIn = vi.fn();
    const view = (signedIn: boolean) => <WelcomeStart hasPrefilledPrompt themeLocked={false}
      preparation={{ projectId: PROJECT, signedIn, onRequestSignIn, freeform: true }} />;
    const { rerender } = render(view(false));
    fireEvent.click(screen.getByRole("button", { name: "Logga in för att skissa med Alina" }));
    expect(onRequestSignIn).toHaveBeenCalledOnce();
    const id = getPreparationSession().resumeSaveId!;
    closePreparationSession();
    resumePreparationSession(id);
    rerender(view(true));
    await settle();
    const questions = () => server.calls.filter((call) => call.url === ROUTE + "/alina");
    expect(questions()).toHaveLength(0);
    fireEvent.click(sketchButton());
    await settle();
    expect(questions()).toHaveLength(1);
  });

  it("does not turn a restored draft or another project into permission to ask", () => {
    openPreparationSession(PROJECT, { sketchRequested: true });
    expect(takeSketchRequest("other")).toBe(false);
    expect(takeSketchRequest(PROJECT)).toBe(true);
    expect(takeSketchRequest(PROJECT)).toBe(false);
    closePreparationSession();
    resumePreparationSession("guest");
    claimPreparationSession(PROJECT);
    expect(takeSketchRequest(PROJECT)).toBe(false);
  });
});

describe("PreparationPanel: Alina's column (L5c PR N)", () => {
  it("shows the column only when the server says this account can ask her, without a request to her on open", async () => {
    startServer({ alina: true });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();

    expect(screen.getByRole("region", { name: "Förbered bygget" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Fråga Alina" })).toBeTruthy();
    // The composer points to the column instead of a second conversation.
    expect(getPreparationAlinaShown()).toBe(true);
    // Opening asked nothing of her (the afterEach checks every call against the forbidden routes).
    expect(server.calls.some((call) => call.url.includes("/preparation/alina"))).toBe(false);

    fireEvent.keyDown(screen.getByRole("region", { name: "Förbered bygget" }), { key: "Escape" });
    await settle();
    expect(getPreparationAlinaShown()).toBe(false);
  });

  it("saves the text written before «Förbered» into the draft before her question, not on open (pilot 2 F3)", async () => {
    const answer = [
      { type: "session", session: "t1" },
      { type: "answer", text: "Hej!" },
      { type: "done", usage: { lane: "fast", rounds: 1, toolCalls: 0, promptTokens: 1, completionTokens: 1, ms: 1 } },
    ].map((event) => JSON.stringify(event)).join("\n");
    startServer({ alina: true, alinaAnswer: `${answer}\n` });
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    // Opening still saves nothing (contract §3.2).
    expect(server.puts()).toHaveLength(0);

    fireEvent.change(screen.getByLabelText("Din fråga till Alina"), { target: { value: "Föreslå en första skiss" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Fråga Alina" }));
    });
    await settle();

    const order = server.calls.map(({ method, url }) => `${method} ${url}`);
    const put = order.indexOf(`PUT ${ROUTE}`);
    const question = order.indexOf(`POST ${ROUTE}/alina`);
    expect(put).toBeGreaterThanOrEqual(0);
    expect(question).toBeGreaterThan(put);
    // The draft Alina's route reads holds the customer's own text.
    expect((server.puts()[0].body!.basis as PreparationBasisV1).prompt).toBe("Ett kafé i Malmö med uteservering");
    expect(server.state.basis?.prompt).toBe("Ett kafé i Malmö med uteservering");
    expect(screen.getByText("Hej!")).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  it("hides the column outside her audience; the rest of the preparation works as before", async () => {
    startServer();
    renderWelcome();
    fireEvent.click(screen.getByRole("button", { name: /^Förbered/ }));
    await settle();
    expect(screen.queryByRole("heading", { name: "Fråga Alina" })).toBeNull();
    expect(getPreparationAlinaShown()).toBe(false);
    expect(screen.getByRole("button", { name: /Bekräfta och bygg/ })).toBeTruthy();
  });
});
