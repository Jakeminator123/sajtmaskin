import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getKostnadsfriPageBySlug = vi.hoisted(() => vi.fn());
const createKostnadsfriPage = vi.hoisted(() => vi.fn());
const insertQuickInvitation = vi.hoisted(() => vi.fn());
const markKostnadsfriPageSent = vi.hoisted(() => vi.fn());
const listKostnadsfriPages = vi.hoisted(() => vi.fn());
const listKostnadsfriPagesAfterId = vi.hoisted(() => vi.fn());
const getKostnadsfriVisitStats = vi.hoisted(() => vi.fn());
const getKostnadsfriGenerationBySlug = vi.hoisted(() => vi.fn());
const getKostnadsfriQuickBuilderBySlug = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/kostnadsfri-quick-builder-stats", () => ({ getKostnadsfriQuickBuilderBySlug }));
const getKostnadsfriRegisterSteps = vi.hoisted(() => vi.fn());
const getKostnadsfriAccountSavedBySlug = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/kostnadsfri-step-stats", () => ({ getKostnadsfriRegisterSteps, getKostnadsfriAccountSavedBySlug }));
const findKostnadsfriSuppressions = vi.hoisted(() => vi.fn());
const getKostnadsfriSuppression = vi.hoisted(() => vi.fn());
const listKostnadsfriSuppressions = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/kostnadsfri-mail-suppressions", () => ({
  findKostnadsfriSuppressions,
  getKostnadsfriSuppression,
  listKostnadsfriSuppressions,
}));
const recordKostnadsfriMailEventForSubscribedPage = vi.hoisted(() => vi.fn());
const createKostnadsfriPageWithMailEvent = vi.hoisted(() => vi.fn());
const registerQuickMailLink = vi.hoisted(() => vi.fn());
const prepareQuickEmailImage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/kostnadsfri-quick-mail-link", () => ({ registerQuickMailLink }));
const ensureQuickDemo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/kostnadsfri-quick", () => ({ ensureQuickDemo }));
vi.mock("@/lib/kostnadsfri/quick-email-image", () => ({ prepareQuickEmailImage }));
const hasQuickPageGif = vi.hoisted(() => vi.fn());
vi.mock("@/lib/kostnadsfri/quick-email-gif-store", () => ({ hasQuickPageGif }));
// Passes through to the real stored-site reader unless a test makes it reject.
const quickSiteGuard = vi.hoisted(() => ({ reject: false, calls: [] as unknown[] }));
vi.mock("@/lib/kostnadsfri/quick-site", async (original) => {
  const actual = await original<typeof import("@/lib/kostnadsfri/quick-site")>();
  return {
    ...actual,
    isQuickSite: (value: unknown) => {
      if (!quickSiteGuard.reject) return actual.isQuickSite(value);
      quickSiteGuard.calls.push(value);
      return false;
    },
  };
});

vi.mock("@/lib/db/services/kostnadsfri", () => ({
  getKostnadsfriPageBySlug,
  createKostnadsfriPage,
  insertQuickInvitation,
  markKostnadsfriPageSent,
  listKostnadsfriPages,
  listKostnadsfriPagesAfterId,
  getKostnadsfriVisitStats,
  getKostnadsfriGenerationBySlug,
  recordKostnadsfriMailEventForSubscribedPage,
  createKostnadsfriPageWithMailEvent,
}));

vi.mock("@/lib/auth/auth", () => ({
  hashPassword: vi.fn((password: string) => `hash:${password}`),
}));

import { GET, POST } from "./route";
import { newQuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import {
  parseKostnadsfriRegisterEnvelopes,
  parseKostnadsfriRegisterResponse,
} from "@/lib/kostnadsfri/mail-register-contract";

const API_KEY = "test-api-key";

/** Minimal stored row; only the fields the route serializes matter here. */
function pageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    slug: "acme-ab",
    password_hash: "hash:hemligt",
    company_name: "Acme AB",
    industry: null,
    website: null,
    contact_email: null,
    contact_name: null,
    extra_data: null,
    status: "active",
    created_at: new Date("2026-09-01T10:00:00.000Z"),
    updated_at: new Date("2026-09-01T10:00:00.000Z"),
    expires_at: null,
    consumed_at: null,
    sent_at: null,
    source: null,
    ...overrides,
  };
}

function postRequest(body: unknown, apiKey: string | null = API_KEY) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey !== null) headers["x-api-key"] = apiKey;
  return new NextRequest("http://localhost/api/kostnadsfri", {
    method: "POST",
    body: JSON.stringify(body),
    headers,
  });
}

function getRequest(apiKey: string | null = API_KEY, query = "") {
  const headers: Record<string, string> = {};
  if (apiKey !== null) headers["x-api-key"] = apiKey;
  return new NextRequest(`http://localhost/api/kostnadsfri${query}`, { method: "GET", headers });
}

beforeEach(() => {
  process.env.KOSTNADSFRI_API_KEY = API_KEY;
  process.env.KOSTNADSFRI_PASSWORD_SEED = "test-seed";
  getKostnadsfriVisitStats.mockResolvedValue({ perSlug: [], recent: [], truncated: false });
  getKostnadsfriGenerationBySlug.mockResolvedValue(new Map());
  getKostnadsfriQuickBuilderBySlug.mockImplementation(async (rows: { slug: string }[]) =>
    new Map(rows.map(({ slug }) => [slug, { activated: false, completedEdits: 0, mailMessageId: null }])));
  getKostnadsfriRegisterSteps.mockResolvedValue({ bySlug: new Map(), complete: true });
  getKostnadsfriAccountSavedBySlug.mockResolvedValue(new Map());
  hasQuickPageGif.mockResolvedValue(false);
  findKostnadsfriSuppressions.mockResolvedValue(new Map());
  getKostnadsfriSuppression.mockResolvedValue(null);
  listKostnadsfriSuppressions.mockResolvedValue({ addresses: [], complete: true });
});

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.KOSTNADSFRI_API_KEY;
  delete process.env.KOSTNADSFRI_PASSWORD_SEED;
});

