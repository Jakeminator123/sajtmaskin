// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The three routes over the real service and the in-memory `prompt_handoffs`
// (`build-preparation.fake-db.ts`). The session, the project lookup and the
// facts read are stand-ins; nothing reaches a model, the engine or a database.
vi.mock("@/lib/db/client", async () => {
  const { preparationFakeDb } = await import("@/lib/db/services/build-preparation.fake-db");
  return { db: preparationFakeDb.db, dbConfigured: true };
});
const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getProjectByIdForOwner: vi.fn(),
  readBusinessFactsForProject: vi.fn(),
  resolveSketchSources: vi.fn(),
  readQuickStartPrefill: vi.fn(),
}));
// Leverans 5 PR O: the campaign's read of the mail start (its own test); the prefill's save is the real service.
vi.mock("@/lib/db/services/kostnadsfri-preparation-prefill", () => ({ readQuickStartPrefill: mocks.readQuickStartPrefill }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/auth/session", () => ({ getSessionIdFromRequest: () => "session_1" }));
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner: mocks.getProjectByIdForOwner }));
vi.mock("@/lib/projects/business-facts-loader", () => ({
  readBusinessFactsForProject: mocks.readBusinessFactsForProject,
}));
// The sketch's sources (L4 PR E): the reader is stubbed, no library call.
vi.mock("@/lib/builder/preparation/sources.server", () => ({ resolveSketchSources: mocks.resolveSketchSources }));
// L5c PR N: whether Alina's column shows. The real audience check runs on the
// environment; the gateway and the library count as set up (no call to her).
vi.mock("@/lib/alina-library/library-client.server", () => ({ isLibraryConfigured: () => true }));
vi.mock("@/lib/alina-library/library-gateway.server", () => ({ isLibraryGatewayConfigured: () => true }));

import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { preparationFakeDb as fake } from "@/lib/db/services/build-preparation.fake-db";
import { preparationDraftId } from "@/lib/db/services/build-preparation";
import { prefillPreparationFromQuickStart } from "@/lib/db/services/build-preparation-prefill";
import { BUILD_REQUEST_SOURCE } from "@/lib/db/services/build-request";
import { basisFromQuickStart, type QuickStartPrefillInput } from "@/lib/builder/preparation/prefill-quick-start";
import { buildAlinaQuestions } from "@/lib/kostnadsfri/alina-questions";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { POST as CONFIRM } from "./confirm/route";
import { GET, PUT } from "./route";

const PROJECT = "project_1";
const USER = "user_1";
const SAVE_X = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ id: PROJECT }) };

const basis = (prompt = "En sajt för en frisör i Malmö.") => ({
  version: 1, entry: "builder", prompt,
  choices: { ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 1 },
  theme: { designThemePreset: null, themeColors: null },
  requirements: { goals: [], tone: null, include: [], exclude: [] },
  suggestions: [], factSuggestions: { registerAddress: null }, sketch: null,
});

