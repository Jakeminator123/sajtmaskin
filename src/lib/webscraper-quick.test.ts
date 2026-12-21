import { beforeEach, describe, expect, it, vi } from "vitest";

const guardedFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/ssrf-guard", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ssrf-guard")>(),
  safeFetch: guardedFetch,
}));

const { quickScrapeWebsite, readPublicSourcePage, scrapeWebsite } = await import("./webscraper");

function htmlResponse(html: string, url = "https://example.com/"): Response {
  const response = new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

describe("quickScrapeWebsite content selection", () => {
  beforeEach(() => {
    guardedFetch.mockReset();
  });

  const wpJsonResponse = (url: string) => {
    const response = new Response(JSON.stringify({
      content: { rendered: `<p>${"FOREIGN99 ".repeat(40)}</p>` },
    }), { headers: { "content-type": "application/json" } });
    Object.defineProperty(response, "url", { value: url });
    return response;
  };

  it.each([
    '<link rel="alternate" type="application/json" href="https://foreign.example/wp-json/wp/v2/posts/1">',
    '<link rel="shortlink" href="https://foreign.example/?p=1">',
    '<link rel="canonical" href="https://foreign.example/article">',
  ])("does not use a foreign WordPress content hint: %s", async (hint) => {
    guardedFetch.mockImplementation(async (target: string) => {
      if (target === "https://example.com/") {
        return htmlResponse(`<html><head><meta name="generator" content="WordPress">${hint}</head><body>ORIGINAL</body></html>`);
      }
      if (target.includes("wp-json")) return wpJsonResponse(target);
      return new Response("<urlset/>", { headers: { "content-type": "application/xml" } });
    });

    const result = await scrapeWebsite("https://example.com/", { maxPages: 1 });

    expect(result.url).toBe("https://example.com/");
    expect(result.text).toContain("ORIGINAL");
    expect(result.text).not.toContain("FOREIGN99");
    expect(guardedFetch.mock.calls.every(([target]) => new URL(target).origin === "https://example.com")).toBe(true);
  });

  it.each([
    ["https://example.com/wp-json/wp/v2/posts/1", true],
    ["https://foreign.example/wp-json/wp/v2/posts/1", false],
  ])("binds WordPress fallback response origin after redirects: %s", async (finalUrl, accepted) => {
    guardedFetch.mockImplementation(async (target: string) => {
      if (target === "https://example.com/") {
        return htmlResponse('<html><head><link rel="alternate" type="application/json" href="/wp-json/wp/v2/posts/1"></head><body>ORIGINAL</body></html>');
      }
      if (target.includes("wp-json")) return wpJsonResponse(finalUrl);
      return new Response("<urlset/>", { headers: { "content-type": "application/xml" } });
    });

    const result = await scrapeWebsite("https://example.com/", { maxPages: 1 });

    expect(result.text.includes("FOREIGN99")).toBe(accepted);
    expect(result.url).toBe("https://example.com/");
  });

  it("keeps default scrape logging and lets a per-call logger silence the same thin-page path", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const thinHtml = "<html><head><title>Thin</title></head><body>Hi</body></html>";
    const scrapeOnce = () => {
      guardedFetch.mockImplementation(async (url: string) => {
        if (String(url).includes("sitemap")) return new Response("<urlset/>", { headers: { "content-type": "application/xml" } });
        return htmlResponse(thinHtml);
      });
    };
    try {
      scrapeOnce();
      const normal = await scrapeWebsite("https://example.com", { maxPages: 1 });
      const normalTargets = guardedFetch.mock.calls.map(([url]) => url);
      expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining("Very little text"));
      consoleWarn.mockClear();
      consoleInfo.mockClear();
      guardedFetch.mockClear();
      scrapeOnce();
      const logger = { info: vi.fn(), warn: vi.fn() };
      const silent = await scrapeWebsite("https://example.com", { maxPages: 1, logger });
      expect(silent).toEqual({ ...normal, responseTime: expect.any(Number) });
      expect(guardedFetch.mock.calls.map(([url]) => url)).toEqual(normalTargets);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Very little text"));
      expect(consoleWarn).not.toHaveBeenCalled();
      expect(consoleInfo).not.toHaveBeenCalled();
    } finally {
      consoleWarn.mockRestore();
      consoleInfo.mockRestore();
    }
  });

  it("normalizes uppercase schemes and whitespace while preserving path and query", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse("<html><body>Hotel rooms</body></html>"));

    await quickScrapeWebsite(" HTTPS://Workershotel.se/Rooms/?ref=partner&b=2&a=1#details ");

    expect(guardedFetch).toHaveBeenCalledWith(
      "https://workershotel.se/Rooms/?ref=partner&b=2&a=1#details",
      expect.any(Object),
    );
  });

  it.each(["file:///etc/passwd", "ftp://example.com", "javascript:alert(1)", "https://user:secret@example.com"])(
    "rejects unsafe URL forms before network work: %s",
    async (input) => {
      await expect(quickScrapeWebsite(input)).rejects.toThrow();
      expect(guardedFetch).not.toHaveBeenCalled();
    },
  );

  it.each(["http://127.0.0.1", "http://localhost", "http://169.254.169.254/latest/meta-data/"])(
    "still rejects private destinations through the SSRF guard: %s",
    async (input) => {
      await expect(quickScrapeWebsite(input)).rejects.toThrow(/private|internal|Forbidden/i);
      expect(guardedFetch).not.toHaveBeenCalled();
    },
  );

  it("falls back to body content when the first main container is empty", async () => {
    guardedFetch.mockResolvedValueOnce(
      htmlResponse(`
        <html>
          <head><title>Thin main</title></head>
          <body>
            <main></main>
            <section>Alpha beta gamma delta epsilon zeta eta theta iota kappa.</section>
          </body>
        </html>
      `),
    );

    const result = await quickScrapeWebsite("https://example.com");

    expect(result.wordCount).toBe(10);
    expect(result.textSummary).toContain("Alpha beta gamma");
  });

  it("keeps a substantive main container instead of unrelated body chrome", async () => {
    guardedFetch.mockResolvedValueOnce(
      htmlResponse(`
        <html>
          <head><title>Normal main</title></head>
          <body>
            <nav>Outside navigation words must not be counted.</nav>
            <main>
              Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu
              nu xi omicron pi rho sigma tau upsilon phi chi psi omega.
            </main>
            <footer>Outside footer words must not be counted either.</footer>
          </body>
        </html>
      `),
    );

    const result = await quickScrapeWebsite("https://example.com");

    expect(result.wordCount).toBe(24);
    expect(result.textSummary).not.toContain("Outside");
  });
});

