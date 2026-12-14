// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// The build basis service over the in-memory `prompt_handoffs` of
// `build-preparation.fake-db.ts`: drizzle's real statements, evaluated in
// memory. No model, no engine and no real database.
vi.mock("@/lib/db/client", async () => {
  const { preparationFakeDb } = await import("./build-preparation.fake-db");
  return { db: preparationFakeDb.db, dbConfigured: true };
});
const facts = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/projects/business-facts-loader", () => ({ readBusinessFactsForProject: facts.read }));
// The sketch's sources (L4 PR E): the reader is `sources.server.test.ts`'s subject; here only what the service does with its answer.
const sourcesMock = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock("@/lib/builder/preparation/sources.server", () => ({ resolveSketchSources: sourcesMock.resolve }));
// A small chat message cap, so a rejected order text is reachable at confirmation (the real one is 800 000).
const CHAT_CAP = vi.hoisted(() => 5_000);
vi.mock("@/lib/builder/prompt-limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/builder/prompt-limits")>()),
  MAX_CHAT_MESSAGE_CHARS: CHAT_CAP,
}));

import { createEmptySketch } from "@/lib/alina-library/sketch/operations";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { preparationDigest } from "@/lib/builder/preparation/digest";
import { confirmedPreparationPayloadSchema } from "@/lib/builder/preparation/schema";
import { planSketchBuild } from "@/lib/builder/preparation/sketch-build-plan";
import type { FrozenSourcesV1, FrozenSourceV1, PreparationBasisV1 } from "@/lib/builder/preparation/types";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import { BUILD_REQUEST_DEAD_AFTER_SECONDS, BUILD_REQUEST_SOURCE, identifyBuildRequest } from "./build-request";
import { preparationFakeDb as fake } from "./build-preparation.fake-db";
import {
  claimPreparationStart,
  confirmPreparation,
  findOtherLivePreparationOrder,
  holdPreparationAfterAdmission,
  PREPARATION_DRAFT_SOURCE,
  PREPARATION_SOURCE,
  preparationConfirmationId,
  preparationDraftId,
  readPreparationDraft,
  savePreparationDraft,
  sketchDossierCatalogue,
} from "./build-preparation";

const owner = { userId: "user-1", projectId: "project-1" };
const SAVE_A = "11111111-1111-4111-8111-111111111111";
const SAVE_B = "22222222-2222-4222-8222-222222222222";
const KEY_1 = "33333333-3333-4333-8333-333333333333";
const KEY_2 = "44444444-4444-4444-8444-444444444444";
const KEY_3 = "66666666-6666-4666-8666-666666666666";

function basis(overrides: Partial<PreparationBasisV1> = {}): PreparationBasisV1 {
  return {
    version: 1, entry: "builder", prompt: "En sajt för en frisör i Malmö.",
    choices: { ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 2, dossierIds: ["booking"] },
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals: ["Fler bokningar"], tone: null, include: [], exclude: [] },
    suggestions: [], factSuggestions: { registerAddress: null }, sketch: null,
    ...overrides,
  };
}

const businessFacts = (phone: string, lastSetAt: string): BusinessFactsPersisted => ({
  hours: { mode: "unspecified", week: null },
  contact: { phone, email: null, orgNumber: null, address: null },
  lastSetAt,
});

const draftRow = () => fake.rows.get(preparationDraftId(owner.projectId));
const confirmedRows = () => [...fake.rows.values()].filter((row) => row.source === PREPARATION_SOURCE);
const insertsInto = (prefix: string) =>
  fake.statements.filter((s) => s.text.startsWith("insert") && String(s.params[0]).startsWith(prefix)).length;

/**
 * A build receipt under the id `identifyBuildRequest` gives the key. With a
 * confirmation id it is an order PR C admits from that confirmation
 * (`payload.preparation.id`); `payload` adds what `failBuildRequest`,
 * `stopBuildRequest` or `completeBuildRequest` merge into it later.
 */
function receiptFor(key: string, preparationId: string | null, payload: Record<string, unknown> = {}, who = owner, createdAt?: number) {
  const order = identifyBuildRequest(
    new Request("https://example.test/api/engine/chats/stream", { headers: { "x-build-request-id": key } }),
    who.userId, who.projectId, {},
  )!;
  fake.rows.set(order.id, { id: order.id, prompt: "", source: BUILD_REQUEST_SOURCE, project_id: who.projectId,
    user_id: who.userId, session_id: null, payload: { digest: "a".repeat(64), pending: true, requestKey: key,
      ...(preparationId && { preparation: { id: preparationId } }), ...payload }, ...(createdAt && { created_at: createdAt }) });
}

async function confirmedRevision(b = basis()) {
  const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: b });
  if (!saved.ok) throw new Error("setup save failed");
  const confirmed = await confirmPreparation(owner, { revision: saved.revision, digest: saved.digest });
  if (!confirmed.ok) throw new Error(`setup confirm failed: ${confirmed.reason}`);
  return confirmed;
}

beforeEach(() => {
  fake.reset();
  fake.projectOwners.set(owner.projectId, owner.userId);
  facts.read.mockReset();
  facts.read.mockResolvedValue(null);
  sourcesMock.resolve.mockReset();
  sourcesMock.resolve.mockRejectedValue(new Error("resolveSketchSources is not stubbed for this test"));
});

/** A frozen source as `sources.server.ts` writes it. */
function frozenSource(item: string, contentDigest: string, use: FrozenSourceV1["use"] = "reference"): FrozenSourceV1 {
  const [registry, name] = item.split("/") as [string, string];
  return {
    item, ref: { registry, name }, provider: "studio", type: "registry:block", contentDigest,
    fileDigests: { "components/x.tsx": contentDigest }, npm: ["motion"], registryDependencies: [], license: "MIT (allowed)",
    compatibility: "candidate", complete: true, warnings: [], use,
    reason: use === "reference" ? "Licens MIT." : "Licensen är okänd, så koden används inte som förlaga.", chars: 120,
  };
}