function call(method: "GET" | "PUT" | "POST", body?: unknown) {
  const path = method === "POST" ? `/api/projects/${PROJECT}/preparation/confirm` : `/api/projects/${PROJECT}/preparation`;
  const request = new NextRequest(`http://localhost${path}`, {
    method,
    ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  return method === "GET" ? GET(request, context) : method === "PUT" ? PUT(request, context) : CONFIRM(request, context);
}

const save = (overrides: Record<string, unknown> = {}) =>
  call("PUT", { baseRevision: null, saveId: SAVE_X, by: "customer", basis: basis(), ...overrides });

const handoffStatements = () => fake.statements.filter((s) => s.text.includes(`"prompt_handoffs"`));

beforeEach(() => {
  fake.reset();
  fake.projectOwners.set(PROJECT, USER);
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  mocks.getCurrentUser.mockResolvedValue({ id: USER });
  mocks.getProjectByIdForOwner.mockResolvedValue({ id: PROJECT, user_id: USER });
  mocks.readBusinessFactsForProject.mockResolvedValue(null);
  mocks.readQuickStartPrefill.mockResolvedValue(null);
  vi.stubEnv("ADMIN_EMAILS", "admin@sajtmaskin.test");
  vi.stubEnv("SUPERADMIN_EMAIL", "");
  vi.stubEnv("ALINA_AVATAR_AUDIENCE", "");
  vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// §5 prov 4.
describe("the return from sign-in", () => {
  it("refuses the guest, then saves revision 1 once for the same save id after sign-in", async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(null);
    const guest = await save();
    expect(guest.status).toBe(401);
    expect(await guest.json()).toMatchObject({ error: "unauthorized" });
    expect(handoffStatements()).toHaveLength(0);
    expect(mocks.getProjectByIdForOwner).not.toHaveBeenCalled();

    const first = await save();
    const resent = await save();

    expect(first.status).toBe(200);
    const created = await first.json();
    expect(created).toEqual({ revision: 1, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(resent.status).toBe(200);
    expect(await resent.json()).toEqual(created);
    expect(fake.rows.get(preparationDraftId(PROJECT))?.payload?.revision).toBe(1);
    // The guest's session project is claimed for the account on the way, as everywhere else.
    expect(mocks.getProjectByIdForOwner).toHaveBeenCalledWith(PROJECT, { userId: USER, sessionId: "session_1" });
  });
});

// §5 prov 5.
describe("a reload", () => {
  it("reads back the same revision, digest and confirmation", async () => {
    const saved = await (await save()).json();
    const confirmed = await call("POST", { revision: 1, digest: saved.digest });
    expect(confirmed.status).toBe(200);
    const confirmation = await confirmed.json();
    expect(confirmation).toMatchObject({ confirmed: { revision: 1, digest: saved.digest, id: expect.stringMatching(/^prep:/) },
      capacity: { transport: "init-choices" } });

    const first = await (await call("GET")).json();
    const second = await (await call("GET")).json();
    expect(first).toEqual(second);
    expect(first).toEqual({
      draft: { revision: 1, digest: saved.digest, basis: basis(), updatedBy: "customer",
        confirmed: { revision: 1, digest: saved.digest, id: confirmation.confirmed.id, startedBy: null } },
      facts: { business: null, lastSetAt: null },
      alina: { available: false },
    });
  });

  it("answers an empty project with no draft", async () => {
    const response = await call("GET");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: null, facts: { business: null, lastSetAt: null }, alina: { available: false } });
  });

  it("says whether this account can ask Alina, from ALINA_PREPARATION_AUDIENCE and not the avatar's audience", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: USER, name: "Eva", email: "eva@example.se" });
    // The avatar's audience opens nothing here (owner decision 2026-12-14).
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts");
    expect((await (await call("GET")).json()).alina).toEqual({ available: false });
    // An unknown value keeps it closed.
    vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "alla");
    expect((await (await call("GET")).json()).alina).toEqual({ available: false });

    vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "accounts");
    expect((await (await call("GET")).json()).alina).toEqual({ available: true });
  });

  it("shows Alina to an administrator whatever the setting", async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: USER, name: "Ada", email: "admin@sajtmaskin.test" });
    expect((await (await call("GET")).json()).alina).toEqual({ available: true });
  });
});

// §5 prov 6, PR A's half (the start is PR C's).
describe("another owner's project", () => {
  it.each([
    ["not found or not yours", null],
    ["an unclaimed project", { id: PROJECT, user_id: null }],
    ["someone else's project", { id: PROJECT, user_id: "user_2" }],
  ])("answers 404 on GET, PUT and confirm for %s, and touches no row", async (_label, project) => {
    mocks.getProjectByIdForOwner.mockResolvedValue(project);

    for (const response of [await call("GET"), await save(), await call("POST", { revision: 1, digest: "a".repeat(64) })]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: "not_found" });
    }
    expect(handoffStatements()).toHaveLength(0);
  });

  it.each([
    ["PUT", "an account", { userId: "user_2" }],
    ["PUT", "a project", { projectId: "project_2" }],
    ["PUT", "a client-made brief", { basis: { ...basis(), brief: { summary: "från klienten" } } }],
    ["PUT", "a prefill over a revision", { by: "prefill", baseRevision: 1 }],
    ["POST", "an account", { userId: "user_2" }],
    ["POST", "a project", { projectId: "project_2" }],
  ] as const)("refuses a %s body carrying %s with 422 before any write", async (method, _label, extra) => {
    const response = method === "PUT"
      ? await save(extra)
      : await call("POST", { revision: 1, digest: "a".repeat(64), ...extra });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "invalid_body" });
    expect(handoffStatements()).toHaveLength(0);
  });
});