describe("POST /api/kostnadsfri", () => {
  it("returns a pending hint and then a ready image for the same unsent message", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      const trace = { mailId: "b".repeat(32), variant: "rent" };
      const input = { companyName: "Kafé Exempel AB", industry: "Restaurang/Café", profile: { businessDescription: "Kafé med kaffe och bakverk." }, contactEmail: "test@example.com", quickPreview: true, quickMailTrace: trace };
      const view = "a".repeat(27), image = "b".repeat(27);
      let page = pageRow();
      insertQuickInvitation.mockImplementationOnce(async (data) => {
        page = pageRow({ slug: data.slug, company_name: input.companyName, contact_email: input.contactEmail, extra_data: data.extraData });
        registerQuickMailLink.mockResolvedValue({ page, draft: data.extraData.quickDemo, view, image });
        return page;
      });
      prepareQuickEmailImage.mockResolvedValueOnce("pending");
      const first = await (await POST(postRequest(input))).json();
      const click = new URL(first.quickMailUrl);
      expect(first.quickPreviewImagePending).toBe(true);
      expect(first.quickPreviewImageUrl).toBeUndefined();
      expect(click.pathname).toBe(`/q/${view}`);
      expect(click.search).toBe("");
      // D1: new mail links carry no owner fragment; the long fallback keeps it.
      expect(click.hash).toBe("");
      expect(new URL(first.quickPreviewUrl).search).toMatch(/^\?visa=[\w-]{43}$/);
      expect(new URL(first.quickPreviewUrl).hash).toMatch(/^#demo=[\w-]{43}$/);
      expect(registerQuickMailLink).toHaveBeenCalledWith(page.slug, { name: input.companyName, email: input.contactEmail, orgNumber: undefined }, trace);
      expect(recordKostnadsfriMailEventForSubscribedPage).not.toHaveBeenCalled();
      getKostnadsfriPageBySlug.mockResolvedValueOnce(page);
      prepareQuickEmailImage.mockResolvedValueOnce("ready");
      const ready = await (await POST(postRequest(input))).json();
      const picture = new URL(ready.quickPreviewImageUrl);
      expect(ready.quickMailUrl).toBe(first.quickMailUrl);
      expect(ready.quickPreviewImagePending).toBeUndefined();
      expect(picture.pathname).toBe(`/q-image/${image}`);
      expect(picture.search + picture.hash).toBe("");
      expect(prepareQuickEmailImage.mock.calls[1]).toEqual(prepareQuickEmailImage.mock.calls[0]);
      getKostnadsfriPageBySlug.mockResolvedValueOnce(page);
      prepareQuickEmailImage.mockRejectedValueOnce(new Error("storage unavailable"));
      const retry = await (await POST(postRequest(input))).json();
      expect(retry.quickMailUrl).toBe(first.quickMailUrl);
      expect(retry.quickPreviewImageUrl).toBeUndefined();
      expect(retry.quickPreviewImagePending).toBeUndefined();
      expect(retry.page.password).toBeUndefined();
      getKostnadsfriPageBySlug.mockResolvedValueOnce(page);
      expect((await POST(postRequest({ ...input, contactEmail: "other@example.com" }))).status).toBe(409);
      expect(registerQuickMailLink).toHaveBeenCalledTimes(3);
      getKostnadsfriPageBySlug.mockResolvedValueOnce(page);
      registerQuickMailLink.mockResolvedValueOnce(null); // A simultaneous opt-out won the row lock.
      const revoked = await POST(postRequest(input));
      expect(revoked.status).toBe(409);
      expect(await revoked.text()).not.toContain("quickMailUrl");
    } finally { vi.unstubAllEnvs(); }
  });

  it("hands out the image URL without a ready screenshot when the page has an uploaded GIF", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      const input = { companyName: "Kafé Exempel AB", industry: "Restaurang/Café", contactEmail: "test@example.com", quickPreview: true, quickMailTrace: { mailId: "c".repeat(32), variant: "animated" } };
      const image = "c".repeat(27);
      insertQuickInvitation.mockImplementationOnce(async (data) => {
        const page = pageRow({ id: 7, slug: data.slug, company_name: input.companyName, contact_email: input.contactEmail, extra_data: data.extraData });
        registerQuickMailLink.mockResolvedValue({ page, draft: data.extraData.quickDemo, view: "d".repeat(27), image });
        return page;
      });
      prepareQuickEmailImage.mockResolvedValueOnce("pending");
      hasQuickPageGif.mockResolvedValueOnce(true);
      const body = await (await POST(postRequest(input))).json();
      expect(new URL(body.quickPreviewImageUrl).pathname).toBe(`/q-image/${image}`);
      expect(body.quickPreviewImagePending).toBeUndefined();
      expect(hasQuickPageGif).toHaveBeenCalledWith(7);
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([
    { quickPreview: true, quickMailTrace: { mailId: "A".repeat(32), variant: "rent" } },
    { quickPreview: true, quickMailTrace: { mailId: "a".repeat(32), variant: "text" } },
    { quickMailTrace: { mailId: "a".repeat(32), variant: "rent" } },
    { quickPreview: true, quickMailTrace: { mailId: "a".repeat(32), variant: "rent" }, sentAt: "2026-11-30T08:00:00Z" },
  ])("rejects an invalid machine trace independently of the send receipt", async input => {
    expect((await POST(postRequest({ companyName: "Prov AB", ...input }))).status).toBe(400);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
  });

  it("prepares once, restores the signed link after a retry and exposes no key in the register", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "quick-test");
    try {
      const input = { quickPreview: true, companyName: "A&M Café AB", industry: "Restaurang/Café", profile: { businessDescription: "Kafé med kaffe och bakverk." } };
      const saved = (data: { slug: string; extraData: Record<string, unknown> }) => pageRow({
        slug: data.slug, company_name: input.companyName, extra_data: data.extraData,
      });
      insertQuickInvitation.mockImplementationOnce(async data => saved(data));
      const first = await (await POST(postRequest(input))).json();
      expect(first.quickPreviewUrl).toMatch(/\?visa=[\w-]{43}#demo=[\w-]{43}$/);
      const row = saved(insertQuickInvitation.mock.calls[0][0]);
      getKostnadsfriPageBySlug.mockResolvedValueOnce(row);
      const repeat = await (await POST(postRequest(input))).json();
      expect(repeat.quickPreviewUrl).toBe(first.quickPreviewUrl);
      expect(repeat.page.password).toBeUndefined();
      getKostnadsfriPageBySlug.mockResolvedValueOnce(row);
      const legacy = await POST(postRequest({ companyName: input.companyName }));
      expect(legacy.status).toBe(409);
      expect(JSON.stringify(first.page)).not.toContain("quickDemo");
    } finally { vi.unstubAllEnvs(); }
  });

  it("prepares the proposal for an existing invitation row without one instead of answering 409", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      const input = { quickPreview: true, companyName: "A&M Café AB", industry: "Restaurang/Café",
        contactEmail: "hej@example.com", profile: { businessDescription: "Kafé med kaffe och bakverk." } };
      const row = pageRow({ slug: "a-m-cafe-ab", company_name: input.companyName, industry: "Restaurang/Café",
        contact_email: input.contactEmail, extra_data: { profile: { businessDescription: "Kafé med kaffe och bakverk." } } });
      getKostnadsfriPageBySlug.mockResolvedValueOnce(row);
      let prepared: ReturnType<typeof prepareQuickSite> = null;
      ensureQuickDemo.mockImplementationOnce(async (_slug: string, prepare: (page: typeof row) => ReturnType<typeof prepareQuickSite>) => {
        prepared = prepare(row);
        const draft = newQuickDemo(prepared!);
        return { page: { ...row, extra_data: { ...(row.extra_data as unknown as Record<string, unknown>), quickDemo: draft } }, draft };
      });
      const res = await POST(postRequest(input));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ success: true, updated: true, page: { id: row.id, slug: row.slug } });
      expect(body.quickPreviewUrl).toMatch(/\?visa=[\w-]{43}#demo=[\w-]{43}$/);
      expect(body.page.password).toBeUndefined();
      expect(ensureQuickDemo).toHaveBeenCalledWith("a-m-cafe-ab", expect.any(Function));
      expect(prepared).toMatchObject({ companyName: input.companyName, template: "cafe" });
      expect(createKostnadsfriPage).not.toHaveBeenCalled();
      expect(insertQuickInvitation).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it("still answers 409 for a different company at the same slug or when no proposal can be prepared", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      const input = { quickPreview: true, companyName: "A&M Café AB", industry: "Restaurang/Café", contactEmail: "hej@example.com" };
      getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow({ slug: "a-m-cafe-ab", company_name: input.companyName,
        contact_email: "annan@example.com" }));
      expect((await POST(postRequest(input))).status).toBe(409);
      expect(ensureQuickDemo).not.toHaveBeenCalled();
      getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow({ slug: "a-m-cafe-ab", company_name: input.companyName,
        contact_email: input.contactEmail }));
      ensureQuickDemo.mockResolvedValueOnce(null);
      expect((await POST(postRequest(input))).status).toBe(409);
      // The classic call (no quickPreview) never prepares anything.
      getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow({ slug: "a-m-cafe-ab", company_name: input.companyName,
        contact_email: input.contactEmail }));
      expect((await POST(postRequest({ companyName: input.companyName, contactEmail: input.contactEmail }))).status).toBe(409);
      expect(ensureQuickDemo).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it("never stores a proposal that the stored-site reader would reject", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    // Which real input fails the stored-site reader changes with the themes, so
    // the reader is made to reject this ordinary, recognized café proposal.
    quickSiteGuard.reject = true;
    try {
      createKostnadsfriPage.mockImplementationOnce(async (data: { slug: string; extraData?: Record<string, unknown> }) =>
        pageRow({ slug: data.slug, company_name: "Kafé Exempel AB", extra_data: data.extraData ?? null }));
      const res = await POST(postRequest({
        quickPreview: true, companyName: "Kafé Exempel AB", industry: "Restaurang/Café",
        profile: { businessDescription: "Kafé med kaffe och bakverk." }, quickMailTrace: { mailId: "c".repeat(32), variant: "rent" },
      }));
      const body = await res.json();
      expect(res.status).toBe(200);
      // The guard ran on the prepared draft and turned it down.
      expect(quickSiteGuard.calls).toEqual([expect.objectContaining({ companyName: "Kafé Exempel AB" })]);
      // No proposal page and no link: only the ordinary invitation, as for an unrecognized industry.
      expect(insertQuickInvitation).not.toHaveBeenCalled();
      expect(registerQuickMailLink).not.toHaveBeenCalled();
      expect(prepareQuickEmailImage).not.toHaveBeenCalled();
      expect(createKostnadsfriPage.mock.calls[0][0].extraData ?? {}).not.toHaveProperty("quickDemo");
      expect(body.quickPreviewUrl).toBeUndefined();
      expect(body.quickMailUrl).toBeUndefined();
      expect(body.quickPreviewImageUrl).toBeUndefined();
    } finally {
      quickSiteGuard.reject = false;
      quickSiteGuard.calls = [];
      vi.unstubAllEnvs();
      createKostnadsfriPage.mockReset();
      insertQuickInvitation.mockReset();
    }
  });

  // Beslut D7 (2026-12-07): okänd bransch får det neutrala temat; ett lagerbolag
  // har ingen verksamhet att visa och får den vanliga inbjudan utan förslag.
  const kennel = "Bolaget ska bedriva hundpensionat samt därmed förenlig verksamhet.";
  it("gives a shelf company the ordinary invitation without a proposal", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      createKostnadsfriPage.mockImplementationOnce(async (data: { slug: string }) =>
        pageRow({ slug: data.slug, company_name: "Hyllan AB" }));
      const res = await POST(postRequest({
        quickPreview: true, companyName: "Hyllan AB", industry: "Lagerbolag", profile: { businessDescription: "Bolaget ska vara ett lagerbolag." },
      }));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.quickPreviewUrl).toBeUndefined();
      expect(body.page.password).toEqual(expect.any(String));
      expect(insertQuickInvitation).not.toHaveBeenCalled();
      expect(createKostnadsfriPage.mock.calls[0][0].extraData).not.toHaveProperty("quickDemo");
    } finally {
      vi.unstubAllEnvs();
      createKostnadsfriPage.mockReset(); // An unused one-time row must not reach the next test.
    }
  });

  it.each([
    ["a recognized industry", "Hundgården AB", "Djurvård/Veterinär", kennel, "natur"],
    ["a confirmed photo template under Övrigt", "Melvins Barbershop AB", "Övrigt", "Bolaget ska bedriva herrklippning och skäggvård.", "barber"],
    ["Övrigt with the neutral theme", "Hundgården AB", "Övrigt", kennel, "original"],
    ["an unknown label with the neutral theme", "Hundgården AB", "Zzz", kennel, "original"],
    ["no label with the neutral theme", "Hundgården AB", undefined, kennel, "original"],
  ])("prepares a proposal in the mail path for %s", async (_label, companyName, industry, businessDescription, template) => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      insertQuickInvitation.mockImplementationOnce(async (data: { slug: string; extraData: Record<string, unknown> }) =>
        pageRow({ slug: data.slug, company_name: companyName, extra_data: data.extraData }));
      const body = await (await POST(postRequest({
        quickPreview: true, companyName, industry, profile: { businessDescription },
      }))).json();
      expect(body.quickPreviewUrl).toMatch(/\?visa=[\w-]{43}#demo=[\w-]{43}$/);
      expect(insertQuickInvitation.mock.calls[0][0].extraData.quickDemo.site.template).toBe(template);
      expect(createKostnadsfriPage).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it("rejects a missing or wrong api key", async () => {
    for (const key of [null, "fel-nyckel"]) {
      const res = await POST(postRequest({ companyName: "Acme AB" }, key));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ success: false, error: "Unauthorized" });
    }
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
  });

  it("still conflicts with 409 on an existing slug when sentAt is absent", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());

    const res = await POST(postRequest({ companyName: "Acme AB" }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      success: false,
      error: 'A page with slug "acme-ab" already exists',
    });
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
  });

  it("records the send on an existing slug when sentAt is present", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    markKostnadsfriPageSent.mockResolvedValueOnce(
      pageRow({
        industry: "Snickeri/Inredning",
        sent_at: new Date("2026-09-14T08:30:00.000Z"),
        source: "python-utskick",
        contact_email: "hej@acme.se",
      }),
    );

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "Snickeri/Inredning",
        contactEmail: "hej@acme.se",
        sentAt: "2026-09-14T10:30:00+02:00",
        source: "python-utskick",
      }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(markKostnadsfriPageSent).toHaveBeenCalledWith("acme-ab", {
      sentAt: new Date("2026-09-14T08:30:00.000Z"),
      source: "python-utskick",
      industry: "Snickeri/Inredning",
      contactEmail: "hej@acme.se",
    });
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
    expect(body.success).toBe(true);
    expect(body.updated).toBe(true);
    expect(body.page).toMatchObject({
      slug: "acme-ab",
      companyName: "Acme AB",
      contactEmail: "hej@acme.se",
      sentAt: "2026-09-14T08:30:00.000Z",
      source: "python-utskick",
    });
    // A stored custom password cannot be derived from the seed, so none is echoed.
    expect(body.page).not.toHaveProperty("password");
    expect(body.page).not.toHaveProperty("extraData");
  });

  it("registers a send on an existing slug even when the password seed is missing", async () => {
    // Review finding: a pure sent_at update must not depend on the seed.
    // Only the API key authorises the caller; the slug is derived without secrets.
    delete process.env.KOSTNADSFRI_PASSWORD_SEED;
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    markKostnadsfriPageSent.mockResolvedValueOnce(
      pageRow({ sent_at: new Date("2026-09-14T08:30:00.000Z"), source: "python-utskick" }),
    );

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        sentAt: "2026-09-14T08:30:00Z",
        source: "python-utskick",
      }),
    );

    expect(res.status).toBe(200);
    expect(markKostnadsfriPageSent).toHaveBeenCalledWith("acme-ab", {
      sentAt: new Date("2026-09-14T08:30:00.000Z"),
      source: "python-utskick",
      industry: undefined,
      contactEmail: undefined,
    });
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
    expect((await res.json()).updated).toBe(true);
  });

  it("defaults source to `api` when the send is registered without one", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    markKostnadsfriPageSent.mockResolvedValueOnce(
      pageRow({ sent_at: new Date("2026-09-14T08:30:00.000Z"), source: "api" }),
    );

    const res = await POST(postRequest({ companyName: "Acme AB", sentAt: "2026-09-14T08:30:00Z" }));

    expect(res.status).toBe(200);
    expect(markKostnadsfriPageSent).toHaveBeenCalledWith(
      "acme-ab",
      expect.objectContaining({ source: "api" }),
    );
  });

  it("creates a new slug with sent_at and source set", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPage.mockImplementationOnce(async (data: Record<string, unknown>) =>
      pageRow({
        slug: data.slug,
        company_name: data.companyName,
        industry: data.industry,
        sent_at: data.sentAt,
        source: data.source,
      }),
    );

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "IT – AI/Data",
        sentAt: "2026-09-14T08:30:00.000Z",
        source: "python-utskick",
      }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(createKostnadsfriPage).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "acme-ab",
        industry: "IT – AI/Data",
        sentAt: new Date("2026-09-14T08:30:00.000Z"),
        source: "python-utskick",
      }),
    );
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect(body.updated).toBe(false);
    expect(body.page.sentAt).toBe("2026-09-14T08:30:00.000Z");
    expect(body.page.source).toBe("python-utskick");
    // The create path still hands back the credentials for the mail.
    expect(typeof body.page.password).toBe("string");
    expect(body.page.url.endsWith("/kostnadsfri/acme-ab")).toBe(true);
  });

  it("creates without send metadata when sentAt is absent", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPage.mockResolvedValueOnce(pageRow());

    const res = await POST(postRequest({ companyName: "Acme AB" }));

    expect(res.status).toBe(200);
    expect(createKostnadsfriPage).toHaveBeenCalledWith(
      expect.objectContaining({ sentAt: undefined, source: undefined }),
    );
  });

  it("records a follow-up as a separate idempotent event without overwriting the first send", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(
      pageRow({
        sent_at: new Date("2026-10-01T08:00:00.000Z"),
        source: "render-mail-flow:text",
      }),
    );
    recordKostnadsfriMailEventForSubscribedPage.mockResolvedValueOnce({
      status: "duplicate",
      event: { message_id: "a".repeat(32) },
      page: pageRow({
        sent_at: new Date("2026-10-01T08:00:00.000Z"),
        source: "render-mail-flow:text",
      }),
    });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "IT – Webb/Utveckling",
        contactEmail: "hej@acme.se",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:animated",
        mailEvent: {
          messageId: "a".repeat(32),
          flowId: "flow_1",
          step: "follow",
          variant: "animated",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          scheduledAt: "2026-10-03T08:25:00.000Z",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
        },
      }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(recordKostnadsfriMailEventForSubscribedPage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "a".repeat(32),
        step: "follow",
        variant: "animated",
      }),
      // A follow-up never touches the cohort but still carries contact data.
      {
        firstSend: undefined,
        metadata: { industry: "IT – Webb/Utveckling", contactEmail: "hej@acme.se" },
      },
    );
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect(body.mailEvent).toEqual({ messageId: "a".repeat(32), status: "duplicate" });
    expect(body.page).toMatchObject({
      sentAt: "2026-10-01T08:00:00.000Z",
      source: "render-mail-flow:text",
    });
  });

  it("returns the existing 409 contract when the locked company row disappeared", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    recordKostnadsfriMailEventForSubscribedPage.mockResolvedValueOnce({ status: "missing-page" });
    const res = await POST(postRequest({
      companyName: "Acme AB",
      mailEvent: {
        messageId: "a".repeat(32),
        flowId: "flow_1",
        step: "follow",
        variant: "text",
        sender: "hej@sajtmaskin.se",
        recipient: "hej@acme.se",
        scheduledAt: "2026-10-03T08:25:00.000Z",
        outcome: "scheduled",
      },
    }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ success: false, error: 'A page with slug "acme-ab" no longer exists' });
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
    expect(createKostnadsfriPageWithMailEvent).not.toHaveBeenCalled();
  });

  it("rejects a follow-up after the company has unsubscribed", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(
      pageRow({
        sent_at: new Date("2026-10-01T08:00:00.000Z"),
        source: "render-mail-flow:text",
        extra_data: { unsubscribedAt: "2026-10-02T09:00:00.000Z" },
      }),
    );

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        contactEmail: "hej@acme.se",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:animated",
        mailEvent: {
          messageId: "f".repeat(32),
          flowId: "flow_1",
          step: "follow",
          variant: "animated",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
        },
      }),
    );

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/unsubscribed/i);
    expect(recordKostnadsfriMailEventForSubscribedPage).not.toHaveBeenCalled();
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
  });

  it("rejects a first mail after the company has unsubscribed", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(
      pageRow({ extra_data: { unsubscribedAt: "2026-10-02T09:00:00.000Z" } }),
    );

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        contactEmail: "hej@acme.se",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:text",
        mailEvent: {
          messageId: "c".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
        },
      }),
    );

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/unsubscribed/i);
    expect(recordKostnadsfriMailEventForSubscribedPage).not.toHaveBeenCalled();
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
  });

  describe("suppression list per mail address", () => {
    const suppression = { email: "hej@acme.se", suppressedAt: "2026-10-02T09:00:00.000Z", source: "one-click" };
    const mailEvent = {
      messageId: "c".repeat(32),
      flowId: "flow_1",
      step: "first",
      variant: "text",
      sender: "hej@sajtmaskin.se",
      recipient: "hej@acme.se",
      smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
      outcome: "accepted",
    };
    const send = {
      contactEmail: "hej@acme.se",
      sentAt: "2026-10-03T08:30:00.000Z",
      source: "render-mail-flow:text",
      mailEvent,
    };

    it("takes no mail receipt for a suppressed address under another company's slug", async () => {
      // The company row itself has never unsubscribed; only the address is on the list.
      getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow({ slug: "nytt-bolag-ab", company_name: "Nytt Bolag AB" }));
      getKostnadsfriSuppression.mockResolvedValueOnce(suppression);

      const res = await POST(postRequest({ companyName: "Nytt Bolag AB", ...send }));

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        success: false,
        error: "The address unsubscribed before this mail",
        code: "address_suppressed",
      });
      expect(getKostnadsfriSuppression).toHaveBeenCalledWith("hej@acme.se");
      expect(recordKostnadsfriMailEventForSubscribedPage).not.toHaveBeenCalled();
      expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    });

    it("creates no company row and no receipt for a suppressed address without a page", async () => {
      getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
      getKostnadsfriSuppression.mockResolvedValueOnce(suppression);

      const res = await POST(postRequest({ companyName: "Helt Nytt AB", ...send }));

      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("address_suppressed");
      expect(createKostnadsfriPageWithMailEvent).not.toHaveBeenCalled();
      expect(createKostnadsfriPage).not.toHaveBeenCalled();
    });

    it("prepares no mail link for a suppressed address under a new slug", async () => {
      vi.stubEnv("QUICK_KOSTNADSFRI", "1");
      try {
        getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
        getKostnadsfriSuppression.mockResolvedValueOnce(suppression);

        const res = await POST(postRequest({
          companyName: "Helt Nytt AB",
          industry: "Restaurang/Café",
          contactEmail: "Hej@Acme.se",
          quickPreview: true,
          quickMailTrace: { mailId: "b".repeat(32), variant: "rent" },
        }));

        expect(res.status).toBe(409);
        expect((await res.json()).code).toBe("address_suppressed");
        expect(getKostnadsfriSuppression).toHaveBeenCalledWith("Hej@Acme.se");
        expect(insertQuickInvitation).not.toHaveBeenCalled();
        expect(registerQuickMailLink).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("checks the stored contact address when the preparation names none", async () => {
      vi.stubEnv("QUICK_KOSTNADSFRI", "1");
      try {
        getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow({ contact_email: "hej@acme.se" }));
        getKostnadsfriSuppression.mockResolvedValueOnce(suppression);

        const res = await POST(postRequest({ companyName: "Acme AB", quickPreview: true }));

        expect(res.status).toBe(409);
        expect(getKostnadsfriSuppression).toHaveBeenCalledWith("hej@acme.se");
        expect(ensureQuickDemo).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("stops nothing when the list cannot be read, and logs only the error type", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const row = pageRow({ contact_email: "hej@acme.se" });
      getKostnadsfriPageBySlug.mockResolvedValueOnce(row);
      getKostnadsfriSuppression.mockRejectedValueOnce(new Error("relation missing for hej@acme.se"));
      recordKostnadsfriMailEventForSubscribedPage.mockResolvedValueOnce({
        status: "created",
        event: { message_id: mailEvent.messageId },
        page: row,
      });

      const res = await POST(postRequest({ companyName: "Acme AB", ...send }));

      expect(res.status).toBe(200);
      expect(recordKostnadsfriMailEventForSubscribedPage).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0]?.[0])).not.toContain("hej@acme.se");
      logged.mockRestore();
    });

    it("does not read the list for a plain create or a legacy sentAt upsert", async () => {
      getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
      markKostnadsfriPageSent.mockResolvedValueOnce(pageRow({ sent_at: new Date("2026-10-03T08:30:00.000Z") }));

      const res = await POST(postRequest({
        companyName: "Acme AB",
        contactEmail: "hej@acme.se",
        sentAt: "2026-10-03T08:30:00.000Z",
      }));

      expect(res.status).toBe(200);
      expect(getKostnadsfriSuppression).not.toHaveBeenCalled();
    });
  });

  it("creates page and mail event together and returns 409 without a page on messageId conflict", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPageWithMailEvent.mockResolvedValueOnce({ status: "conflict" });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "IT – AI/Data",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:text",
        mailEvent: {
          messageId: "d".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
        },
      }),
    );

    expect(res.status).toBe(409);
    expect(createKostnadsfriPageWithMailEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "acme-ab",
        industry: "IT – AI/Data",
        source: "render-mail-flow:text",
      }),
      expect.objectContaining({ messageId: "d".repeat(32), step: "first" }),
    );
    // The non-transactional create is never used when a mailEvent is present.
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
    expect(recordKostnadsfriMailEventForSubscribedPage).not.toHaveBeenCalled();
  });

  it("returns the created page and receipt from the transactional create", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPageWithMailEvent.mockResolvedValueOnce({
      status: "created",
      page: pageRow({ id: 7, sent_at: new Date("2026-10-03T08:30:00.000Z") }),
      event: { message_id: "9".repeat(32) },
    });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "IT – AI/Data",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:text",
        mailEvent: {
          messageId: "9".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
          campaign: "Direktlänken",
        },
      }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.mailEvent).toEqual({ messageId: "9".repeat(32), status: "created" });
    expect(body.page).toMatchObject({ id: 7, slug: "acme-ab", sentAt: "2026-10-03T08:30:00.000Z" });
    // Trattloggen (2026-12-08): the label and the optional campaign go with the mail for the breakdown.
    expect(createKostnadsfriPageWithMailEvent.mock.lastCall?.[1]).toMatchObject({
      industry: "IT – AI/Data",
      campaign: "Direktlänken",
    });
  });

  // Granskningsfynd på #2021: en avsändare utan kampanjetikett skickar `null`
  // eller tom sträng; mejlet ska registreras ändå, utan etikett.
  it.each([
    ["null", null],
    ["en tom sträng", ""],
    ["bara blanksteg", "   "],
  ])("registrerar mejlet utan kampanjetikett när campaign är %s", async (_label, campaign) => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPageWithMailEvent.mockResolvedValueOnce({
      status: "created",
      page: pageRow({ id: 7, sent_at: new Date("2026-10-03T08:30:00.000Z") }),
      event: { message_id: "6".repeat(32) },
    });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:text",
        mailEvent: {
          messageId: "6".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
          campaign,
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(createKostnadsfriPageWithMailEvent.mock.lastCall?.[1]).toMatchObject({ campaign: null });
  });

  it("avvisar en kampanjetikett över 80 tecken", async () => {
    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:text",
        mailEvent: {
          messageId: "6".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
          campaign: "x".repeat(81),
        },
      }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Validation failed");
    expect(createKostnadsfriPageWithMailEvent).not.toHaveBeenCalled();
  });

  it("keeps the first recorded sentAt/source when a later step=first arrives", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(
      pageRow({ sent_at: new Date("2026-10-01T08:00:00.000Z"), source: "render-mail-flow:text" }),
    );
    recordKostnadsfriMailEventForSubscribedPage.mockResolvedValueOnce({
      status: "created",
      event: { message_id: "8".repeat(32) },
      page: pageRow({ sent_at: new Date("2026-10-01T08:00:00.000Z"), source: "render-mail-flow:text" }),
    });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:animated",
        mailEvent: {
          messageId: "8".repeat(32),
          flowId: "flow_2",
          step: "first",
          variant: "animated",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect((await res.json()).page).toMatchObject({
      sentAt: "2026-10-01T08:00:00.000Z",
      source: "render-mail-flow:text",
    });
  });

  it("fills the first-send fields inside the locked registration, never via a separate update", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    recordKostnadsfriMailEventForSubscribedPage.mockResolvedValueOnce({
      status: "created",
      event: { message_id: "7".repeat(32) },
      page: pageRow({ sent_at: new Date("2026-10-03T08:30:00.000Z"), source: "render-mail-flow:text" }),
    });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "IT – AI/Data",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:text",
        mailEvent: {
          messageId: "7".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(recordKostnadsfriMailEventForSubscribedPage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "7".repeat(32), pageId: 1 }),
      {
        firstSend: expect.objectContaining({
          sentAt: new Date("2026-10-03T08:30:00.000Z"),
          source: "render-mail-flow:text",
        }),
        metadata: { industry: "IT – AI/Data", contactEmail: undefined },
      },
    );
    // The unconditional, unlocked compatibility update is never used here.
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect((await res.json()).page).toMatchObject({ sentAt: "2026-10-03T08:30:00.000Z" });
  });

  it("rejects message-id reuse with different facts", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    recordKostnadsfriMailEventForSubscribedPage.mockResolvedValueOnce({
      status: "conflict",
      event: { message_id: "b".repeat(32) },
    });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "Snickeri/Inredning",
        sentAt: "2026-10-03T08:30:00.000Z",
        source: "render-mail-flow:text",
        mailEvent: {
          messageId: "b".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          smtpAcceptedAt: "2026-10-03T08:30:00.000Z",
          outcome: "accepted",
        },
      }),
    );

    expect(res.status).toBe(409);
    expect(recordKostnadsfriMailEventForSubscribedPage).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        metadata: expect.objectContaining({ industry: "Snickeri/Inredning" }),
      }),
    );
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
  });

  it("records preparation without claiming SMTP acceptance in the company register", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    recordKostnadsfriMailEventForSubscribedPage.mockResolvedValueOnce({
      status: "created",
      event: { message_id: "e".repeat(32) },
      page: pageRow(),
    });

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        industry: "Snickeri/Inredning",
        mailEvent: {
          messageId: "e".repeat(32),
          flowId: "flow_1",
          step: "first",
          variant: "text",
          sender: "hej@sajtmaskin.se",
          recipient: "hej@acme.se",
          scheduledAt: "2026-10-03T08:25:00.000Z",
          outcome: "scheduled",
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(recordKostnadsfriMailEventForSubscribedPage).toHaveBeenCalledWith(
      expect.objectContaining({
        smtpAcceptedAt: null,
        source: "render-mail-flow:text",
        outcome: "scheduled",
      }),
      { firstSend: undefined },
    );
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect((await res.json()).page).toMatchObject({ sentAt: null, source: null });
  });

  it("rejects a sentAt without timezone", async () => {
    const res = await POST(postRequest({ companyName: "Acme AB", sentAt: "2026-09-14 10:30:00" }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Validation failed");
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
  });

  it("rejects an oversized password before database work", async () => {
    const res = await POST(
      postRequest({ companyName: "Acme AB", password: "x".repeat(257) }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Validation failed");
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
  });

  it.each([
    { companyName: "x".repeat(201) },
    { companyName: "Acme AB", industry: "x".repeat(201) },
    { companyName: "Acme AB", website: `https://example.com/${"x".repeat(2_100)}` },
    { companyName: "Acme AB", contactName: "x".repeat(201) },
    { companyName: "Acme AB", expiresInDays: 3_651 },
    { companyName: "Acme AB", expiresInDays: 1.5 },
  ])("rejects oversized or unsafe campaign fields before database work", async (body) => {
    const res = await POST(postRequest(body));

    expect(res.status).toBe(400);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
  });

  it("rejects an oversized profile payload without echoing it", async () => {
    const sentinel = `private-${"x".repeat(100_001)}`;
    const res = await POST(
      postRequest({ companyName: "Acme AB", profile: { businessDescription: sentinel } }),
    );
    const raw = await res.text();

    expect(res.status).toBe(400);
    expect(raw).not.toContain(sentinel);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
  });
});

// Ägarbeslut 2026-09-15: utskicksverktyget får pusha in en allowlistad
// bolagsprofil, och personnummer är hårdspärrade. Fältlista och motiv i
// `src/lib/kostnadsfri/company-profile.ts`.
describe("POST /api/kostnadsfri — bolagsprofil", () => {
  const profile = {
    orgNumber: "5595995639",
    registeredOffice: "Stockholm",
    city: "Kista",
    postalCode: "164 40",
    streetAddress: "c/o Klippoteket Zax 2000 AB, Kistagången",
    businessDescription: "Bolaget skall bedriva frisörverksamhet samt därmed förenlig verksamhet.",
    registeredAt: "2026-07-10",
  };

  it("lagrar den normaliserade profilen på extra_data vid create", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPage.mockResolvedValueOnce(pageRow());

    const res = await POST(postRequest({ companyName: "Acme AB", profile }));

    expect(res.status).toBe(200);
    expect(createKostnadsfriPage).toHaveBeenCalledWith(
      expect.objectContaining({
        extraData: { profile: { ...profile, orgNumber: "559599-5639" } },
      }),
    );
  });

  it("behåller openclaw-konfigurationen bredvid profilen", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPage.mockResolvedValueOnce(pageRow());

    await POST(
      postRequest({
        companyName: "Acme AB",
        openclaw: { roleLabel: "Alina" },
        profile: { city: "Kista" },
      }),
    );

    expect(createKostnadsfriPage).toHaveBeenCalledWith(
      expect.objectContaining({
        extraData: { openclaw: { roleLabel: "Alina" }, profile: { city: "Kista" } },
      }),
    );
  });

  it("patchar profilen på upsert-vägen när utskicket registreras", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    markKostnadsfriPageSent.mockResolvedValueOnce(
      pageRow({ sent_at: new Date("2026-09-14T08:30:00.000Z"), source: "python-utskick" }),
    );

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        sentAt: "2026-09-14T08:30:00Z",
        source: "python-utskick",
        profile: { city: "Kista" },
      }),
    );

    expect(res.status).toBe(200);
    expect(markKostnadsfriPageSent).toHaveBeenCalledWith(
      "acme-ab",
      expect.objectContaining({ extraDataPatch: { profile: { city: "Kista" } } }),
    );
  });

  it("avvisar personnummerformade värden med fältnamn men aldrig värdet", async () => {
    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        profile: { city: "Kista", contactPersonalId: "19748885-2517" },
      }),
    );
    const raw = await res.text();
    const body = JSON.parse(raw) as { fields?: string[] };

    expect(res.status).toBe(400);
    expect(body.fields).toEqual(["profile"]);
    expect(raw).not.toContain("19748885-2517");
    expect(raw).not.toContain("contactPersonalId");
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
  });

  it("ekar inte en avsändarstyrd personnummer-nyckel i create-svaret eller loggen", async () => {
    const sentinel = "19811228-9874";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        profile: { [sentinel]: sentinel },
      }),
    );
    const raw = await res.text();
    const body = JSON.parse(raw) as { fields?: string[] };

    expect(res.status).toBe(400);
    expect(body.fields).toEqual(["profile"]);
    expect(raw).not.toContain(sentinel);
    expect(consoleError.mock.calls.flat().map(String).join(" ")).not.toContain(sentinel);
    expect(createKostnadsfriPage).not.toHaveBeenCalled();

    consoleError.mockRestore();
  });

  it("avvisar PII på sentAt-upsert-vägen utan att patcha extra_data", async () => {
    const sentinel = "Ledamot850101-1234";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        sentAt: "2026-09-14T08:30:00Z",
        source: "python-utskick",
        profile: { businessDescription: sentinel },
      }),
    );
    const raw = await res.text();
    const body = JSON.parse(raw) as { fields?: string[] };

    expect(res.status).toBe(400);
    expect(body.fields).toEqual(["businessDescription"]);
    expect(raw).not.toContain(sentinel);
    expect(raw).not.toContain("850101-1234");
    expect(consoleError.mock.calls.flat().map(String).join(" ")).not.toContain(sentinel);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
    expect(markKostnadsfriPageSent).not.toHaveBeenCalled();
    expect(createKostnadsfriPage).not.toHaveBeenCalled();

    consoleError.mockRestore();
  });

  it("avvisar prefix, suffix och typografisk separator i hela HTTP-svaret", async () => {
    for (const value of ["Ledamot850101-1234", "850101-1234x", "850101\u20131234", "1981 12 28-9874"]) {
      const res = await POST(postRequest({ companyName: "Acme AB", profile: { city: value } }));
      const raw = await res.text();
      const body = JSON.parse(raw) as { fields?: string[] };

      expect(res.status).toBe(400);
      expect(body.fields).toEqual(["city"]);
      expect(raw).not.toContain(value);
      expect(raw).not.toContain("850101");
      expect(raw).not.toContain("1981 12 28");
      expect(createKostnadsfriPage).not.toHaveBeenCalled();
    }
  });

  it("avvisar mellanslag runt separatorn och osynliga tecken i hela HTTP-svaret", async () => {
    for (const value of [
      "850101 - 1234",
      "850101- 1234",
      "850101 -1234",
      "850101\u200B-\u200B1234",
      "850101\u00AD-1234",
      "850101\u20151234",
    ]) {
      const res = await POST(postRequest({ companyName: "Acme AB", profile: { city: value } }));
      const raw = await res.text();
      const body = JSON.parse(raw) as { fields?: string[] };

      expect(res.status).toBe(400);
      expect(body.fields).toEqual(["city"]);
      expect(raw).not.toContain(value);
      expect(raw).not.toContain("850101");
      expect(createKostnadsfriPage).not.toHaveBeenCalled();
    }
  });

  it("lagrar legitim bolagsdata med telefon, postnummer, belopp och ISO-datum", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPage.mockResolvedValueOnce(pageRow());

    const businessDescription =
      "omsättning 100000 - 200000 kr, 100 000-200 000, lägst 100000 och högst 500000. Ring 070-123 45 67, 0701234567, +46 70 123 45 67 eller 08-123 45 67. Post 164 40. Pris 25.000 SEK.";
    const res = await POST(
      postRequest({
        companyName: "Acme AB",
        profile: {
          orgNumber: "559599-5639",
          postalCode: "164 40",
          registeredAt: "2026-07-10T14:30:00+02:00",
          businessDescription,
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(createKostnadsfriPage).toHaveBeenCalledWith(
      expect.objectContaining({
        extraData: {
          profile: {
            orgNumber: "559599-5639",
            postalCode: "164 40",
            registeredAt: "2026-07-10",
            businessDescription,
          },
        },
      }),
    );
  });

  it("avvisar ett orgNumber som inte är ett organisationsnummer", async () => {
    const res = await POST(
      postRequest({ companyName: "Acme AB", profile: { orgNumber: "5595-99" } }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/organisationsnummer/);
    expect(createKostnadsfriPage).not.toHaveBeenCalled();
  });

  it("tappar fält utanför allowlisten i stället för att lagra dem", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPage.mockResolvedValueOnce(pageRow());

    await POST(
      postRequest({
        companyName: "Acme AB",
        profile: {
          city: "Kista",
          shareCapital: "25.000 SEK",
          homeAddress: "HÖGNÄSVÄGEN 4, 196 34 KUNGSÄNGEN",
        },
      }),
    );

    expect(createKostnadsfriPage).toHaveBeenCalledWith(
      expect.objectContaining({ extraData: { profile: { city: "Kista" } } }),
    );
  });

  // Parameteriserad SQL skyddar frågan, inte felutdatan: ett Drizzle-fel bär
  // querytexten och dess parametrar, och de innehåller här profil, kontakt-
  // e-post och lösenordshash.
  it("läcker inte databasfelets text i svaret eller loggen", async () => {
    const sentinel = "SENTINEL-19748885-2517-hash:hemligt";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    getKostnadsfriPageBySlug.mockRejectedValueOnce(
      new Error(`insert into "kostnadsfri_pages" … params: ${sentinel}`),
    );

    const res = await POST(postRequest({ companyName: "Acme AB" }));
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body).toEqual({ success: false, error: "Internt fel. Försök igen senare." });
    expect(JSON.stringify(body)).not.toContain(sentinel);

    const logged = consoleError.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain(sentinel);
    expect(logged).toContain("Failed to create page");

    consoleError.mockRestore();
  });
});

