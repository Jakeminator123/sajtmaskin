// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { OpeningAiImageRequest } from "./ai-opening-image";

const mocks = vi.hoisted(() => ({
  createSession: vi.fn(),
  available: vi.fn(),
  search: vi.fn(),
}));
vi.mock("./ai-opening-image", async (original) => ({
  ...await original<typeof import("./ai-opening-image")>(),
  createOpeningAiImageSession: mocks.createSession,
  openingAiImageAvailable: mocks.available,
}));
vi.mock("./priority-stock-photo", async (original) => ({
  ...await original<typeof import("./priority-stock-photo")>(),
  resolvePriorityStockPhoto: mocks.search,
}));

import { OPENING_PHOTO_SLOT_INSTRUCTION } from "@/lib/gen/build-spec/design-plan";
import { openingSubjectSource, plansOpeningImagePrefetch, startOpeningImagePrefetch } from "./opening-image-prefetch";

const SUBJECT = "Bilverkstad med verktygsvagn";
const photo = { url: "https://images.unsplash.com/photo-1", query: SUBJECT, source: "unsplash", credit: { name: "A", profile: "p" } };

type Plan = {
  direction?: "image-led" | "type-led";
  changeScope?: string;
  subject?: string | null;
  searchQuery?: string;
  selected?: { source: string } | null;
  order?: { description: string; evidence: string; route?: string | null };
  generationMode?: "init" | "followUp";
};
function spec(plan: Plan = {}): BuildSpec {
  const subject = plan.subject === undefined ? SUBJECT : plan.subject;
  return {
    generationMode: plan.generationMode ?? "init",
    changeScope: plan.changeScope ?? "redesign",
    designPlan: {
      composition: { direction: plan.direction ?? "image-led" },
      imagery: {
        opening: {
          route: "/", section: "hero", requestedSubject: subject, fallback: "graphic",
          selected: plan.selected ?? null,
          ...(plan.searchQuery && { searchQuery: plan.searchQuery }),
        },
      },
      sectionDecisions: plan.order ? [{
        action: "change", aspect: "imagery", route: plan.order.route ?? "/", section: "hero", direction: null,
        description: plan.order.description, evidence: plan.order.evidence,
      }] : [],
    },
  } as unknown as BuildSpec;
}

let planned: Promise<OpeningAiImageRequest | null> | undefined;
const session = { generate: vi.fn(), prefetch: vi.fn(), settle: vi.fn() };

function start(plan: Plan = {}, extra: Partial<Parameters<typeof startOpeningImagePrefetch>[0]> = {}) {
  return startOpeningImagePrefetch({
    chatId: "c",
    systemPrompt: `## Version-bound design plan\n${OPENING_PHOTO_SLOT_INSTRUCTION}\n{}`,
    imageGenerations: true,
    buildSpec: spec(plan),
    originalPrompt: "En hemsida för vår bilverkstad",
    isFollowUp: false,
    isRepair: false,
    signal: new AbortController().signal,
    ...extra,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  planned = undefined;
  session.prefetch.mockImplementation((next: Promise<OpeningAiImageRequest | null>) => { planned = next; });
  mocks.createSession.mockReturnValue(session);
  mocks.available.mockReturnValue(true);
  mocks.search.mockResolvedValue(null);
});

// AIBILDSPILL: a prefetched image without the opening's slot was made, paid
// for and thrown away (`opening_image_unused`, 2 of 2 on staging 2026-12-10).
it("starts no image when the code generation was not asked for the opening's photo slot", () => {
  const fallbackPrompt = "## Version-bound design plan\nIf the opening has no selected source, use its graphic or typographic fallback.";
  expect(start({}, { systemPrompt: fallbackPrompt })).toBeUndefined();
  expect(start({}, { systemPrompt: "" })).toBeUndefined();
  expect(mocks.createSession).not.toHaveBeenCalled();
  expect(mocks.search).not.toHaveBeenCalled();
});

it("plans the image, and so the slot, on the same conditions as the prefetch, never with the flag off", () => {
  const plan = (buildPlan: Plan = {}, extra: Partial<Parameters<typeof plansOpeningImagePrefetch>[0]> = {}) =>
    plansOpeningImagePrefetch({
      imageGenerations: true, buildSpec: spec(buildPlan),
      originalPrompt: "En hemsida för vår bilverkstad", isFollowUp: false, isRepair: false, ...extra,
    });
  expect(plan()).toBe(true);
  expect(mocks.available).toHaveBeenLastCalledWith(expect.objectContaining({ imageGenerations: true }));
  expect(plan({ selected: { source: "customer-upload" } })).toBe(false);
  expect(plan({ selected: { source: "customer-choice" } })).toBe(false);
  expect(plan({}, { originalPrompt: "Använd https://unsplash.com/photos/abc-XYZ123def45 som hero" })).toBe(false);
  expect(plan({}, { isFollowUp: true })).toBe(false);
  expect(plan({}, { isRepair: true })).toBe(false);
  expect(plan({ direction: "type-led" })).toBe(false);
  expect(plan({ subject: null })).toBe(false);
  mocks.available.mockReturnValue(false);
  expect(plan()).toBe(false);
});

it("starts the image with the code when an image-led first build's search finds no photo", async () => {
  const signal = new AbortController().signal;
  expect(start({}, { signal })).toBe(session);
  expect(mocks.createSession).toHaveBeenCalledExactlyOnceWith({ chatId: "c", imageGenerations: true, signal });
  await expect(planned).resolves.toEqual({
    subject: SUBJECT, avoid: "", mood: "", width: 1440, height: 900, style: "photo", reason: "missing-photo",
  });
  expect(mocks.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    role: "hero", subject: SUBJECT, avoid: "", mood: "", width: 1440, height: 900,
  }), expect.any(String), "En hemsida för vår bilverkstad");
});