describe("conflicts and refusals", () => {
  it("answers a stale save with 409 and the current revision", async () => {
    await save();
    await save({ baseRevision: 1, saveId: "22222222-2222-4222-8222-222222222222", basis: basis("Kundens text") });

    const late = await save({ baseRevision: 1, saveId: "33333333-3333-4333-8333-333333333333", by: "alina", basis: basis("Alinas") });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: "preparation_stale",
      current: { revision: 2, basis: { prompt: "Kundens text" } } });
  });

  it("answers a confirmation of another revision with 409", async () => {
    const saved = await (await save()).json();
    const response = await call("POST", { revision: 2, digest: saved.digest });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "preparation_stale", current: { revision: 1, digest: saved.digest } });
  });

  it("answers 422 with the capacity report until the customer acknowledges it", async () => {
    // A sketch with four pages: the first build makes three, so the fourth is a deferred item to acknowledge.
    const sketch = buildSketch([
      { op: "add_route", path: "/om", title: "Om oss" },
      { op: "add_route", path: "/meny", title: "Meny" },
      { op: "add_route", path: "/kontakt", title: "Kontakt" },
    ], "Kafé Linnea");
    const saved = await (await save({ basis: { ...basis(), sketch } })).json();

    const refused = await call("POST", { revision: 1, digest: saved.digest });
    expect(refused.status).toBe(422);
    const body = await refused.json();
    expect(body).toMatchObject({ error: "preparation_capacity", capacity: { transport: "init-choices" } });
    expect(body.capacity.items).toContainEqual(expect.objectContaining({ key: "pages", outcome: "deferred", ids: ["/kontakt"] }));

    const accepted = await call("POST", { revision: 1, digest: saved.digest, acknowledgedCapacity: body.capacity.digest });
    expect(accepted.status).toBe(200);
  });

  // N1 (the review of #2260): the start refuses an empty order text, so the confirmation says it first.
  it("answers 422 preparation_empty_prompt for a basis without order text, and confirms nothing", async () => {
    const saved = await (await save({ basis: { ...basis(""), entry: "lab" } })).json();

    const confirm = await call("POST", { revision: 1, digest: saved.digest });
    expect(confirm.status).toBe(422);
    expect(await confirm.json()).toEqual({
      error: "preparation_empty_prompt",
      message: "Byggunderlaget saknar beställningstext. Skriv vad som ska byggas innan ni bekräftar.",
    });
    expect((await (await call("GET")).json()).draft.confirmed).toBeNull();
  });

  it("answers 503 when the facts cannot be read, never «no facts»", async () => {
    const saved = await (await save()).json();
    mocks.readBusinessFactsForProject.mockRejectedValue(new Error("connection reset"));

    const confirm = await call("POST", { revision: 1, digest: saved.digest });
    expect(confirm.status).toBe(503);
    expect(await confirm.json()).toMatchObject({ error: "facts_unreadable" });
    const read = await call("GET");
    expect(read.status).toBe(503);
  });

  // L4 PR E, review F4: our failure to read the sketch's sources, with the parts it concerns.
  it("answers 503 preparation_sources_unreadable with the items, and freezes nothing", async () => {
    const sketch = buildSketch([{ op: "add_part", kind: "section", title: "Hero", source: { registry: "@magicui", name: "marquee" } }]);
    const saved = await (await save({ basis: { ...basis(), entry: "lab", sketch } })).json();
    mocks.resolveSketchSources.mockResolvedValueOnce({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
    const before = handoffStatements().length;

    const confirm = await call("POST", { revision: 1, digest: saved.digest });
    expect(confirm.status).toBe(503);
    expect(await confirm.json()).toEqual({
      error: "preparation_sources_unreadable",
      message: "Skissens komponenter kunde inte hämtas just nu, så inget bekräftades. Försök igen om en stund.",
      items: ["@magicui/marquee"],
    });
    expect(handoffStatements().slice(before).every((s) => s.text.startsWith("select"))).toBe(true);
    expect((await (await call("GET")).json()).draft.confirmed).toBeNull();
  });

  // L4 PR E, review F2 (G7): a revision built from its confirmation is not confirmed again under a new id.
  it("answers 409 preparation_already_started when the facts changed after an order was admitted", async () => {
    const saved = await (await save()).json();
    const first = await (await call("POST", { revision: 1, digest: saved.digest })).json();
    fake.rows.set("build_request:live", { id: "build_request:live", prompt: "", source: BUILD_REQUEST_SOURCE,
      project_id: PROJECT, user_id: USER, session_id: null,
      payload: { pending: true, requestKey: "key-1", preparation: { id: first.confirmed.id } } });
    mocks.readBusinessFactsForProject.mockResolvedValue({
      hours: { mode: "unspecified", week: null },
      contact: { phone: "040-12 34 56", email: null, orgNumber: null, address: null },
      lastSetAt: "2026-12-14T06:00:00.000Z",
    });

    const again = await call("POST", { revision: 1, digest: saved.digest });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "preparation_already_started", confirmation: { id: first.confirmed.id } });
    expect((await (await call("GET")).json()).draft.confirmed).toMatchObject({ id: first.confirmed.id });
  });

  // R1 on #2262: the draft row stayed locked past the lock timeout. Our failure: try again, nothing moved.
  it("answers 503 preparation_busy when the draft row's lock wait runs out, and keeps the pointer", async () => {
    const saved = await (await save()).json();
    const first = await (await call("POST", { revision: 1, digest: saved.digest })).json();
    mocks.readBusinessFactsForProject.mockResolvedValue({
      hours: { mode: "unspecified", week: null },
      contact: { phone: "040-12 34 56", email: null, orgNumber: null, address: null },
      lastSetAt: "2026-12-14T06:00:00.000Z",
    });
    fake.onStatement((text) => {
      if (text.endsWith(" for update")) throw Object.assign(new Error("lock timeout"), { code: "55P03" });
    });

    const again = await call("POST", { revision: 1, digest: saved.digest });
    expect(again.status).toBe(503);
    expect(await again.json()).toEqual({
      error: "preparation_busy",
      message: "Underlaget används just nu av en annan förfrågan, så inget bekräftades. Försök igen om en stund.",
    });
    fake.onStatement(() => undefined);
    expect((await (await call("GET")).json()).draft.confirmed).toMatchObject({ id: first.confirmed.id });
  });
});