function frozenSources(...items: FrozenSourceV1[]): FrozenSourcesV1 {
  return { v: 1, items, digest: preparationDigest(items.map((s) => [s.item, null, s.contentDigest, s.use])), budgetChars: 42_000 };
}

/** A sketch whose hero is built from a library item: the confirmation reads its sources. */
const sketchWithSource = () => buildSketch([
  { op: "add_part", kind: "section", title: "Hero", source: { registry: "@magicui", name: "marquee" } },
], "Kafé Linnea");

describe("the sketch's sources at confirmation (L4 PR E)", () => {
  it("keeps the confirmation of a basis without a sketch exactly as before: same id formula, no sources key, nothing read", async () => {
    const confirmed = await confirmedRevision();
    const [row] = confirmedRows();
    const expectedDigest = preparationDigest({ basis: basis(), facts: { business: null, lastSetAt: null } });
    expect(row?.payload?.confirmationDigest).toBe(expectedDigest);
    expect(confirmed.id).toBe(preparationConfirmationId(owner.projectId, 1, expectedDigest));
    // Pinned against the formula before L4 PR E (5b242eaf5).
    expect(confirmed.id).toBe("prep:57d92aa95b7416255fe371e3870b206ad9522e5ff253462163b0555c0a3d63c4");
    expect(row?.payload).not.toHaveProperty("sources");
    expect(confirmed.capacity.items.some((item) => item.key === "sources")).toBe(false);
    expect(sourcesMock.resolve).not.toHaveBeenCalled();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 }))
      .toMatchObject({ ok: true, frozen: { id: confirmed.id, sources: null } });
  });

  it("reads nothing for a sketch without library parts, and keeps that confirmation's formula too", async () => {
    const plain = basis({ sketch: createEmptySketch("Kafé Linnea") });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: plain });
    if (!saved.ok) throw new Error("save failed");
    // L4 PR F: the sketch reaches the build, so an empty one has nothing deferred to acknowledge.
    const confirmed = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    expect(confirmed).toMatchObject({ ok: true });
    expect(confirmedRows()[0]?.payload?.confirmationDigest)
      .toBe(preparationDigest({ basis: plain, facts: { business: null, lastSetAt: null } }));
    expect(confirmedRows()[0]?.payload).not.toHaveProperty("sources");
    expect(sourcesMock.resolve).not.toHaveBeenCalled();
  });

  it("freezes the sources in row 2, binds them into the id, and hands them to the claimed start", async () => {
    const sources = frozenSources(frozenSource("@magicui/marquee", "a".repeat(64)));
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources });
    const withSketch = basis({ sketch: sketchWithSource() });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: withSketch });
    if (!saved.ok) throw new Error("save failed");
    // L4 PR F: a source that travels as reference and a plan that fits need no acknowledgement.
    const confirmed = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    if (!confirmed.ok) throw new Error("confirm failed");
    expect(confirmed.capacity.items.find((item) => item.key === "sources")).toMatchObject({ outcome: "fits", requested: 120 });
    expect(sourcesMock.resolve).toHaveBeenCalledWith(withSketch.sketch, expect.any(AbortSignal));
    const [row] = confirmedRows();
    expect(row?.payload?.sources).toEqual(sources);
    const digest = preparationDigest({ basis: withSketch, facts: { business: null, lastSetAt: null }, sources: sources.digest });
    expect(row?.payload?.confirmationDigest).toBe(digest);
    expect(confirmed.id).toBe(preparationConfirmationId(owner.projectId, 1, digest));
    expect(confirmedPreparationPayloadSchema.safeParse(row?.payload).success).toBe(true);

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 }))
      .toMatchObject({ ok: true, frozen: { id: confirmed.id, sources } });
  });

  it("confirms again with one click when a source changed: a new row and pointer, the old row untouched", async () => {
    const before = frozenSources(frozenSource("@magicui/marquee", "a".repeat(64)));
    const after = frozenSources(frozenSource("@magicui/marquee", "b".repeat(64)));
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources: before });
    const withSketch = basis({ sketch: sketchWithSource() });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: withSketch });
    if (!saved.ok) throw new Error("save failed");
    const first = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const ack = !first.ok && first.reason === "capacity" ? first.capacity.digest : undefined;
    const one = await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    if (!one.ok) throw new Error("confirm failed");
    const oneRow = structuredClone(fake.rows.get(one.id));

    sourcesMock.resolve.mockResolvedValue({ ok: true, sources: after });
    const two = await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    if (!two.ok) throw new Error("reconfirm failed");
    expect(two.id).not.toBe(one.id);
    expect(fake.rows.get(one.id)).toEqual(oneRow);
    expect(draftRow()?.payload?.confirmed).toMatchObject({ id: two.id, startedBy: null });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 }))
      .toMatchObject({ ok: true, frozen: { id: two.id, sources: after } });
  });

  it("needs the acknowledgement when a source travels only as structure", async () => {
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources: frozenSources(frozenSource("@magicui/marquee", "a".repeat(64), "structure")) });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis({ sketch: sketchWithSource() }) });
    if (!saved.ok) throw new Error("save failed");
    const first = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    expect(first).toMatchObject({ ok: false, reason: "capacity" });
    const row = !first.ok && first.reason === "capacity" ? first.capacity.items.find((item) => item.key === "sources") : null;
    expect(row).toMatchObject({ outcome: "reduced", ids: ["@magicui/marquee"],
      customerText: expect.stringContaining("@magicui/marquee följer med som uppbyggnad utan kod") });
    expect(confirmedRows()).toHaveLength(0);
  });

  it("refuses with sources_unreadable when a source cannot be read, and writes and locks nothing", async () => {
    sourcesMock.resolve.mockResolvedValue({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis({ sketch: sketchWithSource() }) });
    if (!saved.ok) throw new Error("save failed");
    const statementsBefore = fake.statements.length;

    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: ["@magicui/marquee"] });
    expect(confirmedRows()).toHaveLength(0);
    expect(draftRow()?.payload?.confirmed).toBeNull();
    // Only the draft read: no insert, no pointer update, and the facts were never read.
    expect(fake.statements.slice(statementsBefore).every((s) => s.text.startsWith("select"))).toBe(true);
    expect(facts.read).not.toHaveBeenCalled();

    sourcesMock.resolve.mockRejectedValue(new Error("aborted"));
    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest }))
      .toEqual({ ok: false, reason: "sources_unreadable", items: [] });
    expect(confirmedRows()).toHaveLength(0);
  });

  // Review F2 (G7): a started revision is never confirmed again under a new id, whatever changed the id.
  async function startedWithSketch(sources: FrozenSourcesV1) {
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis({ sketch: sketchWithSource() }) });
    if (!saved.ok) throw new Error("save failed");
    const first = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const ack = !first.ok && first.reason === "capacity" ? first.capacity.digest : undefined;
    const confirmed = await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    if (!confirmed.ok) throw new Error("confirm failed");
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    receiptFor(KEY_1, confirmed.id);
    return { saved, ack, confirmed };
  }

  it("refuses to confirm a started revision again when a source changed, and the second start is refused (G7)", async () => {
    const { saved, ack, confirmed } = await startedWithSketch(frozenSources(frozenSource("@magicui/marquee", "a".repeat(64))));
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources: frozenSources(frozenSource("@magicui/marquee", "b".repeat(64))) });

    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack }))
      .toEqual({ ok: false, reason: "already_started", id: confirmed.id, startedBy: KEY_1 });
    expect(confirmedRows()).toHaveLength(1);
    expect(draftRow()?.payload?.confirmed).toMatchObject({ id: confirmed.id, startedBy: KEY_1 });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 }))
      .toEqual({ ok: false, reason: "already_started", startedBy: KEY_1 });
  });

  it("refuses to confirm a started revision again when the facts changed, and the second start is refused (G7)", async () => {
    const confirmed = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    receiptFor(KEY_1, confirmed.id, { versionId: "version-1", pending: false });
    facts.read.mockResolvedValue(businessFacts("040-12 34 56", "2026-12-14T06:00:00.000Z"));

    expect(await confirmPreparation(owner, { revision: 1, digest: confirmed.digest }))
      .toEqual({ ok: false, reason: "already_started", id: confirmed.id, startedBy: KEY_1 });
    expect(confirmedRows()).toHaveLength(1);
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 }))
      .toMatchObject({ ok: false });
  });

  it("still confirms a revision again once its order failed (G8): a failed order holds nothing", async () => {
    const { saved, ack, confirmed } = await startedWithSketch(frozenSources(frozenSource("@magicui/marquee", "a".repeat(64))));
    receiptFor(KEY_1, confirmed.id, { failed: true });
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources: frozenSources(frozenSource("@magicui/marquee", "b".repeat(64))) });
    const again = await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    expect(again).toMatchObject({ ok: true });
    expect(again.ok && again.id).not.toBe(confirmed.id);
  });

  it("reads and starts a row written before L4 PR E, without a sources key, also with a sketch", async () => {
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources: frozenSources(frozenSource("@magicui/marquee", "a".repeat(64))) });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis({ sketch: sketchWithSource() }) });
    if (!saved.ok) throw new Error("save failed");
    const first = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const ack = !first.ok && first.reason === "capacity" ? first.capacity.digest : undefined;
    const confirmed = await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    if (!confirmed.ok) throw new Error("confirm failed");
    delete fake.rows.get(confirmed.id)!.payload!.sources;

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 }))
      .toMatchObject({ ok: true, frozen: { id: confirmed.id, sources: null } });
  });
});

