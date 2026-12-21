// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), catalogueFacts: vi.fn(), catalogueSource: vi.fn() }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({}) }));
vi.mock("./library-client.server", async (original) => ({
  ...(await original<typeof import("./library-client.server")>()),
  callLibraryTool: mocks.call,
}));
vi.mock("./providers/sajtmaskin.server", () => ({
  CATALOGUE_DEPENDENCY_NOTE: "Registerberoendena löses av byggmotorn och ingår inte här.",
  isCatalogueRegistry: (registry: string) => registry === "@sajtmaskin",
  readCatalogueItemFacts: mocks.catalogueFacts,
  readCatalogueItemSource: mocks.catalogueSource,
}));

import { LibraryClientError, type LibraryCallResult } from "./library-client.server";
import {
  normalizeLibraryRef,
  readExistingLibraryItemSource,
  readLibraryItemFacts,
  readLibraryItemSourceWithStatus,
  resetLibraryFactsCacheForTests,
} from "./library-facts.server";

const signal = new AbortController().signal;

function ok(value: unknown): LibraryCallResult {
  return { ok: true, value, text: JSON.stringify(value), bytes: 1 };
}
function toolError(text: string): LibraryCallResult {
  return { ok: false, value: text, text, bytes: text.length };
}
/** A JSON-RPC error as `callLibraryTool` gives it back (Q1 on #2270). */
function protocolError(text: string): LibraryCallResult {
  return { ok: false, value: { error: text }, text, bytes: 0, protocolError: true };
}

const ACCORDION = {
  id: "@shadcn/accordion",
  registry: "@shadcn",
  name: "accordion",
  style: "new-york-v4",
  type: "registry:ui",
  description: " A vertically stacked set of headings. ",
  dependencies: ["radix-ui", "cn"],
  registryDependencies: ["utils"],
  fileCount: 1,
  sourceUrl: "https://ui.shadcn.com/r/styles/new-york-v4/accordion.json",
  files: [{ path: "registry/new-york-v4/ui/accordion.tsx", type: "registry:ui", content: "export function Accordion() {}" }],
  license: { spdx: "MIT", status: "allowed" },
};
const ASSESSED = {
  items: [
    {
      id: "@shadcn/accordion",
      status: "needs-adaptation",
      summary: "Behöver anpassas.",
      issues: [{ code: "tailwind", message: "Använder Tailwind v4-klasser." }],
      adaptations: [{ code: "import", message: "Byt importvägen till @/components/ui." }],
    },
  ],
  failures: [],
  complete: true,
};