describe("readPublicSourcePage pictures (H10)", () => {
  beforeEach(() => {
    guardedFetch.mockReset();
  });

  it("merges picture variants into a duplicate OG photo and keeps the larger original ahead of layout-sized options", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse(`<html><head><meta property="og:image" content="/office.jpg"></head><body>
      <picture><source srcset="/wide.webp 2100w, /tiny.webp 350w">
        <img src="/office.jpg" width="400" alt="Kontor" srcset="/small.jpg 800w, /office.jpg 1200w, /big.jpg 1600w">
      </picture>
      <img width="400" src="/hall.jpg" srcset="/hall-small.jpg 800w, /hall.jpg 1200w">
    </body></html>`));
    const { images } = await readPublicSourcePage("https://example.com/");
    expect(images).toHaveLength(2);
    expect(images[0]).toMatchObject({ url: "https://example.com/office.jpg", alt: "Kontor",
      larger: ["https://example.com/wide.webp", "https://example.com/big.jpg"] });
    expect(images[1]?.larger).toBeUndefined();
  });

  it("offers picture URLs without descriptors and ignores layout width when the original has no descriptor", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse(`<html><body>
      <picture><source srcset="/full.webp"><img src="/original.jpg" width="1200" srcset="/detail.jpg 1000w"></picture>
      <img src="/large.jpg" width="400" srcset="/small.jpg 800w">
    </body></html>`));
    const { images } = await readPublicSourcePage("https://example.com/");
    expect(images[0]?.larger).toEqual(["https://example.com/detail.jpg", "https://example.com/full.webp"]);
    expect(images[1]?.larger).toEqual(["https://example.com/small.jpg"]);
  });

  it("ranks larger public sizes, keeps the displayed fallback and avoids rewriting signed thumbnails", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse(`<html><body>
      <img width="400" src="/wp-content/uploads/a-400x320.jpg" srcset="/a-small.jpg 300w, /a-large.jpg 1200w,/a-mid.jpg 800w">
      <img src="/wp-content/uploads/b-400x320.jpg?sig=test" data-srcset="https://127.0.0.1/x 4x, /retina.webp 2x">
      <a href="/full.jpg"><img src="/thumb.jpg"></a>
      <a href="/article"><img src="https://cdn.example.com/wp-content/uploads/c-400x320.jpg"></a>
    </body></html>`));
    const { images } = await readPublicSourcePage("https://example.com/");
    expect(images[0]).toMatchObject({
      url: "https://example.com/wp-content/uploads/a-400x320.jpg",
      larger: ["https://example.com/wp-content/uploads/a.jpg", "https://example.com/a-large.jpg", "https://example.com/a-mid.jpg"],
    });
    expect(images[1]?.larger).toEqual(["https://example.com/retina.webp"]);
    expect(images[2]?.larger).toEqual(["https://example.com/full.jpg"]);
    expect(images[3]?.larger).toBeUndefined();
    expect(guardedFetch).toHaveBeenCalledOnce();
  });

  it("finds the logo in the header navigation and keeps nav and footer text out of the passages", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse(`
      <html>
        <head><title>Snickeri</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"></head>
        <body>
          <header><nav><a href="/"><img class="logo" src="/logo.png" alt="Snickarboden"></a><p>Meny</p></nav></header>
          <h1>Vi bygger kök</h1><img src="/hero.jpg" alt="Kök i ek">
          <footer><p>Navigeringstext i sidfoten</p><img src="/certifikat.png" alt="Certifierad"></footer>
        </body>
      </html>
    `));

    const page = await readPublicSourcePage("https://example.com/");

    expect(page.images).toEqual([
      { url: "https://example.com/logo.png", alt: "Snickarboden", kind: "logo" },
      { url: "https://example.com/hero.jpg", alt: "Kök i ek" },
      { url: "https://example.com/certifikat.png", alt: "Certifierad" },
    ]);
    expect(page.passages).toEqual(["Vi bygger kök"]);
  });

  it("keeps contact suggestions separate from the passage limit, ignoring hidden details and mail headers", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse(`
      <body><main>${"<p>Intro</p>".repeat(35)}</main>
      <footer><span hidden><a href="mailto:hidden@example.org">X</a></span>
      <a href="mailto:hej@example.org?cc=test@example.org">Skriv</a>
      <a href="tel:+46 70-1234567">Ring</a></footer></body>`));
    const page = await readPublicSourcePage("https://example.com/");
    expect(page.contact).toEqual({ email: "hej@example.org", phone: "+46701234567" });
    expect(page.passages).toEqual(["Intro"]);
  });

  it("does not splice labels and neighbouring text into the suggested address", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse(
      "<main>Hej</main><footer><p>Kontakt</p><p>info@firma.se</p><p>Ring</p></footer>",
    ));
    expect((await readPublicSourcePage("https://example.com/")).contact).toEqual({ email: "info@firma.se" });
  });

  it("offers a favicon without calling it the logo", async () => {
    guardedFetch.mockResolvedValueOnce(htmlResponse(`
      <html>
        <head><link rel="icon" type="image/png" href="/favicon.png"></head>
        <body><main><p>Text</p></main></body>
      </html>
    `));

    const page = await readPublicSourcePage("https://example.com/");

    expect(page.images).toEqual([{ url: "https://example.com/favicon.png", alt: undefined }]);
  });
});

describe("scrapeWebsite redirect base", () => {
  beforeEach(() => {
    guardedFetch.mockReset();
  });

  it("resolves relative links against the validated final redirect URL", async () => {
    const richCopy = Array.from({ length: 90 }, (_, index) => `word${index}`).join(" ");
    guardedFetch
      .mockResolvedValueOnce(
        htmlResponse(
          `<html><body><main>${richCopy}<a href="contact">Contact</a></main></body></html>`,
          "https://www.example.com/en/",
        ),
      )
      .mockResolvedValueOnce(
        htmlResponse(
          `<html><body><main>${richCopy}</main></body></html>`,
          "https://www.example.com/en/contact",
        ),
      );

    const result = await scrapeWebsite("https://example.com", { maxPages: 2 });

    expect(guardedFetch).toHaveBeenNthCalledWith(
      2,
      "https://www.example.com/en/contact",
      expect.any(Object),
    );
    expect(result.url).toBe("https://www.example.com/en/");
    expect(result.sampledUrls).toContain("https://www.example.com/en/contact");
  });
});