describe("saving the draft", () => {
  it("creates revision 1 for the signed-in owner and replays a resend of the same save", async () => {
    const first = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    const again = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });

    expect(first).toEqual({ ok: true, revision: 1, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(again).toEqual(first);
    expect(draftRow()).toMatchObject({ source: PREPARATION_DRAFT_SOURCE, user_id: owner.userId,
      project_id: owner.projectId, session_id: null, prompt: basis().prompt,
      payload: { v: 1, revision: 1, lastSaveId: SAVE_A, updatedBy: "customer", confirmed: null } });
  });

  it("refuses the same save id with another basis instead of dropping the change", async () => {
    await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    const changed = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer",
      basis: basis({ prompt: "Något annat" }) });

    expect(changed).toMatchObject({ ok: false, reason: "stale", current: { revision: 1 } });
  });

  it("counts revisions per accepted save and changes the digest with the content", async () => {
    const first = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    const second = await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer",
      basis: basis({ prompt: "En sajt för en barberare i Malmö." }) });

    expect(second).toMatchObject({ ok: true, revision: 2 });
    expect(second.ok && first.ok && second.digest).not.toBe(first.ok && first.digest);
    expect(draftRow()?.prompt).toBe("En sajt för en barberare i Malmö.");
  });

  // §5 prov 7: a late model answer never overwrites the customer's later save.
  it("refuses Alina's save from an older revision and leaves the customer's revision as it was", async () => {
    await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer", basis: basis({ prompt: "Kundens text" }) });
    const before = structuredClone(draftRow());

    const late = await savePreparationDraft(owner, { baseRevision: 1, saveId: "55555555-5555-4555-8555-555555555555",
      by: "alina", basis: basis({ prompt: "Alinas förslag" }) });

    expect(late).toMatchObject({ ok: false, reason: "stale", current: { revision: 2, updatedBy: "customer",
      basis: { prompt: "Kundens text" } } });
    expect(draftRow()).toEqual(before);
  });

  it("lets a prefill create the first draft only", async () => {
    await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });

    const prefill = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_B, by: "prefill",
      basis: basis({ prompt: "Förifyllt" }) });
    expect(prefill).toMatchObject({ ok: false, reason: "stale", current: { revision: 1, updatedBy: "customer" } });
    await expect(savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "prefill", basis: basis() }))
      .rejects.toThrow(/first draft/);
  });

  it("neither reads nor updates a draft once the project is no longer the account's own", async () => {
    await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    fake.projectOwners.set(owner.projectId, "someone-else");

    expect(await readPreparationDraft(owner)).toBeNull();
    expect(await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer", basis: basis() }))
      .toEqual({ ok: false, reason: "stale", current: null });
    expect(draftRow()?.payload?.revision).toBe(1);
  });

  // The review of 1ac0172c8, finding 4: an account move between the route's check and the first save.
  it("writes no first draft for an account that lost the project, so the new owner can create it", async () => {
    const mover = { userId: "user-2", projectId: owner.projectId };
    fake.projectOwners.set(owner.projectId, mover.userId);

    expect(await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() }))
      .toEqual({ ok: false, reason: "stale", current: null });
    expect(draftRow()).toBeUndefined();
    expect(await savePreparationDraft(mover, { baseRevision: null, saveId: SAVE_B, by: "customer", basis: basis() }))
      .toMatchObject({ ok: true, revision: 1 });
    expect(draftRow()).toMatchObject({ user_id: mover.userId, project_id: owner.projectId });
  });
});