// Leverans 5 PR O: the mail customer's prefill. The campaign's read is stubbed
// (`kostnadsfri-preparation-prefill.test.ts` holds it); the draft is written by
// the real service over the in-memory `prompt_handoffs`.
describe("the mail customer's prefill", () => {
  const owner = { userId: USER, projectId: PROJECT };
  const site = prepareQuickSite({ companyName: "Provekafé AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;
  const [focus] = buildAlinaQuestions(site);
  const mailStart = (): QuickStartPrefillInput => ({
    record: {
      version: 1, id: "0b1c2d3e-4f50-4617-8899-aabbccddeeff", projectId: PROJECT, chatId: "chat_1",
      initialVersionId: "version_1", createdAt: 1, consumedAt: null,
      answers: [
        { questionId: "focus", position: 1, kind: "choice", choiceId: focus.choices[0].id, label: focus.choices[0].label },
        { questionId: "edge", position: 3, kind: "text", text: "Vi bakar allt själva" },
      ],
      style: "warm",
    },
    site,
    company: { companyName: "Provekafé AB", industryLabel: "Kafé", place: "Göteborg" },
    registerAddress: { street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" },
  });
  const draftRows = () => [...fake.rows.values()].filter((row) => row.id === preparationDraftId(PROJECT));
  const inserts = () => handoffStatements().filter((s) => s.text.startsWith("insert into"));

  beforeEach(async () => {
    // The prefill now has real bundled blocks. Confirm their sources through the local catalogue.
    const sources = await vi.importActual<typeof import("@/lib/builder/preparation/sources.server")>(
      "@/lib/builder/preparation/sources.server",
    );
    mocks.resolveSketchSources.mockImplementation(sources.resolveSketchSources);
    mocks.readQuickStartPrefill.mockResolvedValue(mailStart());
  });

  it("writes the start's answers as revision 1 by «prefill» the first time, and only reads it back after", async () => {
    const first = await call("GET");
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.draft).toEqual({
      revision: 1, digest: expect.stringMatching(/^[0-9a-f]{64}$/), basis: basisFromQuickStart(mailStart()),
      updatedBy: "prefill", confirmed: null,
    });
    expect(body.draft.basis).toMatchObject({ entry: "mail-quickstart", choices: { style: "warm" },
      factSuggestions: { registerAddress: { status: "unconfirmed" } } });
    expect(mocks.readQuickStartPrefill).toHaveBeenCalledWith(owner);

    const reload = await (await call("GET")).json();
    expect(reload).toEqual(body);
    // The reload finds the draft and never asks the campaign again.
    expect(mocks.readQuickStartPrefill).toHaveBeenCalledTimes(1);
    expect(draftRows()).toHaveLength(1);
    expect(inserts()).toHaveLength(1);
  });

  it("gives two tabs opening at once one draft and the same revision", async () => {
    const [a, b] = await Promise.all([call("GET"), call("GET")]);
    const [first, second] = [await a.json(), await b.json()];
    expect(first.draft).toMatchObject({ revision: 1, updatedBy: "prefill" });
    expect(second.draft).toEqual(first.draft);
    expect(draftRows()).toHaveLength(1);
  });

  it("keeps the customer's change over a reload, and the customer can confirm the prefilled basis", async () => {
    const prefilled = (await (await call("GET")).json()).draft;
    const changed = { ...prefilled.basis, choices: { ...prefilled.basis.choices, style: "minimal" } };
    const saved = await call("PUT", { baseRevision: 1, saveId: SAVE_X, by: "customer", basis: changed });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ revision: 2 });

    const reload = (await (await call("GET")).json()).draft;
    expect(reload).toMatchObject({ revision: 2, updatedBy: "customer", basis: { choices: { style: "minimal" } } });
    expect(mocks.readQuickStartPrefill).toHaveBeenCalledTimes(1);

    const confirmed = await call("POST", { revision: 2, digest: reload.digest });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ confirmed: { revision: 2, digest: reload.digest } });
  });

  it("never writes over a draft the customer saved first, nor over a customer's change after it", async () => {
    const own = await (await save()).json();
    const opened = (await (await call("GET")).json()).draft;
    expect(opened).toMatchObject({ revision: 1, digest: own.digest, updatedBy: "customer", basis: basis() });
    expect(mocks.readQuickStartPrefill).not.toHaveBeenCalled();

    // The prefill itself, run against a draft that exists, inserts nothing and changes nothing.
    await call("PUT", { baseRevision: 1, saveId: "22222222-2222-4222-8222-222222222222", by: "customer",
      basis: basis("En sajt för ett kafé i Göteborg.") });
    const before = structuredClone(draftRows()[0]);
    const after = await prefillPreparationFromQuickStart(owner);
    expect(after).toMatchObject({ revision: 2, updatedBy: "customer", basis: { prompt: "En sajt för ett kafé i Göteborg." } });
    expect(draftRows()).toEqual([before]);
  });

  it("answers a customer's first save that races the prefill with 409 and the prefill, never an overwrite", async () => {
    const prefilled = (await (await call("GET")).json()).draft;
    const late = await save();
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: "preparation_stale",
      current: { revision: 1, digest: prefilled.digest, basis: prefilled.basis } });
  });

  it("never touches a confirmed revision", async () => {
    const prefilled = (await (await call("GET")).json()).draft;
    const confirmed = await call("POST", { revision: 1, digest: prefilled.digest });
    expect(confirmed.status).toBe(200);
    const { confirmed: pointer } = await confirmed.json();
    const before = structuredClone(draftRows()[0]);

    expect(await prefillPreparationFromQuickStart(owner)).toMatchObject({ revision: 1, confirmed: { id: pointer.id } });
    expect(draftRows()).toEqual([before]);
    expect((await (await call("GET")).json()).draft).toMatchObject({ revision: 1, updatedBy: "prefill",
      confirmed: { revision: 1, id: pointer.id, startedBy: null } });
  });

  it("opens empty, as before, when the campaign cannot be read or has nothing to prefill", async () => {
    mocks.readQuickStartPrefill.mockRejectedValueOnce(new Error("db down"));
    const failed = await call("GET");
    expect(failed.status).toBe(200);
    expect((await failed.json()).draft).toBeNull();

    mocks.readQuickStartPrefill.mockResolvedValueOnce({ ...mailStart(), record: { ...mailStart().record, answers: [], style: undefined } });
    expect((await (await call("GET")).json()).draft).toBeNull();
    expect(inserts()).toHaveLength(0);
  });
});
