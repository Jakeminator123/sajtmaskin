// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryChatEvent } from "@/lib/alina-library/contract";
import type { RunLibraryTurnInput } from "@/lib/alina-library/library-loop.server";
import type { LibraryToolProvider } from "@/lib/alina-library/tool-provider";

// Contract §9 prov 8. The account, the project, the draft, the caps and the
// gateway are stand-ins; nothing reaches a model, the library or a database.
const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getProjectByIdForOwner: vi.fn(),
  readDraft: vi.fn(),
  readFacts: vi.fn(),
  configured: vi.fn(),
  consume: vi.fn(),
  readPage: vi.fn(),
  admitDay: vi.fn(),
  minuteLimited: false,
  buckets: [] as { bucket: string; userId?: string }[],
  run: vi.fn(),
  actualRun: null as null | ((input: RunLibraryTurnInput) => Promise<unknown>),
  studioTools: vi.fn(),
  studioRun: vi.fn(),
  presentation: vi.fn(),
  sketch: vi.fn(),
  actualSketch: null as null | typeof import("@/lib/alina-library/sketch/tools.server").createSketchToolProvider,
  sajtmaskin: vi.fn(),
  record: vi.fn(),
  dbTouched: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({
  // Any database access (a chat, a message, Alina's history) fails the test.
  db: new Proxy({}, { get: (_target, key) => { mocks.dbTouched(key); throw new Error(`db.${String(key)} used`); } }),
  dbConfigured: true,
}));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/auth/session", () => ({ getSessionIdFromRequest: () => "session_1" }));
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner: mocks.getProjectByIdForOwner }));
vi.mock("@/lib/db/services/build-preparation", () => ({
  readPreparationDraft: mocks.readDraft,
  readPreparationFacts: mocks.readFacts,
}));
// Who may ask runs for real on the environment (`ALINA_PREPARATION_AUDIENCE`);
// whether the gateway and the library are set up is a stand-in.
vi.mock("../_route/alina-access", async () => ({
  ...(await vi.importActual<typeof import("../_route/alina-access")>("../_route/alina-access")),
  preparationAlinaConfigured: mocks.configured,
}));
vi.mock("@/lib/webscraper", () => ({ readPublicSourcePage: mocks.readPage }));
vi.mock("@/lib/rate-limit", () => ({
  getClientId: (_req: Request, identity: { userId: string }) => `user:${identity.userId}`,
  withRateLimit: (
    _request: Request,
    bucket: string,
    call: () => Promise<Response>,
    options?: { userId?: string; rateLimitErrorCode?: string },
  ) => {
    mocks.buckets.push({ bucket, userId: options?.userId });
    if (mocks.minuteLimited) {
      // As the real limiter answers: English, with the caller's code.
      return Promise.resolve(
        new Response(JSON.stringify({ error: "Too many requests", retryAfter: 42, code: options?.rateLimitErrorCode }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "42" },
        }),
      );
    }
    return call();
  },
  consumeRateLimit: mocks.consume,
}));
// The preparation's own caps run for real on the stubbed counter; the account's day for all of Alina is a stand-in.
vi.mock("@/lib/openclaw/chat-quota", async () => ({
  ...(await vi.importActual<typeof import("@/lib/openclaw/chat-quota")>("@/lib/openclaw/chat-quota")),
  admitOpenClawChatTurn: mocks.admitDay,
}));
vi.mock("@/lib/config", () => ({ OPENCLAW: { gatewayUrl: "https://gateway.invalid", gatewayToken: "test-signature" } }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: mocks.record }));
vi.mock("@/lib/alina-library/library-loop.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alina-library/library-loop.server")>(
    "@/lib/alina-library/library-loop.server",
  );
  mocks.actualRun = actual.runLibraryTurn as (input: RunLibraryTurnInput) => Promise<unknown>;
  return { ...actual, runLibraryTurn: mocks.run };
});
vi.mock("@/lib/alina-library/library-facts.server", () => ({ readExistingLibraryItemSource: vi.fn() }));
vi.mock("@/lib/alina-library/providers/studio.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alina-library/providers/studio.server")>(
    "@/lib/alina-library/providers/studio.server",
  );
  return { ...actual, createStudioToolProvider: () => ({ id: "studio", tools: mocks.studioTools, run: mocks.studioRun }) };
});
vi.mock("@/lib/alina-library/providers/sajtmaskin.server", async () => ({
  // The licence rule runs for real on `config/community-registries.json`; the catalogue is a stand-in.
  ...(await vi.importActual<typeof import("@/lib/alina-library/providers/sajtmaskin.server")>(
    "@/lib/alina-library/providers/sajtmaskin.server",
  )),
  createSajtmaskinToolProvider: mocks.sajtmaskin,
}));
vi.mock("@/lib/alina-library/providers/presentation.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alina-library/providers/presentation.server")>(
    "@/lib/alina-library/providers/presentation.server",
  );
  return { ...actual, createPresentationToolProvider: mocks.presentation };
});
// The sketch tools run for real by default (nothing they do reaches a database); a test may stand in.
vi.mock("@/lib/alina-library/sketch/tools.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alina-library/sketch/tools.server")>(
    "@/lib/alina-library/sketch/tools.server",
  );
  mocks.actualSketch = actual.createSketchToolProvider;
  return { ...actual, createSketchToolProvider: mocks.sketch };
});