describe("confirming a revision", () => {
  // §5 prov 2: a double click on «Bekräfta».
  it("gives the same id and digest twice and writes one immutable row", async () => {
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    if (!saved.ok) throw new Error("save failed");

    const first = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const second = await confirmPreparation(owner, { revision: 1, digest: saved.digest });

    expect(first).toMatchObject({ ok: true, revision: 1, digest: saved.digest, id: expect.stringMatching(/^prep:[0-9a-f]{64}$/) });
    expect(second).toEqual(first);
    expect(insertsInto("prep:")).toBe(1);
    expect(confirmedRows()).toHaveLength(1);
    expect(draftRow()?.payload?.confirmed).toEqual({ revision: 1, digest: saved.digest, id: first.ok && first.id, startedBy: null });
  });

  it("only confirms the revision and digest the customer saw", async () => {
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    if (!saved.ok) throw new Error("save failed");

    expect(await confirmPreparation(owner, { revision: 2, digest: saved.digest })).toMatchObject({ ok: false, reason: "stale" });
    expect(await confirmPreparation(owner, { revision: 1, digest: "f".repeat(64) })).toMatchObject({ ok: false, reason: "stale" });
    expect(confirmedRows()).toHaveLength(0);
  });

  // §5 prov 11: the register address stays a suggestion.
  it("freezes the facts from project_data only and never writes the register address there", async () => {
    const stated = businessFacts("040-12 34 56", "2026-12-01T10:00:00.000Z");
    facts.read.mockResolvedValue(stated);
    const registerAddress = { street: "Storgatan 1", postalCode: "211 22", city: "Malmö",
      source: "register" as const, status: "unconfirmed" as const };

    await confirmedRevision(basis({ factSuggestions: { registerAddress } }));

    const [row] = confirmedRows();
    expect(row?.payload?.facts).toEqual({ business: stated, lastSetAt: "2026-12-01T10:00:00.000Z" });
    expect((row?.payload?.facts as { business: BusinessFactsPersisted }).business.contact.address).toBeNull();
    expect(row?.payload?.basis).toMatchObject({ factSuggestions: { registerAddress } });
    expect(facts.read).toHaveBeenCalledWith(owner.projectId);
    expect(fake.statements.some((s) => s.text.includes("project_data"))).toBe(false);
  });

  // §5 prov 12, first half.
  it("refuses with facts_unreadable when the facts cannot be read, and freezes nothing", async () => {
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    if (!saved.ok) throw new Error("save failed");
    facts.read.mockRejectedValue(new Error("connection reset"));

    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest }))
      .toEqual({ ok: false, reason: "facts_unreadable" });
    expect(confirmedRows()).toHaveLength(0);
    expect(draftRow()?.payload?.confirmed).toBeNull();
  });

  it("writes no confirmation for an account that lost the project; the new owner confirms and starts", async () => {
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: basis() });
    if (!saved.ok) throw new Error("save failed");
    // The campaign takeover: the project and its handoff rows move to the new account.
    const mover = { userId: "user-2", projectId: owner.projectId };
    fake.projectOwners.set(owner.projectId, mover.userId);
    for (const row of fake.rows.values()) row.user_id = mover.userId;

    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest }))
      .toEqual({ ok: false, reason: "stale", current: null });
    expect(confirmedRows()).toHaveLength(0);
    const moved = await confirmPreparation(mover, { revision: 1, digest: saved.digest });
    expect(moved).toMatchObject({ ok: true });
    expect(confirmedRows()).toEqual([expect.objectContaining({ user_id: mover.userId })]);
    expect(await claimPreparationStart(mover, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
  });

  it("does not reject more than six functions on the init start (the coordinator's addition 1)", async () => {
    const seven = ["booking", "contact-form", "newsletter", "gallery", "faq", "reviews", "map"];
    const confirmed = await confirmedRevision(basis({ choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: seven } }));

    expect(confirmed.capacity.transport).toBe("init-choices");
    expect(confirmed.capacity.items.find((item) => item.key === "softFunctions"))
      .toMatchObject({ outcome: "fits", requested: 7, limit: 64 });
  });

  it("needs the customer's acknowledgement of a deferred class, and refuses a rejected one", async () => {
    // A sketch with four pages: the first build makes three, the fourth is deferred and the customer must see it.
    const withSketch = basis({ sketch: buildSketch([
      { op: "add_route", path: "/om", title: "Om oss" },
      { op: "add_route", path: "/meny", title: "Meny" },
      { op: "add_route", path: "/kontakt", title: "Kontakt" },
    ], "Kafé Linnea") });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: withSketch });
    if (!saved.ok) throw new Error("save failed");

    const unacknowledged = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    expect(unacknowledged).toMatchObject({ ok: false, reason: "capacity" });
    const report = !unacknowledged.ok && unacknowledged.reason === "capacity" ? unacknowledged.capacity : null;
    expect(report?.items.find((item) => item.key === "pages")).toMatchObject({ outcome: "deferred", ids: ["/kontakt"] });
    expect(confirmedRows()).toHaveLength(0);

    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: "0".repeat(64) }))
      .toMatchObject({ ok: false, reason: "capacity" });
    const acknowledged = await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: report!.digest });
    expect(acknowledged).toMatchObject({ ok: true, capacity: report });
    expect(confirmedRows()[0]?.payload?.capacity).toEqual(report);

    await savePreparationDraft(owner, {
      baseRevision: 1, saveId: SAVE_B, by: "customer", basis: basis({ prompt: "x".repeat(CHAT_CAP + 1) }),
    });
    const draft = await readPreparationDraft(owner);
    const rejected = await confirmPreparation(owner, { revision: 2, digest: draft!.digest, acknowledgedCapacity: report!.digest });
    expect(rejected).toMatchObject({ ok: false, reason: "capacity" });
  });

  // L4 PR F, S4: the confirmation counts the plan the start will build, with the same revision and catalogue.
  it("shows the sketch build's plan before confirming: the functions and connections the start then builds", async () => {
    const withSketch = basis({ sketch: buildSketch([
      { op: "add_part", kind: "capability", title: "Sök", capabilityId: "site-search" },
      { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true },
    ], "Kafé Linnea") });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: withSketch });
    if (!saved.ok) throw new Error("save failed");

    const first = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const report = !first.ok && first.reason === "capacity" ? first.capacity : null;
    expect(report?.items.find((item) => item.key === "hardConnections")).toMatchObject({ outcome: "deferred", ids: ["payments"] });
    expect(report?.items.find((item) => item.key === "sketch")?.customerText).toMatch(/^Skissen följer med i bygget/);
    expect(report?.items.map((item) => item.customerText).join(" ")).not.toMatch(/följer inte med|fryses inför skissbygget/);
    const confirmed = await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: report!.digest });
    if (!confirmed.ok) throw new Error("confirm failed");

    const claimed = await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    if (!claimed.ok) throw new Error("claim failed");
    const plan = planSketchBuild(claimed.frozen, { ...(await sketchDossierCatalogue()), sourceSeeds: null })!;
    expect(plan.preparation).toMatchObject({ id: confirmed.id, revision: 1 });
    expect(report?.items.find((item) => item.key === "softFunctions"))
      .toMatchObject({ requested: plan.choices.dossierIds?.length ?? 0 });
    expect(plan.report.find((item) => item.key === "connections")?.ids).toEqual(["payments"]);
  });

  // N1 (the review of #2260): the lab's first draft has no order text, and the start refuses one without.
  it("refuses a basis without the customer's own order text before reading anything, and freezes nothing (N1)", async () => {
    const lab = basis({ entry: "lab", prompt: "", sketch: sketchWithSource() });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: lab });
    if (!saved.ok) throw new Error("save failed");

    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest })).toEqual({ ok: false, reason: "empty_prompt" });
    const blank = await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer", basis: { ...lab, prompt: " \n\t " } });
    if (!blank.ok) throw new Error("save failed");
    expect(await confirmPreparation(owner, { revision: 2, digest: blank.digest })).toEqual({ ok: false, reason: "empty_prompt" });
    expect(sourcesMock.resolve).not.toHaveBeenCalled();
    expect(facts.read).not.toHaveBeenCalled();
    expect(confirmedRows()).toHaveLength(0);
    expect(draftRow()?.payload?.confirmed).toBeNull();

    // The builder's way: the composer's text is saved into the basis before the confirmation, which then goes through.
    sourcesMock.resolve.mockResolvedValue({ ok: true, sources: frozenSources(frozenSource("@magicui/marquee", "a".repeat(64))) });
    const synced = await savePreparationDraft(owner, { baseRevision: 2, saveId: "55555555-5555-4555-8555-555555555555",
      by: "customer", basis: { ...lab, prompt: "Ett kafé i Malmö med uteservering" } });
    if (!synced.ok) throw new Error("save failed");
    const ask = await confirmPreparation(owner, { revision: 3, digest: synced.digest });
    const ack = !ask.ok && ask.reason === "capacity" ? ask.capacity.digest : undefined;
    expect(await confirmPreparation(owner, { revision: 3, digest: synced.digest, acknowledgedCapacity: ack }))
      .toMatchObject({ ok: true, revision: 3 });
    expect(await claimPreparationStart(owner, { revision: 3, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
  });

  it("refuses a sketch whose plan rejects, also when the customer acknowledged the report, and names the part", async () => {
    const withSketch = basis({ sketch: buildSketch([
      { op: "add_part", kind: "capability", title: "Bokningsförfrågan", capabilityId: "booking-request" },
    ], "Kafé Linnea") });
    const saved = await savePreparationDraft(owner, { baseRevision: null, saveId: SAVE_A, by: "customer", basis: withSketch });
    if (!saved.ok) throw new Error("save failed");

    const first = await confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const report = !first.ok && first.reason === "capacity" ? first.capacity : null;
    expect(report?.items.find((item) => item.key === "sketch")).toMatchObject({ outcome: "rejected", ids: ["booking-request"] });
    expect(await confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: report!.digest }))
      .toMatchObject({ ok: false, reason: "capacity" });
    expect(confirmedRows()).toHaveLength(0);
    expect(draftRow()?.payload?.confirmed).toBeNull();
  });
});