it("starts no image when the search finds a photo, on the subject or on the brief's search words", async () => {
  mocks.search.mockResolvedValueOnce(photo);
  start();
  await expect(planned).resolves.toBeNull();
  mocks.search.mockResolvedValueOnce(null).mockResolvedValueOnce(photo);
  start({ searchQuery: "car workshop tools" });
  await expect(planned).resolves.toBeNull();
  expect(mocks.search.mock.calls[2][0]).toMatchObject({ subject: "car workshop tools" });
});

// Mergvakten PR #2187, F1: the subject's own "no …" goes word for word, not into
// the avoid that is read against the English query.
it("passes the subject's own exclusions word for word to the search on the brief's search words", async () => {
  start({ subject: "Bilverkstad med verktygsvagn, inga bilar tack", searchQuery: "car workshop tools" });
  await planned;
  expect(mocks.search.mock.calls[1][0]).toMatchObject({ subject: "car workshop tools", avoid: "", excluded: [" bilar tack"] });
});

it("asks for the AI image at once, without a search, when the subject asks for one", async () => {
  start({ subject: "Tecknad trädgård med växthus" });
  await expect(planned).resolves.toMatchObject({ style: "illustrated", reason: "preferred" });
  expect(mocks.search).not.toHaveBeenCalled();
});

it("starts on a follow-up only when the customer orders the opening's subject", async () => {
  const order = { description: SUBJECT, evidence: "bilden högst upp" };
  const prompt = "Byt bilden högst upp till en bilverkstad";
  expect(start({ order, direction: "type-led" }, { isFollowUp: true, originalPrompt: prompt })).toBe(session);
  expect(start({ order }, { isFollowUp: true, originalPrompt: prompt })).toBe(session);
  expect(mocks.createSession).toHaveBeenCalledTimes(2);
});

// The builds the plan gives no known subject keep today's flow exactly: no
// creator is made here, no search runs, and finalize makes its own creator.
it.each<[string, Plan, Partial<Parameters<typeof startOpeningImagePrefetch>[0]>]>([
  ["no requested subject", { subject: null }, {}],
  ["a blank requested subject", { subject: "  " }, {}],
  ["a type-led plan without an order", { direction: "type-led" }, {}],
  ["a copy change", { changeScope: "copy" }, {}],
  ["an image-led follow-up without an order", {}, { isFollowUp: true }],
  ["a repair of a saved version", {}, { isRepair: true }],
  ["the customer's own photo", { selected: { source: "customer-upload" } }, {}],
  ["the customer's chosen photo", { selected: { source: "customer-choice" } }, {}],
  ["a named Unsplash photo in the order", {}, { originalPrompt: "Använd https://unsplash.com/photos/abc-XYZ123def45 som hero" }],
  ["an order evidenced outside this prompt", { direction: "type-led", order: { description: SUBJECT, evidence: "inte här" } }, {}],
  ["an order for another page", { direction: "type-led", order: { description: SUBJECT, evidence: "En hemsida", route: "/om" } }, {}],
  ["a build already stopped", {}, { signal: AbortSignal.abort() }],
])("does nothing ahead of finalize for %s", (_name, plan, extra) => {
  expect(start(plan, extra)).toBeUndefined();
  expect(mocks.createSession).not.toHaveBeenCalled();
  expect(mocks.search).not.toHaveBeenCalled();
});

it("does nothing when the flag, the switch or the keys turn the creator off", () => {
  mocks.createSession.mockReturnValue(undefined);
  expect(start({}, { imageGenerations: false })).toBeUndefined();
  mocks.available.mockReturnValue(false);
  expect(start()).toBeUndefined();
  expect(mocks.createSession).toHaveBeenCalledOnce();
  expect(mocks.search).not.toHaveBeenCalled();
});

it("orders no image after a search when the build was stopped meanwhile", async () => {
  const build = new AbortController();
  mocks.search.mockImplementation(async () => { build.abort(); return null; });
  start({ searchQuery: "car workshop tools" }, { signal: build.signal });
  await expect(planned).resolves.toBeNull();
  expect(mocks.search).toHaveBeenCalledOnce();
});

it("reads the same opening condition as finalize's image step", () => {
  expect(openingSubjectSource(spec(), "x")).toBe("image-led");
  expect(openingSubjectSource(spec({ changeScope: "copy" }), "x")).toBeNull();
  expect(openingSubjectSource(spec({ direction: "type-led" }), "x")).toBeNull();
  const order = { description: SUBJECT, evidence: "byt bilden" };
  expect(openingSubjectSource(spec({ direction: "type-led", order }), "byt bilden nu")).toBe("customer-order");
  expect(openingSubjectSource(spec({ order }), "byt bilden nu")).toBe("customer-order");
  expect(openingSubjectSource(spec({ direction: "type-led", order: { ...order, route: null } }), "byt bilden nu")).toBe("customer-order");
  expect(openingSubjectSource(spec({ direction: "type-led", order: { ...order, description: "annat" } }), "byt bilden nu")).toBeNull();
  expect(openingSubjectSource(undefined, "x")).toBeNull();
});