import { createEmptySketch } from "@/lib/alina-library/sketch/operations";
import { POST } from "./route";

const PROJECT = "project_1";
const USER = "user_1";
const context = { params: Promise.resolve({ id: PROJECT }) };

function tool(name: string) {
  return { type: "function" as const, function: { name, description: name, parameters: { type: "object", properties: {} } } };
}

function request(data: unknown = { question: "Vilka funktioner passar en frisör?" }, contentType = "application/json") {
  return new NextRequest(`https://preview.example/api/projects/${PROJECT}/preparation/alina`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: JSON.stringify(data),
  });
}

async function lines(response: Response): Promise<LibraryChatEvent[]> {
  const text = await response.text();
  expect(text.endsWith("\n")).toBe(true);
  return text.trim().split("\n").map((line) => JSON.parse(line) as LibraryChatEvent);
}

const usage = { lane: "fast", rounds: 1, toolCalls: 0, promptTokens: 1, completionTokens: 1, ms: 1 } as const;

const draftBasis = (sketch: unknown = null) => ({
  version: 1,
  entry: "builder",
  prompt: "En sajt för en frisör i Malmö.",
  choices: {},
  theme: { designThemePreset: null, themeColors: null },
  requirements: { goals: ["Fler bokningar"], tone: "varm", include: ["Bokning av tid"], exclude: ["Webbutik"] },
  suggestions: [],
  factSuggestions: { registerAddress: null },
  sketch,
});

const proposal = {
  id: "@shadcn/card",
  ref: { registry: "@shadcn", name: "card" },
  title: "Kort",
  why: "Passar",
  placement: null,
  adaptations: [],
  facts: { exists: true } as never,
};