// L4 PR F, R1 (G7): a confirmation can be replaced between the start's claim and its receipt.
describe("holding the confirmation after admission (R1)", () => {
  it("holds the confirmation the start claimed while the pointer names it, and puts the claim on the admitted key", async () => {
    const confirmed = await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 });
    receiptFor(KEY_1, confirmed.id);

    expect(await holdPreparationAfterAdmission(owner, confirmed.id, KEY_1)).toBe(true);
    expect(draftRow()?.payload?.confirmed).toMatchObject({ id: confirmed.id, startedBy: KEY_1 });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_3 }))
      .toEqual({ ok: false, reason: "already_started", startedBy: KEY_1 });
  });

  it("refuses an admitted order whose confirmation was replaced between the claim and the receipt", async () => {
    facts.read.mockResolvedValue(businessFacts("040-12 34 56", "2026-12-01T10:00:00.000Z"));
    const first = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 }))
      .toMatchObject({ ok: true, frozen: { id: first.id } });
    // Before KEY_1's receipt exists the facts change and the customer confirms again: a new id, a new pointer.
    facts.read.mockResolvedValue(businessFacts("040-65 43 21", "2026-12-02T10:00:00.000Z"));
    const again = await confirmPreparation(owner, { revision: 1, digest: first.digest });
    if (!again.ok) throw new Error("reconfirm failed");
    expect(again.id).not.toBe(first.id);
    receiptFor(KEY_1, first.id);

    expect(await holdPreparationAfterAdmission(owner, first.id, KEY_1)).toBe(false);
    expect(draftRow()?.payload?.confirmed).toMatchObject({ id: again.id, startedBy: null });
    // The stream fails KEY_1's receipt; the new confirmation is free for its own start.
    receiptFor(KEY_1, first.id, { failed: true });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 }))
      .toMatchObject({ ok: true, frozen: { id: again.id } });
  });

  it("holds nothing for an account that lost the project", async () => {
    const confirmed = await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    fake.projectOwners.set(owner.projectId, "user-2");

    expect(await holdPreparationAfterAdmission(owner, confirmed.id, KEY_1)).toBe(false);
  });
});