describe("GET /api/kostnadsfri", () => {
  it("rejects a missing or wrong api key", async () => {
    for (const key of [null, "fel-nyckel"]) {
      const res = await GET(getRequest(key));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ success: false, error: "Unauthorized" });
    }
    expect(listKostnadsfriPages).not.toHaveBeenCalled();
  });

  it("rejects when the api key is not configured at all", async () => {
    delete process.env.KOSTNADSFRI_API_KEY;

    const res = await GET(getRequest(""));

    expect(res.status).toBe(401);
    expect(listKostnadsfriPages).not.toHaveBeenCalled();
  });

  it("lists the register without credentials or extra_data", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([
      pageRow({
        sent_at: new Date("2026-09-14T08:30:00.000Z"),
        source: "python-utskick",
        contact_email: "hej@acme.se",
        contact_name: "Ada",
        extra_data: { openclaw: { roleLabel: "hemligt" } },
      }),
      pageRow({ id: 2, slug: "beta-ab", company_name: "Beta AB" }),
    ]);

    const res = await GET(getRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(listKostnadsfriPages).toHaveBeenCalledWith(2001);
    expect(body.success).toBe(true);
    expect(body.pages).toEqual([
      {
        slug: "acme-ab",
        companyName: "Acme AB",
        contactEmail: "hej@acme.se",
        contactName: "Ada",
        status: "active",
        sentAt: "2026-09-14T08:30:00.000Z",
        source: "python-utskick",
        createdAt: "2026-09-01T10:00:00.000Z",
        expiresAt: null,
        unsubscribedAt: null,
        visits: 0,
        verified: 0,
        started: 0,
        quick: { views: 0, accounts: 0, downloads: 0, requests: 0, edits: 0, errors: 0 },
        quickBuilder: { activated: false, completedEdits: 0, mailMessageId: null },
        generation: { state: "not-started", completedAt: null, siteId: null },
        steps: { byMail: [], unlinked: {} },
        accountSaved: false,
      },
      {
        slug: "beta-ab",
        companyName: "Beta AB",
        contactEmail: null,
        contactName: null,
        status: "active",
        sentAt: null,
        source: null,
        createdAt: "2026-09-01T10:00:00.000Z",
        expiresAt: null,
        unsubscribedAt: null,
        visits: 0,
        verified: 0,
        started: 0,
        quick: { views: 0, accounts: 0, downloads: 0, requests: 0, edits: 0, errors: 0 },
        quickBuilder: { activated: false, completedEdits: 0, mailMessageId: null },
        generation: { state: "not-started", completedAt: null, siteId: null },
        steps: { byMail: [], unlinked: {} },
        accountSaved: false,
      },
    ]);
    expect(body.steps).toEqual({ available: true, windowDays: 90, checkedAt: body.registry.checkedAt, complete: true });
    expect(getKostnadsfriRegisterSteps).toHaveBeenCalledWith({ days: 90, slugs: ["acme-ab", "beta-ab"] });
    expect(getKostnadsfriAccountSavedBySlug).toHaveBeenCalledWith(["acme-ab", "beta-ab"]);
    expect(JSON.stringify(body)).not.toContain("password_hash");
    expect(JSON.stringify(body)).not.toContain("hemligt");
  });

  it("attaches visit counts and unsubscribedAt without leaking extra_data", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([
      pageRow({
        extra_data: { unsubscribedAt: "2026-09-16T12:00:00.000Z", openclaw: { roleLabel: "hemligt" } },
      }),
    ]);
    const quick = { views: 3, accounts: 1, downloads: 2, requests: 2, edits: 1, errors: 1 };
    getKostnadsfriVisitStats.mockResolvedValueOnce({
      perSlug: [{ slug: "acme-ab", visits: 3, uniqueVisitors: 2, verified: 1, started: 0, quick }],
      recent: [],
      truncated: false,
    });

    const res = await GET(getRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.pages[0]).toMatchObject({
      slug: "acme-ab",
      unsubscribedAt: "2026-09-16T12:00:00.000Z",
      visits: 3,
      verified: 1,
      started: 0,
      quick,
    });
    expect(JSON.stringify(body)).not.toContain("hemligt");
  });

  it("shows the suppression list per address and blocks every row with a suppressed contact address", async () => {
    const addresses = [
      { email: "hej@acme.se", suppressedAt: "2026-09-10T07:00:00.000Z", source: "reply" },
      { email: "ingen-sida@exempel.se", suppressedAt: "2026-09-01T07:00:00.000Z", source: "one-click" },
    ];
    listKostnadsfriPages.mockResolvedValueOnce([
      // Same address under two slugs; neither company row has unsubscribed on its own.
      pageRow({ contact_email: " Hej@Acme.se " }),
      pageRow({ id: 2, slug: "acme-nya-ab", company_name: "Acme Nya AB", contact_email: "hej@acme.se" }),
      // The company's own, earlier opt-out stays the row's time.
      pageRow({
        id: 3,
        slug: "acme-gamla-ab",
        contact_email: "hej@acme.se",
        extra_data: { unsubscribedAt: "2026-08-01T07:00:00.000Z" },
      }),
      pageRow({ id: 4, slug: "beta-ab", contact_email: "hej@beta.se" }),
    ]);
    findKostnadsfriSuppressions.mockResolvedValueOnce(new Map([["hej@acme.se", addresses[0]]]));
    listKostnadsfriSuppressions.mockResolvedValueOnce({ addresses, complete: true });

    const body = await (await GET(getRequest())).json();

    expect(findKostnadsfriSuppressions).toHaveBeenCalledWith([" Hej@Acme.se ", "hej@acme.se", "hej@acme.se", "hej@beta.se"]);
    expect(body.pages.map((p: { slug: string; unsubscribedAt: string | null }) => [p.slug, p.unsubscribedAt])).toEqual([
      ["acme-ab", "2026-09-10T07:00:00.000Z"],
      ["acme-nya-ab", "2026-09-10T07:00:00.000Z"],
      ["acme-gamla-ab", "2026-08-01T07:00:00.000Z"],
      ["beta-ab", null],
    ]);
    // The address without any company row is still in the response.
    expect(body.suppressions).toEqual({
      available: true,
      checkedAt: body.registry.checkedAt,
      complete: true,
      addresses,
    });
    expect(parseKostnadsfriRegisterEnvelopes(body).suppressions).toEqual(body.suppressions);
  });

  it("marks a capped suppression list as incomplete", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([pageRow()]);
    listKostnadsfriSuppressions.mockResolvedValueOnce({
      addresses: [{ email: "hej@acme.se", suppressedAt: "2026-09-10T07:00:00.000Z", source: "manual" }],
      complete: false,
    });

    const body = await (await GET(getRequest())).json();

    expect(listKostnadsfriSuppressions).toHaveBeenCalledWith(10_000);
    expect(parseKostnadsfriRegisterEnvelopes(body).suppressions).toMatchObject({ available: true, complete: false });
  });

  it("says when the suppression list could not be read instead of showing an empty list", async () => {
    for (const fail of [findKostnadsfriSuppressions, listKostnadsfriSuppressions]) {
      listKostnadsfriPages.mockResolvedValueOnce([
        pageRow({ contact_email: "hej@acme.se", extra_data: { unsubscribedAt: "2026-08-01T07:00:00.000Z" } }),
      ]);
      fail.mockRejectedValueOnce(new Error("relation does not exist"));

      const res = await GET(getRequest());
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.suppressions).toEqual({
        available: false,
        checkedAt: body.registry.checkedAt,
        complete: false,
        addresses: [],
      });
      // The company row's own opt-out is still shown.
      expect(body.pages[0].unsubscribedAt).toBe("2026-08-01T07:00:00.000Z");
      expect(parseKostnadsfriRegisterEnvelopes(body).suppressions?.available).toBe(false);
    }
  });

  it("keeps the register valid when analytics is unavailable instead of returning false zeroes", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([pageRow()]);
    getKostnadsfriVisitStats.mockRejectedValueOnce(new Error("analytics unavailable"));

    const res = await GET(getRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.analytics).toMatchObject({ available: false, complete: false, windowDays: 90 });
    expect(body.pages[0]).toMatchObject({ visits: null, verified: null, started: null, quick: null });
  });

  it("exposes truncation and a stable id cursor instead of treating a capped register as complete", async () => {
    listKostnadsfriPagesAfterId.mockResolvedValueOnce([
      pageRow({ id: 11 }),
      pageRow({ id: 12, slug: "beta-ab" }),
    ]);

    const res = await GET(getRequest(API_KEY, "?cursor=10&limit=1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(listKostnadsfriPagesAfterId).toHaveBeenCalledWith(10, 2);
    expect(body.pages).toHaveLength(1);
    expect(body.registry).toMatchObject({ complete: false, nextCursor: "11", returned: 1 });
  });

  it("points a capped legacy read at the complete id-ordered walk", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([
      pageRow({ id: 5 }),
      pageRow({ id: 3, slug: "beta-ab" }),
    ]);

    const res = await GET(getRequest(API_KEY, "?limit=1"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.registry).toMatchObject({
      complete: false,
      nextCursor: "0",
      paginationMode: "legacy-send-order",
    });
  });

  it("keeps nextCursor null when the legacy read is complete", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([pageRow()]);

    const body = await (await GET(getRequest())).json();

    expect(body.registry).toMatchObject({ complete: true, nextCursor: null });
  });

  it("reads generation state only for the slugs on the returned page", async () => {
    listKostnadsfriPagesAfterId.mockResolvedValueOnce([
      pageRow({ id: 11 }),
      pageRow({ id: 12, slug: "beta-ab" }),
    ]);

    const builder = { activated: true, completedEdits: 3, mailMessageId: "a".repeat(32) };
    getKostnadsfriQuickBuilderBySlug.mockResolvedValueOnce(new Map([["acme-ab", builder]]));
    const body = await (await GET(getRequest(API_KEY, "?cursor=10&limit=1"))).json();

    expect(getKostnadsfriGenerationBySlug).toHaveBeenCalledWith(["acme-ab"]);
    expect(getKostnadsfriQuickBuilderBySlug).toHaveBeenCalledWith([expect.objectContaining({ id: 11 })]);
    expect(parseKostnadsfriRegisterResponse(body)[0]).toMatchObject({ quickBuilder: builder, quick: { edits: 0 } });
  });

  it("rejects a non-canonical numeric registry cursor instead of truncating it", async () => {
    for (const cursor of ["100garbage", "100.9", "-1", "1e3", " 5"]) {
      const res = await GET(getRequest(API_KEY, `?cursor=${encodeURIComponent(cursor)}`));
      expect(res.status).toBe(400);
    }
    expect(listKostnadsfriPagesAfterId).not.toHaveBeenCalled();
  });

  it.each(["0", "-1", "1.5", "1e2", "10rows", "999999999999999999999"])(
    "rejects a non-canonical registry limit: %s",
    async (limit) => {
      const res = await GET(getRequest(API_KEY, `?limit=${encodeURIComponent(limit)}`));
      expect(res.status).toBe(400);
      expect(listKostnadsfriPages).not.toHaveBeenCalled();
      expect(listKostnadsfriPagesAfterId).not.toHaveBeenCalled();
    },
  );

  it("emits a response that satisfies the published contract, also when partially unavailable", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([pageRow({ id: 5 }), pageRow({ id: 3, slug: "beta-ab" })]);
    getKostnadsfriVisitStats.mockRejectedValueOnce(new Error("analytics down"));
    getKostnadsfriGenerationBySlug.mockRejectedValueOnce(new Error("generation down"));
    getKostnadsfriQuickBuilderBySlug.mockResolvedValueOnce(new Map([["acme-ab", null]]));

    const body = await (await GET(getRequest(API_KEY, "?limit=1"))).json();

    expect(parseKostnadsfriRegisterEnvelopes(body)).toMatchObject({
      registry: { complete: false, nextCursor: "0", paginationMode: "legacy-send-order" },
      analytics: { available: false, complete: false },
      generation: { available: false },
    });
    expect(parseKostnadsfriRegisterResponse(body)[0].generation.state).toBe("unknown");
    expect(parseKostnadsfriRegisterResponse(body)[0].quickBuilder).toBeNull();

    listKostnadsfriPages.mockResolvedValueOnce([pageRow()]);
    const complete = await (await GET(getRequest())).json();
    expect(parseKostnadsfriRegisterEnvelopes(complete).registry).toMatchObject({
      complete: true,
      nextCursor: null,
    });
  });

  it("adds the direct-link steps and the saved account per page, and the parser keeps them", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([pageRow(), pageRow({ id: 2, slug: "beta-ab" })]);
    const steps = {
      byMail: [{
        messageId: "a".repeat(32), variant: "text", mailStep: "first",
        firstAt: { alina: "2026-12-01T08:00:00.000Z", bygge: "2026-12-01T08:03:00.000Z" },
      }],
      unlinked: { alina: 2 },
    };
    getKostnadsfriRegisterSteps.mockResolvedValueOnce({ bySlug: new Map([["acme-ab", steps]]), complete: false });
    getKostnadsfriAccountSavedBySlug.mockResolvedValueOnce(new Map([["acme-ab", true], ["beta-ab", false]]));

    const body = await (await GET(getRequest())).json();
    const pages = parseKostnadsfriRegisterResponse(body);
    expect(pages[0]).toMatchObject({ steps, accountSaved: true });
    expect(pages[1]).toMatchObject({ steps: { byMail: [], unlinked: {} }, accountSaved: false });
    expect(parseKostnadsfriRegisterEnvelopes(body).steps).toMatchObject({ available: true, complete: false, windowDays: 90 });
  });

  it("returns null steps and an unavailable step envelope when the step read fails", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([pageRow()]);
    getKostnadsfriRegisterSteps.mockRejectedValueOnce(new Error("steps down"));

    const body = await (await GET(getRequest())).json();
    expect(body.pages[0].steps).toBeNull();
    expect(body.pages[0].accountSaved).toBe(false);
    expect(parseKostnadsfriRegisterEnvelopes(body).steps).toMatchObject({ available: false, complete: false, windowDays: 90 });
  });

  it("returns null accountSaved instead of false when the users read fails", async () => {
    listKostnadsfriPages.mockResolvedValueOnce([pageRow()]);
    getKostnadsfriAccountSavedBySlug.mockRejectedValueOnce(new Error("users down"));

    const body = await (await GET(getRequest())).json();
    expect(parseKostnadsfriRegisterResponse(body)[0]).toMatchObject({ accountSaved: null, steps: { byMail: [] } });
    expect(body.steps).toMatchObject({ available: true, complete: true });
  });
});

describe("POST /api/kostnadsfri — register fields", () => {
  it("does not add steps or accountSaved to a POST response", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);
    createKostnadsfriPage.mockImplementationOnce(async (input: { slug: string; companyName: string }) =>
      pageRow({ slug: input.slug, company_name: input.companyName }));

    const res = await POST(postRequest({ companyName: "Acme AB" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.page).not.toHaveProperty("steps");
    expect(body.page).not.toHaveProperty("accountSaved");
    expect(body).not.toHaveProperty("steps");
    expect(getKostnadsfriRegisterSteps).not.toHaveBeenCalled();
  });
});
