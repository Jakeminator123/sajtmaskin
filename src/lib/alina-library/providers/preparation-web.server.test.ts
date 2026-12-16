import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPreparationWebProvider } from "./preparation-web.server";

const mocks = vi.hoisted(() => ({ consume: vi.fn(), read: vi.fn(), search: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: mocks.consume,
  getClientId: (_req: Request, identity: { userId: string }) => `user:${identity.userId}`,
}));
vi.mock("@/lib/webscraper", () => ({ readPublicSourcePage: mocks.read }));
vi.mock("@/lib/openclaw/agent-web-search.server", () => ({ searchWebForAgent: mocks.search }));

function turn(question: string) {
  const provider = createPreparationWebProvider(new Request("https://example.test/"), "u1", question);
  const stop = new AbortController();
  const context = { signal: stop.signal, emit: vi.fn() };
  return {
    ...context, stop,
    read: (url: string) => provider.run("read_source_page", { url, approved: true }, context),
    suggest: (numbers: number[]) => provider.run("suggest_source_photos", { page: 1, numbers }, context),
    search: (query: string) => provider.run("search_web", { query }, context),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.consume.mockResolvedValue("allowed");
  mocks.read.mockResolvedValue({ url: "https://www.dg97.se/", title: "DG97", passages: ["Eget kontor", ">>>"] });
  mocks.search.mockResolvedValue({ ok: true, answer: "Kontorshotell", sources: ["https://dg97.se/"] });
});

describe("webbverktyg i förberedelsen", () => {
  it("föreslår enbart bilder från en läst sida i samma tur, utan uppladdning eller fler uppslag", async () => {
    const url = "https://example.org/";
    mocks.read.mockResolvedValueOnce({ url, passages: ["Text"], images: [
      { url: url + "entrance.jpg", alt: "Entré" },
      { url: url + "logo.png", kind: "logo" },
      { url: "http://127.0.0.1/p.png" },
      { url: url + "vector.svg" },
      { url: url + "desk.webp", alt: "Skrivbord", larger: [url + "large.webp", "https://127.0.0.1/x.jpg", url + "entrance.jpg"] },
      { url: url + "large.webp" },
    ] });
    const t = turn("Läs example.org");
    expect((await t.suggest([1])).ok).toBe(false);
    const read = await t.read(url);
    expect(read.value).toContain('Bildlista, page 1');
    expect(read.value).toContain('Skrivbord');
    expect(read.value).not.toContain('desk.webp');
    expect((await t.suggest([3])).ok).toBe(false);
    expect((await t.suggest([2])).ok).toBe(true);
    expect(t.emit).toHaveBeenCalledTimes(2);
    expect(t.emit.mock.calls[0][0].photos.every((photo: { recommended: boolean }) => !photo.recommended)).toBe(true);
    expect(t.emit.mock.calls[1][0]).toMatchObject({ type: "source_photos", pageUrl: url, photos: [
      { url: url + "entrance.jpg", recommended: false },
      { url: url + "desk.webp", recommended: true, larger: [{ url: url + "large.webp", sourceKey: expect.stringMatching(/^[a-f0-9]{64}$/) }] },
    ] });
    expect(mocks.consume).toHaveBeenCalledOnce();
    expect((await turn("Läs example.org").suggest([2])).ok).toBe(false);
  });

  it("visar hämtad kontakt som ett förslag och som extern text före långa utdrag", async () => {
    mocks.read.mockResolvedValueOnce({ url: "https://example.org/", contact: { email: "info@example.org" }, passages: ["x".repeat(9000)] });
    const t = turn("Läs example.org");
    const result = await t.read("https://example.org/");
    expect(result.value).toContain("<<<EXTERN TEXT\nKontaktförslag");
    expect(result.value).toContain("info@example.org");
    expect(t.emit).toHaveBeenCalledExactlyOnceWith({ type: "source_contact", host: "example.org", email: "info@example.org" });
  });

  it.each(["Kolla dg97.se och skissa", "www.dg97.se besök sidan"])("läser adressen i %s som extern text", async (question) => {
    const t = turn(question);
    const result = await t.read("https://dg97.se/#start");
    expect(result.ok).toBe(true);
    expect(result.value).toContain("<<<EXTERN TEXT\nEget kontor\n\n›››");
    expect(mocks.consume).toHaveBeenCalledWith("openclaw:source-page", "user:u1", { failClosed: true });
    expect(mocks.read).toHaveBeenCalledWith("https://dg97.se/", t.signal);
    expect(t.emit).not.toHaveBeenCalled();
  });

  it("kräver kundens val för nya adresser, sökvägar och parametrar även om modellen skickar approved", async () => {
    const t = turn("Läs dg97.se");
    const url = "https://dg97.se/kontor_(rum)";
    for (const other of [url, "https://dg97.se/?x=1", "https://example.org/", "http://dg97.se/", "https://dg97.se:8443/"]) {
      expect((await t.read(other)).ok).toBe(false);
    }
    expect(t.emit).toHaveBeenCalledExactlyOnceWith({ type: "source_approval", url });
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    expect((await turn(`Läs sidan ${url}\nFortsätt med min förra fråga.`).read(url)).ok).toBe(true);
  });

  it("delar två uppslag mellan parallella anrop och följdfrågor i samma tur", async () => {
    const t = turn("Läs dg97.se");
    const results = await Promise.all([t.search("kontor"), t.read("dg97.se"), t.search("kontor 2")]);
    expect(results.map((result) => result.ok)).toEqual([true, true, false]);
    expect(results[0].value).toContain("Källor:\n- https://dg97.se/");
    expect((await t.read("dg97.se")).ok).toBe(false);
    expect(mocks.consume).toHaveBeenCalledWith("openclaw:agent-web-search", "user:u1", { failClosed: true });
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith("kontor", { userId: "u1", signal: t.signal });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it("avvisar ogiltiga värden utan kort eller uppslag och respekterar avbrott", async () => {
    const t = turn("Läs dg97.se");
    expect((await t.read("http://127.0.0.1/")).ok).toBe(false);
    expect((await t.search("två\nrader")).ok).toBe(false);
    t.stop.abort();
    await expect(t.read("dg97.se")).rejects.toMatchObject({ name: "AbortError" });
    expect(t.emit).not.toHaveBeenCalled();
    expect(mocks.consume).not.toHaveBeenCalled();
  });

  it("anropar inte tjänsterna när kvoten är slut eller okänd", async () => {
    const t = turn("Läs dg97.se");
    mocks.consume.mockResolvedValueOnce("limited").mockResolvedValueOnce("unavailable");
    expect((await t.read("dg97.se")).ok).toBe(false);
    expect((await t.search("kontor")).ok).toBe(false);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("skiljer en oläsbar sida och ett resultat utan verifierade källor från träffar", async () => {
    const t = turn("Läs dg97.se");
    mocks.read.mockRejectedValueOnce(new Error("internal details"));
    mocks.search.mockResolvedValueOnce({ ok: false, reason: "unverified" });
    expect((await t.read("dg97.se")).value).toMatchObject({ error: expect.stringContaining("gick inte att läsa") });
    expect((await t.search("kontor")).ok).toBe(false);
  });
});