// N4 (G7, the review of #2260): the order of the statements. The race itself is the Postgres lane's
// (`build-preparation.postgres.test.ts`); this fake has no snapshots or locks.
describe("moving the pointer away from the same revision (N4)", () => {
  const texts = (from: number) => fake.statements.slice(from).map((s) => s.text);

  it("locks the draft row in a transaction first and looks for live orders only in the move after it", async () => {
    facts.read.mockResolvedValue(businessFacts("040-12 34 56", "2026-12-01T10:00:00.000Z"));
    const first = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    facts.read.mockResolvedValue(businessFacts("040-65 43 21", "2026-12-02T10:00:00.000Z"));
    const from = fake.statements.length;

    const again = await confirmPreparation(owner, { revision: 1, digest: first.digest });
    expect(again).toMatchObject({ ok: true });
    const run = texts(from);
    const begin = run.indexOf("begin");
    expect(begin).toBeGreaterThan(-1);
    expect(run.slice(begin)).toEqual([
      "begin",
      "select set_config('idle_in_transaction_session_timeout', $1, true)",
      "select set_config('lock_timeout', $1, true)",
      expect.stringMatching(/^select "id" from "prompt_handoffs" where .* for update$/),
      expect.stringMatching(/^update "prompt_handoffs" set "payload" = jsonb_set\("prompt_handoffs"\."payload", '\{confirmed\}'.* not exists \(select 1 from "prompt_handoffs" "receipt" where /),
      "commit",
    ]);
    expect(fake.statements.filter((s) => s.text.startsWith("select set_config")).map((s) => s.params)).toEqual([["5000"], ["5000"]]);
    expect(draftRow()?.payload?.confirmed).toEqual({ revision: 1, digest: first.digest, id: again.ok && again.id, startedBy: null });
  });

  // R1 on #2262: a lock wait that runs out (55P03, wrapped by drizzle) is a «try again», never a 500 or a moved pointer.
  it("answers busy when the draft row's lock wait runs out, rolls back, and confirms on the next try", async () => {
    facts.read.mockResolvedValue(businessFacts("040-12 34 56", "2026-12-01T10:00:00.000Z"));
    const first = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    facts.read.mockResolvedValue(businessFacts("040-65 43 21", "2026-12-02T10:00:00.000Z"));
    const pointerBefore = structuredClone(draftRow()?.payload?.confirmed);
    fake.onStatement((text) => {
      if (text.endsWith(" for update")) {
        throw Object.assign(new Error("Failed query"), {
          cause: Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }),
        });
      }
    });
    const from = fake.statements.length;

    expect(await confirmPreparation(owner, { revision: 1, digest: first.digest })).toEqual({ ok: false, reason: "busy" });
    const run = texts(from);
    expect(run.slice(run.indexOf("begin"))).toEqual([
      "begin",
      "select set_config('idle_in_transaction_session_timeout', $1, true)",
      "select set_config('lock_timeout', $1, true)",
      expect.stringMatching(/ for update$/),
      "rollback",
    ]);
    expect(draftRow()?.payload?.confirmed).toEqual(pointerBefore);

    fake.onStatement(() => undefined);
    const again = await confirmPreparation(owner, { revision: 1, digest: first.digest });
    expect(again).toMatchObject({ ok: true });
    expect(draftRow()?.payload?.confirmed).toEqual({ revision: 1, digest: first.digest, id: again.ok && again.id, startedBy: null });
  });

  it("throws any other failure under the lock as before", async () => {
    facts.read.mockResolvedValue(businessFacts("040-12 34 56", "2026-12-01T10:00:00.000Z"));
    const first = await confirmedRevision();
    facts.read.mockResolvedValue(businessFacts("040-65 43 21", "2026-12-02T10:00:00.000Z"));
    fake.onStatement((text) => {
      if (text.endsWith(" for update")) throw Object.assign(new Error("deadlock detected"), { code: "40P01" });
    });
    // drizzle wraps the driver's error (`cause`), as it does the 55P03 above.
    await expect(confirmPreparation(owner, { revision: 1, digest: first.digest }))
      .rejects.toMatchObject({ cause: { code: "40P01" } });
  });

  it("keeps the pointer on an order admitted after the confirmation's first look, while it waits for the lock", async () => {
    facts.read.mockResolvedValue(businessFacts("040-12 34 56", "2026-12-01T10:00:00.000Z"));
    const first = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    facts.read.mockResolvedValue(businessFacts("040-65 43 21", "2026-12-02T10:00:00.000Z"));
    // The order's receipt (its check after admission already wrote KEY_1 on the claim) lands as the lock is asked for.
    fake.onStatement((text) => {
      if (text.endsWith(" for update")) receiptFor(KEY_1, first.id);
    });
    const from = fake.statements.length;

    expect(await confirmPreparation(owner, { revision: 1, digest: first.digest }))
      .toEqual({ ok: false, reason: "already_started", id: first.id, startedBy: KEY_1 });
    expect(texts(from)).toEqual(expect.arrayContaining(["begin", "commit"]));
    expect(draftRow()?.payload?.confirmed).toMatchObject({ id: first.id, startedBy: KEY_1 });
    // No second start: with the changed facts the claim asks for a new confirmation, which is refused as above.
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 }))
      .toEqual({ ok: false, reason: "facts_changed" });
    expect(await confirmPreparation(owner, { revision: 1, digest: first.digest }))
      .toEqual({ ok: false, reason: "already_started", id: first.id, startedBy: KEY_1 });
  });

  it("moves a first confirmation and a new revision's in one statement, without a transaction", async () => {
    const first = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    receiptFor(KEY_1, first.id);
    await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer", basis: basis({ prompt: "Andra" }) });
    const second = await readPreparationDraft(owner);
    expect(await confirmPreparation(owner, { revision: 2, digest: second!.digest })).toMatchObject({ ok: true, revision: 2 });

    expect(fake.statements.map((s) => s.text)).not.toContain("begin");
    expect(fake.statements.some((s) => s.text.endsWith("for update"))).toBe(false);
  });
});