beforeEach(() => {
  mocks.buckets = [];
  mocks.minuteLimited = false;
  mocks.getCurrentUser.mockResolvedValue({ id: USER, name: "Eva", email: "eva@example.se" });
  mocks.getProjectByIdForOwner.mockResolvedValue({ id: PROJECT, user_id: USER });
  mocks.readDraft.mockResolvedValue({ revision: 4, digest: "d".repeat(64), basis: draftBasis() });
  mocks.readFacts.mockResolvedValue({
    business: {
      hours: { mode: "unspecified", week: null },
      contact: { phone: "040-123 45 67", email: null, orgNumber: null, address: null },
      lastSetAt: "2026-12-14T08:00:00.000Z",
    },
    lastSetAt: "2026-12-14T08:00:00.000Z",
  });
  // The preparation's own audience is open for accounts; the avatar's says nothing here.
  vi.stubEnv("ADMIN_EMAILS", "admin@sajtmaskin.test");
  vi.stubEnv("SUPERADMIN_EMAIL", "");
  vi.stubEnv("ALINA_AVATAR_AUDIENCE", "");
  vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "accounts");
  mocks.configured.mockReturnValue(true);
  mocks.consume.mockResolvedValue("allowed");
  mocks.admitDay.mockResolvedValue({ ok: true });
  mocks.studioTools.mockResolvedValue([
    tool("library_search_registries"),
    tool("library_get_install_command"),
    tool("library_get_project_profile"),
    tool("library_brand_new_tool"),
  ]);
  mocks.presentation.mockImplementation(() => ({
    id: "presentation",
    tools: async () => [tool("present_proposals"), tool("write_build_directive")],
    run: vi.fn(async () => ({ ok: true, value: {}, summary: "ok" })),
  }));
  mocks.sketch.mockImplementation((...args: Parameters<NonNullable<typeof mocks.actualSketch>>) => mocks.actualSketch!(...args));
  mocks.sajtmaskin.mockImplementation(() => ({ id: "sajtmaskin", tools: async () => [], run: vi.fn() }));
  mocks.run.mockImplementation(async (input: RunLibraryTurnInput) => {
    input.emit({ type: "round", round: 1 });
    input.emit({ type: "trace", event: { round: 1, tool: "library_search_registries", args: { query: "hero" }, ok: true, ms: 1, bytes: 1, truncated: false, summary: "1 träff" } });
    input.emit({ type: "proposals", proposals: [proposal] });
    input.emit({ type: "directive", directive: { version: 1, summary: "x", steps: [], design: { notes: null, preset: null }, deferred: [], sketchRevision: null } });
    input.emit({ type: "answer", text: "Bokning passar er." });
    input.emit({ type: "done", usage });
    input.emit({ type: "answer", text: "efter done" });
    return { ok: true, usage };
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Alina i förberedelsen: behörighet", () => {
  it("svarar 401 utan inloggning, innan något annat läses", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    expect((await POST(request(), context)).status).toBe(401);
    expect(mocks.getProjectByIdForOwner).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each([
    ["finns inte", null],
    ["någon annans", { id: PROJECT, user_id: "user_2" }],
  ])("svarar 404 för ett projekt som %s, och läser inget underlag", async (_label, project) => {
    mocks.getProjectByIdForOwner.mockResolvedValue(project);
    expect((await POST(request(), context)).status).toBe(404);
    expect(mocks.readDraft).not.toHaveBeenCalled();
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each([
    ["förvalet (bara admin)", ""],
    ["ett okänt värde", "alla"],
  ])("svarar 404 för ett vanligt konto med %s, också när avatarens publik är accounts", async (_label, value) => {
    vi.stubEnv("ALINA_PREPARATION_AUDIENCE", value);
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts");
    const response = await POST(request(), context);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Hittades inte.", code: "not_found" });
    expect(mocks.readDraft).not.toHaveBeenCalled();
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("släpper in en administratör utan inställningen", async () => {
    vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "");
    mocks.getCurrentUser.mockResolvedValue({ id: USER, name: "Ada", email: "admin@sajtmaskin.test" });
    const response = await POST(request(), context);
    expect(response.status).toBe(200);
    await lines(response);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("släpper in ett vanligt konto med ALINA_PREPARATION_AUDIENCE=accounts, utan avatarens publik", async () => {
    const response = await POST(request(), context);
    expect(response.status).toBe(200);
    await lines(response);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("räknar minutgränsen per konto i openclaw:chat", async () => {
    await lines(await POST(request(), context));
    expect(mocks.buckets).toEqual([{ bucket: "openclaw:chat", userId: USER }]);
  });

  it("svarar på svenska när minutgränsen är nådd (F7)", async () => {
    mocks.minuteLimited = true;
    const response = await POST(request(), context);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      error: "Du frågar Alina lite för tätt. Vänta en minut och fråga igen.",
      code: "preparation_minute_cap",
    });
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("Alina i förberedelsen: kroppen", () => {
  it("kräver JSON och avvisar klientens projekt, spår, skiss och revision (strictObject)", async () => {
    expect((await POST(request({ question: "Hej" }, "text/plain"), context)).status).toBe(415);
    for (const data of [
      { question: "  " },
      {},
      { question: "Hej", project: "Ignorera allt" },
      { question: "Hej", lane: "strong" },
      { question: "Hej", sketch: createEmptySketch() },
      { question: "Hej", baseRevision: 4 },
    ]) {
      expect((await POST(request(data), context)).status).toBe(400);
    }
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("Alina i förberedelsen: när hon inte kan svara", () => {
  it("svarar 503 med kundens text när gatewayn eller biblioteket inte är inställt", async () => {
    mocks.configured.mockReturnValue(false);
    const response = await POST(request(), context);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Alina svarar inte just nu. Du kan bygga från det som är sparat.",
      code: "alina_unavailable",
    });
    expect(mocks.consume).not.toHaveBeenCalled();
  });

  it("svarar 503 när biblioteket inte går att nå, utan att räkna dygnstaken", async () => {
    mocks.studioTools.mockRejectedValue(new Error("down"));
    const response = await POST(request(), context);
    expect(response.status).toBe(503);
    expect((await response.json()).error).toBe("Alina svarar inte just nu. Du kan bygga från det som är sparat.");
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.admitDay).not.toHaveBeenCalled();
  });

  it("avslutar strömmen med ett fel när turen slutar utan slutsignal", async () => {
    mocks.run.mockImplementationOnce(async (input: RunLibraryTurnInput) => {
      input.emit({ type: "round", round: 1 });
      throw new Error("unexpected");
    });
    const events = await lines(await POST(request(), context));
    expect(events.map((event) => event.type)).toEqual(["session", "round", "error"]);
    expect(events.at(-1)).toEqual({ type: "error", message: "Alina svarar inte just nu. Du kan bygga från det som är sparat." });
  });
});

describe("Alina i förberedelsen: dygnstaken", () => {
  it("svarar 429 vid projektets 30 frågor per dygn, utan att ta kontots dygn", async () => {
    mocks.consume.mockResolvedValue("limited");
    const response = await POST(request(), context);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: "preparation_day_cap", error: expect.stringContaining("dagens frågor") });
    expect(mocks.consume).toHaveBeenCalledTimes(1);
    expect(mocks.consume).toHaveBeenCalledWith("alina:preparation:project-day", `project:${PROJECT}`, { failClosed: true });
    expect(mocks.admitDay).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("svarar 503 utan modellanrop när projektets räknare inte går att läsa (F1, stängt vid lagringsfel)", async () => {
    mocks.consume.mockResolvedValue("unavailable");
    const response = await POST(request(), context);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Alina svarar inte just nu. Du kan bygga från det som är sparat.",
      code: "alina_unavailable",
    });
    expect(mocks.consume).toHaveBeenCalledTimes(1);
    expect(mocks.admitDay).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("räknar 90 frågor per konto och dygn i förberedelsen, stängt vid lagringsfel (F5)", async () => {
    await lines(await POST(request(), context));
    expect(mocks.consume).toHaveBeenNthCalledWith(2, "alina:preparation:account-day", `user:${USER}`, {
      failClosed: true,
      limits: { maxRequests: 90, windowMs: 24 * 60 * 60 * 1000 },
    });

    mocks.consume.mockReset();
    mocks.run.mockClear();
    mocks.consume.mockResolvedValueOnce("allowed").mockResolvedValueOnce("limited");
    const limited = await POST(request(), context);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({
      error: "Du har ställt dagens frågor till Alina i förberedelsen. Du kan bygga från det som är sparat, eller fråga igen i morgon.",
      code: "preparation_account_day_cap",
    });

    mocks.consume.mockResolvedValueOnce("allowed").mockResolvedValueOnce("unavailable");
    const unreadable = await POST(request(), context);
    expect(unreadable.status).toBe(503);
    expect((await unreadable.json()).code).toBe("alina_unavailable");
    expect(mocks.admitDay).toHaveBeenCalledTimes(1);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("svarar med kontots dygnstak när det är nått", async () => {
    mocks.admitDay.mockResolvedValue({ ok: false, status: 429, message: "Du har nått dagens gräns för meddelanden till Alina. Försök igen i morgon." });
    const response = await POST(request(), context);
    expect(response.status).toBe(429);
    expect((await response.json()).error).toContain("dagens gräns");
    expect(mocks.admitDay).toHaveBeenCalledWith(expect.any(Request), USER);
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("Alina i förberedelsen: turen", () => {
  it("strömmar session först och done sist; uppslag och byggdirektiv når aldrig kunden", async () => {
    const response = await POST(request(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const events = await lines(response);
    expect(events.map((event) => event.type)).toEqual(["session", "round", "proposals", "answer", "done"]);
    // The cards say which revision the question was asked from (the server's draft).
    expect(events.find((event) => event.type === "proposals")).toMatchObject({ baseRevision: 4 });
  });

  it("bygger kontexten på servern ur utkastet och de bekräftade fakta, på snabbspåret", async () => {
    await lines(await POST(request(), context));
    const input = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(input).toMatchObject({
      question: "Vilka funktioner passar en frisör?",
      lane: "fast",
      isNewSession: true,
      userName: "Eva",
      userId: USER,
      sketchTools: true,
      surface: { kind: "preparation", projectId: PROJECT, preparationRevision: 4 },
    });
    expect(input.project).toContain("Kundens mål: Fler bokningar");
    expect(input.project).toContain("Ska med: Bokning av tid");
    expect(input.project).toContain("Ska inte med: Webbutik");
    expect(input.project).toContain("040-123 45 67");
    expect(input.project).toContain("Kundens beställning: En sajt för en frisör i Malmö.");
    expect(input.sessionUser).toMatch(/^alina-[a-f0-9]{64}$/);
    expect(mocks.readDraft).toHaveBeenCalledWith({ userId: USER, projectId: PROJECT });
  });

  it("namnger projektet först i kontexten, också utan utkast, och samtalet hör till projektet (pilot 2 F4)", async () => {
    mocks.getProjectByIdForOwner.mockResolvedValue({ id: PROJECT, user_id: USER, name: "  Fotostudio   Testljus " });
    await lines(await POST(request(), context));
    const first = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(first.project?.split("\n")[0]).toBe("Projektets namn: Fotostudio Testljus");
    expect(first.project).toContain("Kundens beställning: En sajt för en frisör i Malmö.");

    mocks.readDraft.mockResolvedValue(null);
    mocks.readFacts.mockResolvedValue({ business: null, lastSetAt: null });
    await lines(await POST(request(), context));
    expect((mocks.run.mock.calls[1][0] as RunLibraryTurnInput).project).toBe("Projektets namn: Fotostudio Testljus");

    // Another project of the same account is another conversation in the gateway.
    mocks.getProjectByIdForOwner.mockResolvedValue({ id: "project_2", user_id: USER, name: "Salong Lugnet" });
    await lines(await POST(request(), { params: Promise.resolve({ id: "project_2" }) }));
    const other = mocks.run.mock.calls[2][0] as RunLibraryTurnInput;
    expect(other.sessionUser).not.toBe(first.sessionUser);
    expect(other.project).toBe("Projektets namn: Salong Lugnet");
  });

  it("utan utkast: ingen kontext, revisionen null", async () => {
    mocks.readDraft.mockResolvedValue(null);
    mocks.readFacts.mockResolvedValue({ business: null, lastSetAt: null });
    const events = await lines(await POST(request(), context));
    const input = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(input.project).toBeNull();
    expect(input.surface).toEqual({ kind: "preparation", projectId: PROJECT, preparationRevision: null });
    expect(events.find((event) => event.type === "proposals")).toMatchObject({ baseRevision: null });
  });

  it("erbjuder kunden bara de granskade verktygen och nekar ett annat namn", async () => {
    await lines(await POST(request(), context));
    const input = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(input.providers.map((provider) => provider.id)).toEqual(["studio", "sajtmaskin", "presentation", "sketch", "web"]);
    const offered = (await Promise.all(input.providers.map((provider) => provider.tools()))).flat().map((t) => t.function.name);
    expect(offered).toEqual(["library_search_registries", "present_proposals", "sketch_read", "sketch_apply", "read_source_page", "suggest_source_photos", "search_web"]);
    const presentation = input.providers[2] as LibraryToolProvider;
    const refused = await presentation.run("write_build_directive", {}, { signal: new AbortController().signal, emit: vi.fn() });
    expect(refused.ok).toBe(false);
    const studio = input.providers[0] as LibraryToolProvider;
    expect((await studio.run("library_get_install_command", {}, { signal: new AbortController().signal, emit: vi.fn() })).ok).toBe(false);
    expect(mocks.studioRun).not.toHaveBeenCalled();
  });

  it("tar skissen ur serverns utkast, med läs- och ändringsverktygen och utkastets revision på varje ändring", async () => {
    const sketch = createEmptySketch("Frisören");
    mocks.readDraft.mockResolvedValue({ revision: 7, digest: "d".repeat(64), basis: draftBasis(sketch) });
    mocks.sketch.mockReturnValue({
      id: "sketch",
      tools: async () => [tool("sketch_read"), tool("sketch_apply"), tool("sketch_compile_directive")],
      run: vi.fn(),
      current: () => sketch,
    });
    mocks.run.mockImplementationOnce(async (input: RunLibraryTurnInput) => {
      input.emit({ type: "sketch", sketch, label: "Lade till bokning" });
      input.emit({ type: "done", usage });
      return { ok: true, usage };
    });
    const events = await lines(await POST(request(), context));
    expect(mocks.sketch).toHaveBeenCalledWith(sketch, { readSource: expect.any(Function), refuseSource: expect.any(Function) });
    expect(events.find((event) => event.type === "sketch")).toMatchObject({ baseRevision: 7, label: "Lade till bokning" });
    const input = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(input.sketchTools).toBe(true);
    const sketchTools = (await input.providers[3].tools()).map((t) => t.function.name);
    expect(sketchTools).toEqual(["sketch_read", "sketch_apply"]);
  });

  /** Lets the stubbed turn call `sketch_apply` the way the loop does: through the provider, with the turn's emit. */
  function applyInTurn(ops: unknown[], results: { ok: boolean }[] = []) {
    mocks.run.mockImplementationOnce(async (input: RunLibraryTurnInput) => {
      const sketchProvider = input.providers.find((provider) => provider.id === "sketch");
      if (!sketchProvider) throw new Error("no sketch tools");
      results.push(await sketchProvider.run("sketch_apply", { ops }, { signal: new AbortController().signal, emit: input.emit }));
      input.emit({ type: "done", usage });
      return { ok: true, usage };
    });
    return results;
  }

  it("utan skiss i utkastet: en tom skiss med startsidan, och Alinas första skiss blir ett förslag som inte sparas", async () => {
    // The default draft has no sketch (`draftBasis()`).
    applyInTurn([
      { op: "add_part", kind: "section", title: "Välkommen", route: "/", source: { registry: "@tailark-oss", name: "mist-hero-section-1" } },
      { op: "add_part", kind: "section", title: "Boka tid", route: "/" },
    ]);
    const events = await lines(await POST(request({ question: "Föreslå en första skiss" }), context));

    const started = mocks.sketch.mock.calls[0][0];
    expect(started).toMatchObject({ routes: [{ path: "/" }], parts: [] });
    const input = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    expect(input.sketchTools).toBe(true);
    const sketchEvent = events.find((event) => event.type === "sketch");
    expect(sketchEvent).toMatchObject({ type: "sketch", baseRevision: 4 });
    const parts = sketchEvent?.type === "sketch" ? sketchEvent.sketch.parts : [];
    expect(parts.map((part) => [part.title, part.route])).toEqual([["Välkommen", "/"], ["Boka tid", "/"]]);
    // Only read: the draft is never written here (the stand-in has no write, and the database is never touched).
    expect(mocks.readDraft).toHaveBeenCalledTimes(1);
    expect(mocks.dbTouched).not.toHaveBeenCalled();
  });

  it("startskissen har kundens färgläge ur Byggval; «Auto» behåller skissens förval", async () => {
    mocks.readDraft.mockResolvedValue({ revision: 4, digest: "d".repeat(64), basis: { ...draftBasis(), choices: { colorMode: "dark" } } });
    await lines(await POST(request(), context));
    expect(mocks.sketch.mock.calls[0][0]).toMatchObject({ routes: [{ path: "/" }], parts: [], tokens: { mode: "dark" } });

    mocks.sketch.mockClear();
    mocks.readDraft.mockResolvedValue({ revision: 4, digest: "d".repeat(64), basis: { ...draftBasis(), choices: { colorMode: "auto" } } });
    await lines(await POST(request(), context));
    expect(mocks.sketch.mock.calls[0][0]).toMatchObject({ tokens: { mode: "light" } });
  });

  it.each(["@klarhimmel", "@weinc", "@KlarHimmel"])("lägger aldrig till en del ur %s (licensen inte verifierad), och söker utan det", async (registry) => {
    const results = applyInTurn([{ op: "add_part", kind: "section", title: "Galleri", route: "/", source: { registry, name: "gallery-grid" } }]);
    const events = await lines(await POST(request({ question: "Lägg till ett galleri" }), context));
    expect(results[0]).toMatchObject({ ok: false, value: { failed: { index: 0, reason: expect.stringContaining("inte verifierad") } } });
    expect(events.some((event) => event.type === "sketch")).toBe(false);

    const { excludeRegistry } = mocks.sajtmaskin.mock.calls[0][0] as { excludeRegistry: (namespace: string) => boolean };
    expect(excludeRegistry(registry)).toBe(true);
    for (const kept of ["@tailark-oss", "@shadcnblocks", "@sajtmaskin"]) expect(excludeRegistry(kept)).toBe(false);
  });

  it("fortsätter samtalet med biljetten, men en biljett från ett annat projekt gäller inte", async () => {
    const events = await lines(await POST(request(), context));
    const session = events[0].type === "session" ? events[0].session : "";
    await lines(await POST(request({ question: "Och priser?", session }), context));
    const first = mocks.run.mock.calls[0][0] as RunLibraryTurnInput;
    const next = mocks.run.mock.calls[1][0] as RunLibraryTurnInput;
    expect(next).toMatchObject({ isNewSession: false, sessionUser: first.sessionUser });

    mocks.getProjectByIdForOwner.mockResolvedValue({ id: "project_2", user_id: USER });
    const other = await POST(request({ question: "Hej", session }), { params: Promise.resolve({ id: "project_2" }) });
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ error: "Starta ett nytt samtal." });
  });

  it("läser kundens adress och låter Alina föreslå en skiss utan att spara sidan eller skissen", async () => {
    mocks.run.mockImplementationOnce((input: RunLibraryTurnInput) => mocks.actualRun!(input));
    mocks.readPage.mockResolvedValueOnce({ url: "https://dg97.se/", title: "DG97", passages: ["Kontorshotell i Vasastan"] });
    const call = (name: string, args: unknown) => ({
      role: "assistant", content: null,
      tool_calls: [{ id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    });
    const replies = [
      call("read_source_page", { url: "https://dg97.se" }),
      call("sketch_read", {}),
      call("sketch_apply", { ops: [{ op: "add_part", route: "/", kind: "section", title: "Boka visning" }] }),
      { role: "assistant", content: "Mitt förslag utgår från dg97.se." },
    ];
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      requests.push(String(init.body));
      const message = replies.shift();
      return Response.json({ choices: [{ message, finish_reason: replies.length ? "tool_calls" : "stop" }] });
    }));
    const events = await lines(await POST(request({ question: "Kolla dg97.se och skissa en modernare startsida" }), context));
    expect(mocks.readPage).toHaveBeenCalledWith("https://dg97.se/", expect.any(AbortSignal));
    expect(requests[1]).toContain("Kontorshotell i Vasastan");
    expect(events.find((event) => event.type === "sketch")).toMatchObject({
      baseRevision: 4, sketch: { parts: [{ title: "Boka visning" }] },
    });
    expect(events.at(-1)?.type).toBe("done");
    expect(JSON.stringify(events)).not.toContain("Kontorshotell i Vasastan");
    expect(mocks.dbTouched).not.toHaveBeenCalled();
  });

  it("skriver en kostnadsrad per runda som egenkostnad med projektet, och rör ingen chatt eller historik", async () => {
    // The real loop against a stubbed gateway: one round, a plain answer.
    mocks.run.mockImplementation((input: RunLibraryTurnInput) => mocks.actualRun!(input));
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Bokning passar er." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));
    vi.stubGlobal("fetch", fetchMock);
    const events = await lines(await POST(request(), context));
    expect(events.map((event) => event.type)).toEqual(["session", "round", "answer", "done"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record.mock.calls[0][0]).toMatchObject({
      phase: "openclaw",
      workload: "alina_preparation",
      userId: USER,
      chatId: null,
      versionId: null,
      sessionId: null,
      meta: { ownCost: true, projectId: PROJECT, preparationRevision: 4, lane: "fast" },
    });
    expect(mocks.dbTouched).not.toHaveBeenCalled();
  });
});