function libraryAnswers(overrides: Record<string, () => Promise<LibraryCallResult>> = {}) {
  mocks.call.mockImplementation(async (name: string) => {
    if (overrides[name]) return overrides[name]();
    if (name === "get_registry_item") return ok(ACCORDION);
    if (name === "assess_compatibility") return ok(ASSESSED);
    if (name === "resolve_dependencies") {
      return ok({
        items: [
          { ...ACCORDION },
          { id: "@shadcn/utils", files: [{ path: "lib/utils.ts", content: "export function cn() {}" }] },
        ],
        dependencies: ["radix-ui", "clsx", "tailwind-merge"],
        warnings: ["@shadcn/utils: delad fil."],
        complete: true,
      });
    }
    throw new Error(`unexpected tool ${name}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetLibraryFactsCacheForTests();
  libraryAnswers();
});

describe("normalizeLibraryRef", () => {
  it("lägger till @, gemener och standardstil per register", () => {
    expect(normalizeLibraryRef({ registry: "shadcn", name: " button " })).toEqual({
      registry: "@shadcn",
      name: "button",
      style: "new-york-v4",
    });
    expect(normalizeLibraryRef({ registry: "@ReUI", name: "badge" })).toEqual({ registry: "@reui", name: "badge", style: "radix-nova" });
    expect(normalizeLibraryRef({ registry: "@magicui", name: "marquee" })).toEqual({ registry: "@magicui", name: "marquee" });
    expect(normalizeLibraryRef({ registry: "@shadcn", name: "x", style: "new-york" })).toMatchObject({ style: "new-york" });
  });
});

describe("readLibraryItemFacts", () => {
  it("läser fakta och kompatibilitet ur biblioteket och cachar svaret", async () => {
    const facts = await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
    expect(facts).toEqual({
      exists: true,
      type: "registry:ui",
      description: "A vertically stacked set of headings.",
      fileCount: 1,
      files: ["registry/new-york-v4/ui/accordion.tsx"],
      dependencies: ["radix-ui", "cn"],
      registryDependencies: ["utils"],
      license: "MIT (allowed)",
      sourceUrl: "https://ui.shadcn.com/r/styles/new-york-v4/accordion.json",
      compatibility: "needs-adaptation",
      compatibilityReasons: ["Använder Tailwind v4-klasser.", "Byt importvägen till @/components/ui."],
    });
    const args = { registry: "@shadcn", name: "accordion", style: "new-york-v4" };
    expect(mocks.call).toHaveBeenCalledWith("get_registry_item", args, signal);
    expect(mocks.call).toHaveBeenCalledWith("assess_compatibility", { items: [args] }, signal);

    await readLibraryItemFacts({ registry: "shadcn", name: "accordion" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(2);
  });

  it("säger att posten saknas med bibliotekets egen orsak och minns ett 404", async () => {
    libraryAnswers({
      get_registry_item: async () => toolError("HTTP 404 från ui.shadcn.com/r/styles/new-york-v4/nope.json."),
    });
    const facts = await readLibraryItemFacts({ registry: "@shadcn", name: "nope" }, signal);
    expect(facts).toMatchObject({
      exists: false,
      compatibility: "unknown",
      compatibilityReasons: ["HTTP 404 från ui.shadcn.com/r/styles/new-york-v4/nope.json."],
    });
    await readLibraryItemFacts({ registry: "@shadcn", name: "nope" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(2);
  });

  it("cachar inte ett misslyckat uppslag", async () => {
    libraryAnswers({
      get_registry_item: async () => {
        throw new LibraryClientError("timeout", "timed out");
      },
    });
    const facts = await readLibraryItemFacts({ registry: "@magicui", name: "marquee" }, signal);
    expect(facts.exists).toBe(false);
    expect(facts.compatibilityReasons[0]).toContain("svarade inte i tid");
    await readLibraryItemFacts({ registry: "@magicui", name: "marquee" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(4);
  });

  it("ger okänd kompatibilitet när bedömningen inte gick att läsa", async () => {
    libraryAnswers({ assess_compatibility: async () => toolError("Bedömningen misslyckades.") });
    const facts = await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
    expect(facts).toMatchObject({ exists: true, compatibility: "unknown", compatibilityReasons: ["Bedömningen misslyckades."] });
  });

  it("minns inte en bedömning som inte gick att läsa, utan frågar igen", async () => {
    libraryAnswers({ assess_compatibility: async () => toolError("Bedömningen misslyckades.") });
    await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
    libraryAnswers();
    const facts = await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(4);
    expect(facts.compatibility).toBe("needs-adaptation");

    await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(4);
  });

  // Q1 on #2270: a protocol error or a «not found» that may pass is unread: never cached as a no.
  it.each([
    ["ett protokollfel med «not found»", protocolError("JSON-RPC error -32602: Tool get_registry_item not found")],
    ["ett SDK-protokollfel som isError", toolError("MCP error -32602: Tool get_registry_item not found")],
    ["«finns inte tillgänglig»", toolError("@shadcn/nope finns inte tillgänglig just nu.")],
    ["«could not find upstream»", toolError("Could not find upstream registry for @shadcn.")],
    ["ett allmänt «not found»", toolError("Not found")],
    ["ett 404 inuti ett namn", toolError("Fel vid läsning av @shadcn/nope från /r/404-page.json.")],
  ])("minns inte %s, utan frågar igen", async (_label, answer) => {
    libraryAnswers({ get_registry_item: async () => answer });
    expect((await readLibraryItemFacts({ registry: "@shadcn", name: "nope" }, signal)).exists).toBe(false);
    await readLibraryItemFacts({ registry: "@shadcn", name: "nope" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(4);
  });

  it("minns posten utan cache när bedömningen gav ett protokollfel eller ett tomt svar", async () => {
    for (const assess of [protocolError("JSON-RPC error -32601: Method not found"), ok({ items: [], failures: [], complete: false })]) {
      resetLibraryFactsCacheForTests();
      mocks.call.mockClear();
      libraryAnswers({ assess_compatibility: async () => assess });
      expect((await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal)).compatibility).toBe("unknown");
      await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
      expect(mocks.call).toHaveBeenCalledTimes(4);
    }
  });

  // S1 and S2 on #2271: a catalogue reference or a 404 is the lasting no, also beside a word that may pass or before a full stop.
  it.each([
    ["@reui", "hero-1", "@reui/hero-1 finns endast som katalogreferens och källan är inte tillgänglig."],
    ["@shadcn", "nope", "Registret svarade 404."],
  ])("minns bibliotekets nej för %s/%s: «%s»", async (registry, name, text) => {
    libraryAnswers({ get_registry_item: async () => toolError(text) });
    const missing = await readLibraryItemSourceWithStatus({ registry, name }, signal);
    expect(missing).toMatchObject({ definitive: true, source: { facts: { exists: false, compatibilityReasons: [text] } } });
    await readLibraryItemFacts({ registry, name }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(3);
  });

  it("minns bibliotekets nej när det namnger posten", async () => {
    libraryAnswers({ get_registry_item: async () => toolError('Registry item "nope" not found in @shadcn.') });
    expect((await readLibraryItemFacts({ registry: "@shadcn", name: "nope" }, signal)).exists).toBe(false);
    await readLibraryItemFacts({ registry: "@shadcn", name: "nope" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(2);
  });

  it("kastar vidare när frågan avbryts", async () => {
    libraryAnswers({
      get_registry_item: async () => {
        throw new LibraryClientError("aborted", "aborted");
      },
    });
    await expect(readLibraryItemFacts({ registry: "@magicui", name: "marquee" }, signal)).rejects.toMatchObject({ kind: "aborted" });
  });

  it("läser Sajtmaskins egna namnrymder ur katalogen", async () => {
    mocks.catalogueFacts.mockResolvedValue({ exists: true });
    await readLibraryItemFacts({ registry: "@sajtmaskin", name: "hero-split" }, signal);
    expect(mocks.catalogueFacts).toHaveBeenCalledWith({ registry: "@sajtmaskin", name: "hero-split" }, { signal });
    expect(mocks.call).not.toHaveBeenCalled();
  });
});

describe("readLibraryItemSourceWithStatus", () => {
  it("ger källan, beroendenas filer utan posten själv, npm-unionen och varningarna", async () => {
    const { source, definitive } = await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal);
    expect(definitive).toBe(true);
    expect(source.ref).toEqual({ registry: "@shadcn", name: "accordion", style: "new-york-v4" });
    expect(source.files).toEqual([
      { path: "registry/new-york-v4/ui/accordion.tsx", content: "export function Accordion() {}", type: "registry:ui" },
    ]);
    expect(source.dependencyFiles).toEqual([{ item: "@shadcn/utils", path: "lib/utils.ts", content: "export function cn() {}" }]);
    expect(source.npm).toEqual(["clsx", "cn", "radix-ui", "tailwind-merge"]);
    expect(source.warnings).toEqual(["@shadcn/utils: delad fil."]);
  });

  it("skiljer ett 404 från ett bibliotek som inte svarar", async () => {
    libraryAnswers({ get_registry_item: async () => toolError("HTTP 404 från x.json.") });
    const missing = await readLibraryItemSourceWithStatus({ registry: "@magicui", name: "nope" }, signal);
    expect(missing).toMatchObject({ definitive: true, source: { files: [], facts: { exists: false } } });
    expect(await readExistingLibraryItemSource({ registry: "@magicui", name: "nope" }, signal)).toBeNull();

    libraryAnswers({
      get_registry_item: async () => {
        throw new LibraryClientError("network", "down");
      },
    });
    const unreachable = await readLibraryItemSourceWithStatus({ registry: "@magicui", name: "other" }, signal);
    expect(unreachable.definitive).toBe(false);
  });

  // Q1 on #2270: an unknown tool or a version mismatch says «not found» about the tool, not the item.
  it("tar aldrig ett protokollfel för bibliotekets nej, vad texten än säger", async () => {
    libraryAnswers({
      get_registry_item: async () => protocolError("JSON-RPC error -32602: @magicui/nope not found"),
    });
    expect((await readLibraryItemSourceWithStatus({ registry: "@magicui", name: "nope" }, signal)).definitive).toBe(false);

    libraryAnswers({
      assess_compatibility: async () => protocolError("JSON-RPC error -32602: Tool assess_compatibility not found"),
      resolve_dependencies: async () => toolError("MCP error -32601: Method not found"),
    });
    const { checks } = await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal);
    expect(checks).toEqual({ compatibility: "unread", dependencies: "unread" });

    libraryAnswers({
      assess_compatibility: async () => toolError("@shadcn/accordion finns inte tillgänglig just nu."),
      resolve_dependencies: async () => toolError("Could not find upstream for @shadcn/utils."),
    });
    expect((await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal)).checks)
      .toEqual({ compatibility: "unread", dependencies: "unread" });
  });

  // L4 PR E, granskningens F3: den som fryser källan ska se att bedömningen eller upplösningen inte lästes.
  // N2 på #2256: bara ett kastat fel eller en timeout är oläst; bibliotekets eget nej är dess svar.
  it("skiljer ett svar, bibliotekets eget nej och ett anrop som inte besvarades", async () => {
    const checks = async () => (await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal)).checks;
    expect(await checks()).toEqual({ compatibility: "answered", dependencies: "answered" });
    libraryAnswers({
      assess_compatibility: async () => {
        throw new LibraryClientError("timeout", "slow");
      },
      resolve_dependencies: async () => {
        throw new LibraryClientError("network", "down");
      },
    });
    expect(await checks()).toEqual({ compatibility: "unread", dependencies: "unread" });
    // P1 on #2261: a tool error that does not say what is missing may pass, so it is unread, never a frozen no.
    libraryAnswers({ assess_compatibility: async () => toolError("Okänd stil."), resolve_dependencies: async () => toolError("Internt fel.") });
    expect(await checks()).toEqual({ compatibility: "unread", dependencies: "unread" });
    libraryAnswers({ assess_compatibility: async () => ok({ items: [], failures: [], complete: false }) });
    expect((await checks()).compatibility).toBe("unread");
    // A tool error that says the item or a dependency does not exist is the library's lasting no.
    libraryAnswers({
      assess_compatibility: async () => toolError("HTTP 404 från ui.shadcn.com/r/styles/new-york-v4/accordion.json."),
      resolve_dependencies: async () => toolError("Beroendet @acme/x finns inte."),
    });
    expect(await checks()).toEqual({ compatibility: "refused", dependencies: "refused" });
    libraryAnswers({
      assess_compatibility: async () => ok({ items: [], failures: [{ item: "@shadcn/accordion", error: "Kan inte bedömas." }], complete: false }),
    });
    const refused = await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal);
    expect(refused.checks).toEqual({ compatibility: "refused", dependencies: "answered" });
    expect(refused.source.facts).toMatchObject({ compatibility: "unknown", compatibilityReasons: ["Kan inte bedömas."] });
  });

  // S3 on #2271: an assessment failure that may pass is unread and never cached; one that says the item is missing is refused.
  it("prövar bedömningens failures: en tillfällig är oläst och cachas inte, en som säger att posten saknas är bibliotekets nej", async () => {
    const failure = (error: string) => async () =>
      ok({ items: [], failures: [{ item: "@shadcn/accordion", error }], complete: false });
    for (const error of ["Registret svarade inte i tid, försök igen.", "MCP error -32603: Internal error"]) {
      resetLibraryFactsCacheForTests();
      mocks.call.mockClear();
      libraryAnswers({ assess_compatibility: failure(error) });
      const read = await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal);
      expect(read.checks.compatibility).toBe("unread");
      await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
      expect(mocks.call).toHaveBeenCalledTimes(5);
    }

    resetLibraryFactsCacheForTests();
    mocks.call.mockClear();
    libraryAnswers({ assess_compatibility: failure("Posten @shadcn/accordion finns inte.") });
    const refused = await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal);
    expect(refused.checks.compatibility).toBe("refused");
    await readLibraryItemFacts({ registry: "@shadcn", name: "accordion" }, signal);
    expect(mocks.call).toHaveBeenCalledTimes(3);
  });

  it("varnar när beroendena inte gick att lösa men visar ändå källan", async () => {
    libraryAnswers({
      resolve_dependencies: async () => {
        throw new LibraryClientError("timeout", "slow");
      },
    });
    const { source } = await readLibraryItemSourceWithStatus({ registry: "@shadcn", name: "accordion" }, signal);
    expect(source.files).toHaveLength(1);
    expect(source.npm).toEqual(["cn", "radix-ui"]);
    expect(source.warnings[0]).toMatch(/^Beroendena kunde inte lösas: Registerbiblioteket svarade inte i tid/);
  });
});

describe("Sajtmaskins egna block får sina grundkomponenter ur biblioteket", () => {
  const NOTE = "Registerberoendena löses av byggmotorn och ingår inte här.";
  const ownSource = (registryDependencies: string[], files = [{ path: "blocks/faq.tsx", content: "export function Faq() {}", type: null }]) => ({
    ref: { registry: "@sajtmaskin", name: "faq-accordion" },
    facts: { exists: true, registryDependencies },
    files,
    dependencyFiles: [],
    npm: ["lucide-react"],
    warnings: [NOTE],
  });

  it("lägger till grundkomponenternas filer och tar bort katalogens notis när alla kom med", async () => {
    mocks.catalogueSource.mockResolvedValue(ownSource(["accordion", "@shadcn/Utils", "accordion"]));
    libraryAnswers();
    const { source, definitive } = await readLibraryItemSourceWithStatus({ registry: "@sajtmaskin", name: "faq-accordion" }, signal);
    expect(definitive).toBe(true);
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(mocks.call).toHaveBeenCalledWith(
      "resolve_dependencies",
      {
        items: [
          { registry: "@shadcn", name: "accordion", style: "new-york-v4" },
          { registry: "@shadcn", name: "utils", style: "new-york-v4" },
        ],
      },
      signal,
    );
    expect(source.files).toHaveLength(1);
    expect(source.dependencyFiles).toEqual([
      { item: "@shadcn/accordion", path: "registry/new-york-v4/ui/accordion.tsx", content: "export function Accordion() {}" },
      { item: "@shadcn/utils", path: "lib/utils.ts", content: "export function cn() {}" },
    ]);
    expect(source.npm).toEqual(["clsx", "lucide-react", "radix-ui", "tailwind-merge"]);
    expect(source.warnings).toEqual([]);
  });

  it("frågar bara efter rena namn och @shadcn, och låter notisen stå när något beroende inte kom med", async () => {
    mocks.catalogueSource.mockResolvedValue(
      ownSource(["accordion", "@shadcn/Badge", "@shadcnblocks/logo", "https://example.com/r/x.json"]),
    );
    libraryAnswers();
    const { source } = await readLibraryItemSourceWithStatus({ registry: "@sajtmaskin", name: "faq-accordion" }, signal);
    expect(mocks.call).toHaveBeenCalledWith(
      "resolve_dependencies",
      {
        items: [
          { registry: "@shadcn", name: "accordion", style: "new-york-v4" },
          { registry: "@shadcn", name: "badge", style: "new-york-v4" },
        ],
      },
      signal,
    );
    expect(source.dependencyFiles).toHaveLength(2);
    expect(source.warnings).toEqual([NOTE]);

    mocks.catalogueSource.mockResolvedValue(ownSource(["accordion", "badge"]));
    const missingOne = await readLibraryItemSourceWithStatus({ registry: "@sajtmaskin", name: "faq-accordion" }, signal);
    expect(missingOne.source.dependencyFiles).toHaveLength(2);
    expect(missingOne.source.warnings).toEqual([NOTE]);
  });

  it("hämtar inga grundkomponenter när skissverktygen bara läser blockets egen kod", async () => {
    const plain = ownSource(["accordion"]);
    mocks.catalogueSource.mockResolvedValue(plain);
    libraryAnswers();
    expect(await readExistingLibraryItemSource({ registry: "@sajtmaskin", name: "faq-accordion" }, signal)).toEqual(plain);
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it("lämnar källan orörd när biblioteket inte svarar, och frågar inte för en källa utan filer", async () => {
    const plain = ownSource(["accordion"]);
    mocks.catalogueSource.mockResolvedValue(plain);
    libraryAnswers({
      resolve_dependencies: async () => {
        throw new LibraryClientError("network", "down");
      },
    });
    expect((await readLibraryItemSourceWithStatus({ registry: "@sajtmaskin", name: "faq-accordion" }, signal)).source).toEqual(plain);

    libraryAnswers({ resolve_dependencies: async () => toolError("HTTP 500") });
    expect((await readLibraryItemSourceWithStatus({ registry: "@sajtmaskin", name: "faq-accordion" }, signal)).source).toEqual(plain);

    mocks.call.mockClear();
    const licensed = ownSource(["accordion"], []);
    mocks.catalogueSource.mockResolvedValue(licensed);
    expect((await readLibraryItemSourceWithStatus({ registry: "@sajtmaskin", name: "faq-accordion" }, signal)).source).toEqual(licensed);
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it("släpper igenom ett avbrott", async () => {
    mocks.catalogueSource.mockResolvedValue(ownSource(["accordion"]));
    libraryAnswers({
      resolve_dependencies: async () => {
        throw new LibraryClientError("aborted", "aborted");
      },
    });
    await expect(readLibraryItemSourceWithStatus({ registry: "@sajtmaskin", name: "faq-accordion" }, signal)).rejects.toMatchObject({
      kind: "aborted",
    });
  });
});