describe("claiming the confirmed revision for a start", () => {
  // §5 prov 1, the service half: the stream's half is PR C's.
  it("refuses a start from a revision changed after confirming, and leaves the confirmed row as it was", async () => {
    const confirmed = await confirmedRevision();
    const frozenBefore = structuredClone(fake.rows.get(confirmed.id));
    await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer", basis: basis({ prompt: "Ändrad skiss" }) });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 }))
      .toEqual({ ok: false, reason: "unconfirmed_changes" });
    expect(fake.rows.get(confirmed.id)).toEqual(frozenBefore);
    expect(draftRow()?.payload?.confirmed).toMatchObject({ revision: 1, startedBy: null });
  });

  it("hands out the frozen basis and keeps the claim for the same key", async () => {
    const confirmed = await confirmedRevision();

    const claimed = await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    expect(claimed).toMatchObject({ ok: true, frozen: { id: confirmed.id, revision: 1, digest: confirmed.digest, basis: basis() } });
    expect(draftRow()?.payload?.confirmed).toMatchObject({ id: confirmed.id, startedBy: KEY_1 });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });

    // Confirming the same revision again never drops the claim.
    expect(await confirmPreparation(owner, { revision: 1, digest: confirmed.digest })).toMatchObject({ ok: true, id: confirmed.id });
    expect(draftRow()?.payload?.confirmed).toMatchObject({ startedBy: KEY_1 });
  });

  it("names a revision that was never confirmed or is no longer the latest", async () => {
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toEqual({ ok: false, reason: "not_found" });
    await confirmedRevision();
    await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer", basis: basis({ prompt: "Andra" }) });
    const second = await readPreparationDraft(owner);
    await confirmPreparation(owner, { revision: 2, digest: second!.digest });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toEqual({ ok: false, reason: "not_latest" });
    expect(await claimPreparationStart(owner, { revision: 3, buildRequestKey: KEY_1 })).toEqual({ ok: false, reason: "not_found" });
    expect(await claimPreparationStart(owner, { revision: 2, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
  });

  // §5 prov 12, second half, and the one-click reconfirmation.
  it("refuses a start when the facts changed after confirming; confirming again lets it through", async () => {
    facts.read.mockResolvedValue(businessFacts("040-12 34 56", "2026-12-01T10:00:00.000Z"));
    const first = await confirmedRevision();
    facts.read.mockResolvedValue(businessFacts("040-65 43 21", "2026-12-02T10:00:00.000Z"));

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toEqual({ ok: false, reason: "facts_changed" });
    const again = await confirmPreparation(owner, { revision: 1, digest: first.digest });
    expect(again).toMatchObject({ ok: true, revision: 1, digest: first.digest });
    expect(again.ok && again.id).not.toBe(first.id);
    expect(confirmedRows()).toHaveLength(2);
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
  });

  it("throws instead of reading unreadable facts as unchanged", async () => {
    await confirmedRevision();
    facts.read.mockRejectedValue(new Error("connection reset"));

    await expect(claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).rejects.toThrow("connection reset");
    expect(draftRow()?.payload?.confirmed).toMatchObject({ startedBy: null });
  });

  // The coordinator's addition 2.
  it("lets a new key take over a claim that never became an accepted order", async () => {
    await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ ok: true });
    expect(draftRow()?.payload?.confirmed).toMatchObject({ startedBy: KEY_2 });
  });

  it("refuses a new key while an order admitted from the confirmation is live, and lets that order replay", async () => {
    const confirmed = await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    receiptFor(KEY_1, confirmed.id);

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 }))
      .toEqual({ ok: false, reason: "already_started", startedBy: KEY_1 });
    expect(draftRow()?.payload?.confirmed).toMatchObject({ startedBy: KEY_1 });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    // Completed is still live: the revision was built.
    receiptFor(KEY_1, confirmed.id, { pending: false, versionId: "version-1" });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ reason: "already_started" });
  });

  // The review of 1ac0172c8, finding 1: the claim moved off the key that then built.
  it("refuses every other key once any order is live on the confirmation, also the key that took the claim over", async () => {
    const confirmed = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ ok: true });
    receiptFor(KEY_1, confirmed.id, { pending: false, versionId: "version-1" });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_3 }))
      .toEqual({ ok: false, reason: "already_started", startedBy: KEY_2 });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ reason: "already_started" });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    expect(draftRow()?.payload?.confirmed).toMatchObject({ startedBy: KEY_1 });
  });

  // The review of 1ac0172c8, finding 3, and the coordinator's addition 2.
  it.each([
    ["failed (failBuildRequest, cost 0)", { failed: true }],
    ["was stopped and settled without a version", { stopRequested: true, settled: true }],
    ["was stopped and completed without a version", { stopRequested: true, pending: false }],
    ["stopped, then ended as a stopped build does", { stopRequested: true, failed: true, settled: true }],
  ])("lets a new key take over when the order on the confirmation %s", async (_, ended) => {
    const confirmed = await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    receiptFor(KEY_1, confirmed.id, ended);

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ ok: true });
    expect(draftRow()?.payload?.confirmed).toMatchObject({ startedBy: KEY_2 });
  });

  // Review of #2251, F2: Avbryt frees the account at once, but the stopped build still runs, saves what it has
  // and is charged. Until it has ended the confirmation stays locked; a receipt that outlived its build does not.
  it("refuses a new key while the stopped order's build still runs, and lets one in once it outlived it", async () => {
    const confirmed = await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    receiptFor(KEY_1, confirmed.id, { stopRequested: true });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 }))
      .toEqual({ ok: false, reason: "already_started", startedBy: KEY_1 });
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_2)).toEqual({ requestKey: KEY_1 });

    receiptFor(KEY_1, confirmed.id, { stopRequested: true }, owner, Date.now() - (BUILD_REQUEST_DEAD_AFTER_SECONDS + 60) * 1000);
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_2)).toBeNull();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ ok: true });
  });

  // The review of PR A (påverkan 2), fixed in PR C: Avbryt pressed, but the build still finished and was charged.
  it("refuses a new key when the stopped order on the confirmation still saved a version", async () => {
    const confirmed = await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    receiptFor(KEY_1, confirmed.id, { stopRequested: true, pending: false, versionId: "version-1" });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 }))
      .toEqual({ ok: false, reason: "already_started", startedBy: KEY_1 });
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_2)).toEqual({ requestKey: KEY_1 });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
  });

  it("treats a stop before admission (the receipt's tombstone) as no live order", async () => {
    await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    receiptFor(KEY_1, null, { digest: "stopped", pending: false, failed: true, stopRequested: true });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ ok: true });
  });

  it("is not locked by orders that name no confirmation, another confirmation, or another account", async () => {
    const confirmed = await confirmedRevision();
    await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 });
    receiptFor(KEY_1, null);
    receiptFor(KEY_2, "prep:" + "0".repeat(64));
    receiptFor(KEY_3, confirmed.id, {}, { userId: "user-2", projectId: owner.projectId });

    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ ok: true });
  });
});

// PR C: the check after admission, for two keys that both passed the claim before either receipt existed.
describe("another live order on the confirmation after admission", () => {
  it("lets exactly one of two admitted keys build: the one that looks first and finds none", async () => {
    const confirmed = await confirmedRevision();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_1 })).toMatchObject({ ok: true });
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_2 })).toMatchObject({ ok: true });
    receiptFor(KEY_1, confirmed.id);
    // KEY_1 looks before KEY_2's receipt exists: it builds.
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_1)).toBeNull();
    receiptFor(KEY_2, confirmed.id);
    // KEY_2 finds KEY_1's order, fails its own receipt (as the stream does) and builds nothing.
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_2)).toEqual({ requestKey: KEY_1 });
    receiptFor(KEY_2, confirmed.id, { failed: true });
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_1)).toBeNull();
    expect(await claimPreparationStart(owner, { revision: 1, buildRequestKey: KEY_3 }))
      .toMatchObject({ ok: false, reason: "already_started" });
  });

  it.each([
    ["failed", { failed: true }],
    ["stopped and settled without a version", { stopRequested: true, settled: true }],
  ])("does not count an order that %s, the caller's own, or one of another confirmation or account", async (_, ended) => {
    const confirmed = await confirmedRevision();
    receiptFor(KEY_1, confirmed.id);
    receiptFor(KEY_2, confirmed.id, ended);
    receiptFor(KEY_3, "prep:" + "0".repeat(64));
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_1)).toBeNull();
    receiptFor(KEY_3, confirmed.id, {}, { userId: "user-2", projectId: owner.projectId });
    expect(await findOtherLivePreparationOrder(owner, confirmed.id, KEY_1)).toBeNull();
  });
});

// §5 prov 13.
describe("what the service writes", () => {
  it("touches prompt_handoffs only: no chat, no message, no project data", async () => {
    await confirmedRevision();
    await savePreparationDraft(owner, { baseRevision: 1, saveId: SAVE_B, by: "customer", basis: basis({ prompt: "Två" }) });
    const draft = await readPreparationDraft(owner);
    await confirmPreparation(owner, { revision: 2, digest: draft!.digest });
    await claimPreparationStart(owner, { revision: 2, buildRequestKey: KEY_1 });

    const writes = fake.statements.filter((s) => /^(insert|update|delete)/.test(s.text));
    expect(writes.length).toBeGreaterThan(0);
    for (const { text } of writes) expect(text).toMatch(/^(insert into|update) "prompt_handoffs" /);
    for (const { text } of fake.statements) expect(text).not.toMatch(/engine_chats|engine_messages|project_data/);
  });
});
