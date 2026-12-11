import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixLayoutProviders } from "@/lib/gen/autofix/rules/layout-provider-fixer";
import { collectRequiredUiComponents } from "@/lib/gen/export/project-scaffold-ui-reader";
import { parseCodeProject, serializeCodeProject } from "@/lib/gen/parser";
import { buildTurnSummary } from "@/lib/gen/stream/turn-summary";
import { requiredContactLiterals } from "./customer-render-evidence";

const generateObject = vi.hoisted(() => vi.fn());
const recordLlmUsage = vi.hoisted(() => vi.fn());
const phaseRoutingOverride = vi.hoisted(() => ({
  modelId: null as string | null,
  thinking: null as boolean | null,
  reasoningEffort: null as "none" | "low" | "medium" | "high" | "xhigh" | "max" | null,
}));

vi.mock("ai", () => ({ generateObject }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));
vi.mock("@/lib/gen/models", () => ({
  getOpenAIModel: vi.fn((id: string) => id),
  isAnthropicModel: vi.fn(() => false),
}));
vi.mock("@/lib/models/phase-routing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/models/phase-routing")>(
    "@/lib/models/phase-routing",
  );
  return {
    ...actual,
    resolvePhaseModel: (...args: Parameters<typeof actual.resolvePhaseModel>) => {
      const resolved = actual.resolvePhaseModel(...args);
      if (!phaseRoutingOverride.modelId || args[1] !== "verifier") return resolved;
      return { ...resolved, modelId: phaseRoutingOverride.modelId as typeof resolved.modelId };
    },
    resolvePhaseThinking: (...args: Parameters<typeof actual.resolvePhaseThinking>) => {
      const resolved = actual.resolvePhaseThinking(...args);
      if (!phaseRoutingOverride.reasoningEffort || args[1] !== "verifier") return resolved;
      return {
        ...resolved,
        thinking: phaseRoutingOverride.thinking ?? resolved.thinking,
        reasoningEffort: phaseRoutingOverride.reasoningEffort,
      };
    },
  };
});

import { runVerifierPass } from "./verifier-pass";

function pageProject(body: string): string {
  return `\`\`\`tsx file="app/page.tsx"\n${body}\n\`\`\``;
}

const CLEAN_PAGE = pageProject(
  `export default function Page() {\n  return <main><h1>Hej</h1></main>;\n}`,
);

const FORMS_PAGE = pageProject(`"use client";
import { toast } from "sonner";

export default function Page() {
  const confirmDemo = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    toast.success("Bokningen mottagen (demo)");
  };
  return (
    <main>
      <section data-demo-only>
        <form onSubmit={confirmDemo} aria-label="Boka (demo)">
          <label>E-post <input name="email" type="email" required /></label>
          <button type="submit">Boka</button>
        </form>
        <form aria-label="Kontakta oss">
          <label>Meddelande <input name="message" required /></label>
          <button type="submit">Skicka</button>
        </form>
      </section>
      <button type="button">Se priser</button>
    </main>
  );
}`);

const ROOT_LAYOUT = {
  path: "app/layout.tsx",
  language: "tsx",
  content: `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="sv"><body>{children}</body></html>;
}`,
};
const APP_LAYOUT = fixLayoutProviders([ROOT_LAYOUT, ...parseCodeProject(FORMS_PAGE).files]).files[0];
const [VENDORED_SONNER] = collectRequiredUiComponents([APP_LAYOUT]);
const APP_TOASTER_FILES = [
  APP_LAYOUT,
  {
    path: "tsconfig.json",
    language: "json",
    content: '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }',
  },
  {
    path: "components/ui/sonner.tsx",
    language: "tsx",
    content: VENDORED_SONNER.content,
  },
];
const APP_DIRECT_TOASTER = {
  ...APP_LAYOUT,
  content: APP_LAYOUT.content.replace('"@/components/ui/sonner"', '"sonner"'),
};
const PAGES_APP = {
  path: "src/pages/_app.tsx",
  language: "tsx",
  content: `import type { AppProps } from "next/app";
export default function App({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}`,
};

const DEMO_DELIVERY = {
  id: "form-delivery-not-wired",
  detail: "app/page.tsx:12:9: Form has no real delivery.",
};
const BROKEN_DELIVERY = {
  id: "form-delivery-not-wired",
  detail: "app/page.tsx:16:9: Form has no real delivery.",
};
const BROKEN_CTA = {
  id: "navigation-placeholder-actions",
  detail: 'app/page.tsx button label="Se priser" has no handler.',
};

describe("runVerifierPass LLM availability receipt", () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousVerifier = process.env.SAJTMASKIN_VERIFIER_PASS;

  beforeEach(() => {
    generateObject.mockReset();
    recordLlmUsage.mockReset();
    phaseRoutingOverride.modelId = null;
    phaseRoutingOverride.thinking = null;
    phaseRoutingOverride.reasoningEffort = null;
    process.env.OPENAI_API_KEY = "sk-test-verifier-availability";
    delete process.env.SAJTMASKIN_VERIFIER_PASS;
  });

  afterEach(() => {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousVerifier === undefined) delete process.env.SAJTMASKIN_VERIFIER_PASS;
    else process.env.SAJTMASKIN_VERIFIER_PASS = previousVerifier;
  });

  it("marks a completed LLM review as completed even when it found nothing", async () => {
    generateObject.mockResolvedValueOnce({
      object: { blocking: [], quality: [] },
      usage: { inputTokens: 1, outputTokens: 1 },
    });

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });

    expect(result.llmAvailability).toBe("completed");
    expect(result.blocking).toEqual([]);
  });

  // FOTO F1: whoever calls, the verifier gets one line per binary file, never its bytes.
  it("shows the verifier a binary file as one line", async () => {
    generateObject.mockResolvedValueOnce({ object: { blocking: [], quality: [] }, usage: {} });
    const project = `${CLEAN_PAGE}\n\n${serializeCodeProject([
      { path: "public/bilder/foto-1.webp", language: "binary", content: `base64:${"UklGRmhlcm8".repeat(500)}` },
    ])}`;
    await runVerifierPass(project, { resolvedTier: "pro" });
    const prompt = String(generateObject.mock.calls[0]?.[0].prompt);
    expect(prompt).not.toContain("UklGR");
    expect(prompt).toContain("[binary file public/bilder/foto-1.webp: webp, 4125 bytes; left out here and kept as it is]");
    expect(prompt).toContain("<h1>Hej</h1>");
  });

  it("sends Kajateljéns ordered phone and email to the verifier, while retaining real contact errors", async () => {
    const order = "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org. Behåll rubriken Kontakt. Behåll arkivfilmen, 3D-scenen, huvudrubriken ”Sommarkväll vid kajen” och hela sidan /kontakt precis som de är. Ändra inget annat.";
    const section = '<section id="kontakt"><h2>Kontakt</h2><p>Telefon: <a href="tel:+12025550147">+1 202 555 0147</a></p><p>Mejl: <a href="mailto:atelje@example.org">atelje@example.org</a></p></section>';
    const project = serializeCodeProject([{
      path: "app/page.jsx", language: "jsx",
      content: `export default function Page() { return ${section}; }`,
    }]);
    const opts = { resolvedTier: "pro", protectedContacts: requiredContactLiterals(order) } as const;
    expect(opts.protectedContacts).toEqual(["atelje@example.org", "+1 202 555 0147"]);
    generateObject.mockResolvedValueOnce({ object: { blocking: [], quality: [] }, usage: {} });

    expect((await runVerifierPass(project, opts)).blocking).toEqual([]);
    const prompt = String(generateObject.mock.calls[0]?.[0].prompt);
    expect(prompt).toContain(JSON.stringify(opts.protectedContacts));
    expect(prompt).toContain("solely because its domain or number looks fictional, reserved, or like an example");
    expect(prompt).toContain("Still report a missing contact, dead link, or link whose destination differs");
    expect(prompt).toContain('href="tel:+12025550147"');

    const wrongDestination = { id: "phone-link-mismatch", detail: "app/page.jsx: the phone link dials another number." };
    const unrelatedFinding = { id: "unrequested-phone", detail: "app/page.jsx: the added support number is a placeholder." };
    const withExtraContact = project.replace("</section>", '<p><a href="tel:+12025550180">Support +1 202 555 0180</a></p></section>');
    const broken = withExtraContact.replace("+12025550147", "+12025550199");
    generateObject.mockResolvedValueOnce({
      object: { blocking: [wrongDestination], quality: [unrelatedFinding] }, usage: {},
    });
    const result = await runVerifierPass(broken, opts);
    expect(result.blocking).toContainEqual(wrongDestination);
    expect(result.quality).toContainEqual(unrelatedFinding);
    expect(String(generateObject.mock.calls[1]?.[0].prompt)).toContain('href="tel:+12025550199"');

    generateObject.mockResolvedValueOnce({
      object: { blocking: [], quality: [unrelatedFinding] }, usage: {},
    });
    const noContactOrder = await runVerifierPass(withExtraContact, {
      resolvedTier: "pro",
      protectedContacts: requiredContactLiterals("Ändra bara hur rubriken ser ut."),
    });
    expect(noContactOrder.quality).toContainEqual(unrelatedFinding);
    expect(String(generateObject.mock.calls[2]?.[0].prompt)).not.toContain("requested by the customer");
  });

  it("H09: adds an advisory finding for a contact detail no confirmed source supplied", async () => {
    const project = pageProject(
      'export default function Page() { return <footer><a href="mailto:info@eriksbygg.se">info@eriksbygg.se</a></footer>; }',
    );
    generateObject.mockResolvedValue({ object: { blocking: [], quality: [] }, usage: {} });

    const advised = await runVerifierPass(project, {
      resolvedTier: "pro",
      confirmedContactSources: ["Eriks Bygg, snickare i Uppsala"],
    });
    expect(advised.blocking).toEqual([]);
    expect(advised.quality).toEqual([
      expect.objectContaining({ id: "unconfirmed-contact-fact", detail: expect.stringContaining("info@eriksbygg.se") }),
    ]);

    const ordered = await runVerifierPass(project, {
      resolvedTier: "pro",
      confirmedContactSources: ["Eriks Bygg i Uppsala, mejla info@eriksbygg.se"],
    });
    expect(ordered.quality).toEqual([]);
    // Without customer context there is nothing to compare against.
    expect((await runVerifierPass(project, { resolvedTier: "pro" })).quality).toEqual([]);
  });

  it("carries a telephone role stated after the literal into the real verifier request", async () => {
    const protectedContacts = requiredContactLiterals("Använd +1 202 555 0147 som klickbart telefonnummer på kontaktsidan.");
    generateObject.mockResolvedValueOnce({ object: { blocking: [], quality: [] }, usage: {} });

    await runVerifierPass(CLEAN_PAGE, { resolvedTier: "max", protectedContacts });

    expect(protectedContacts).toEqual(["+1 202 555 0147"]);
    expect(String(generateObject.mock.calls[0]?.[0].prompt)).toContain(JSON.stringify(protectedContacts));
  });

  it.each([
    { stage: "design", toaster: "vendored", files: APP_TOASTER_FILES },
    { stage: "design", toaster: "direct", files: [APP_DIRECT_TOASTER] },
    { stage: "integrations", toaster: "vendored", files: APP_TOASTER_FILES },
  ])(
    "replays misleading delivery findings in $stage with $toaster Toaster and reports unresolved findings",
    async ({ stage, files }) => {
      generateObject.mockResolvedValueOnce({
        object: { blocking: [DEMO_DELIVERY, BROKEN_DELIVERY], quality: [BROKEN_CTA] },
        usage: { inputTokens: 120, outputTokens: 80 },
      });

      const project = `${FORMS_PAGE}\n\n${serializeCodeProject(files)}`;
      const result = await runVerifierPass(project, { resolvedTier: "pro", stage });
      const receipt = buildTurnSummary({
        generationMode: "init",
        files: parseCodeProject(project).files,
        unresolvedFindings: result.blocking,
      });

      expect(result.llmAvailability).toBe("completed");
      expect(result.quality).toEqual([]);
      expect(result.blocking).toContainEqual(BROKEN_DELIVERY);
      expect(result.blocking).toContainEqual(BROKEN_CTA);
      expect(receipt).toContain(BROKEN_DELIVERY.detail);
      expect(receipt).toContain(BROKEN_CTA.detail);
      if (stage === "design") {
        expect(result.blocking).toEqual([BROKEN_DELIVERY, BROKEN_CTA]);
        expect(receipt).not.toContain(DEMO_DELIVERY.detail);
        expect(generateObject).toHaveBeenCalledWith(expect.objectContaining({
          prompt: expect.stringContaining("Verified local demo confirmation at app/page.tsx:12:9."),
        }));
      } else {
        expect(result.blocking).toEqual([DEMO_DELIVERY, BROKEN_DELIVERY, BROKEN_CTA]);
        expect(receipt).toContain(DEMO_DELIVERY.detail);
      }
    },
  );

  it.each([
    ["extra network request", FORMS_PAGE
      .replace("const confirmDemo = (", "const confirmDemo = async (")
      .replace('toast.success("Bokningen mottagen (demo)");', 'toast.success("Bokningen mottagen (demo)"); await fetch("/saknas");')],
    ["side effect in toast arguments", FORMS_PAGE.replace(
      'toast.success("Bokningen mottagen (demo)");', 'toast.success("Bokningen mottagen (demo)", fetch("/saknas"));',
    )],
    ["shadowed toast", FORMS_PAGE.replace(
      "function Page()", "function Page({ toast }: { toast: { success: (message: string) => void } })",
    )],
    ["unbound toast", FORMS_PAGE.replace('import { toast } from "sonner";', "// No toast import")],
    ["type-only toast", FORMS_PAGE.replace('import { toast } from "sonner";', 'import type { toast } from "sonner";')],
    ["server component", FORMS_PAGE.replace('"use client";', '"use strict";')],
  ])("retains the delivery finding for a marked form with %s", async (_label, project) => {
    generateObject.mockResolvedValueOnce({
      object: { blocking: [DEMO_DELIVERY], quality: [] },
      usage: { inputTokens: 120, outputTokens: 80 },
    });

    const completeProject = `${project}\n\n${serializeCodeProject(APP_TOASTER_FILES)}`;
    const result = await runVerifierPass(completeProject, { resolvedTier: "pro", stage: "design" });

    expect(result.llmAvailability).toBe("completed");
    expect(result.blocking).toContainEqual(DEMO_DELIVERY);
    expect(generateObject).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.not.stringContaining("Verified local demo confirmation"),
    }));
  });

  it.each([
    {
      name: "an imported Pages route without Toaster in _app",
      page: FORMS_PAGE.replace('file="app/page.tsx"', 'file="src/pages/index.tsx"'),
      files: [PAGES_APP],
      detail: DEMO_DELIVERY.detail.replace("app/page.tsx", "src/pages/index.tsx"),
    },
    {
      name: "an App Router root with Toaster only behind a false conditional",
      page: FORMS_PAGE,
      files: [{ ...APP_DIRECT_TOASTER, content: APP_DIRECT_TOASTER.content.replace("<Toaster />", "{false && <Toaster />}") }],
      detail: DEMO_DELIVERY.detail,
    },
    {
      name: "an App Router root with a custom no-op Sonner wrapper",
      page: FORMS_PAGE,
      files: APP_TOASTER_FILES.map((file) => file.path === "components/ui/sonner.tsx"
        ? { ...file, content: "export function Toaster() { return null; }" }
        : file),
      detail: DEMO_DELIVERY.detail,
    },
  ])("retains the reported delivery failure for $name", async ({ page, files, detail }) => {
    const finding = { ...DEMO_DELIVERY, detail };
    generateObject.mockResolvedValueOnce({ object: { blocking: [finding], quality: [] } });

    const result = await runVerifierPass(`${page}\n\n${serializeCodeProject(files)}`, {
      resolvedTier: "pro",
      stage: "design",
    });

    expect(result.llmAvailability).toBe("completed");
    expect(result.blocking).toContainEqual(finding);
    expect(generateObject).toHaveBeenCalledWith(expect.objectContaining({
      prompt: expect.not.stringContaining("Verified local demo confirmation"),
    }));
  });

  it("does not treat a provider/timeout failure as a clean LLM review", async () => {
    generateObject.mockRejectedValueOnce(new Error("timeout / provider error"));

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });

    expect(result.llmAvailability).toBe("unavailable");
    expect(result.blocking).toEqual([]);
    expect(result.quality).toEqual([]);
  });

  it("aliases gpt-5.3-codex, clamps none to low, and logs gpt-6.2-sol", async () => {
    phaseRoutingOverride.modelId = "gpt-5.3-codex";
    phaseRoutingOverride.thinking = false;
    phaseRoutingOverride.reasoningEffort = "none";
    // Fast for the verifier only on a Vercel deployment (owner decision 2026-12-11).
    vi.stubEnv("VERCEL_ENV", "production");
    generateObject.mockResolvedValueOnce({
      object: { blocking: [], quality: [] },
      usage: { inputTokens: 2, outputTokens: 3 },
    });

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });
    vi.unstubAllEnvs();

    expect(result.llmAvailability).toBe("completed");
    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        // Fast for the verifier (manifest serviceTier, owner decision 2026-12-10).
        providerOptions: { openai: { reasoningEffort: "low", serviceTier: "priority" } },
      }),
    );
    expect(recordLlmUsage).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "verifier", model: "gpt-6.2-sol" }),
    );
  });

  it("skips the LLM review when the verifier kill-switch is off", async () => {
    process.env.SAJTMASKIN_VERIFIER_PASS = "0";

    const result = await runVerifierPass(CLEAN_PAGE, { resolvedTier: "pro" });

    expect(result.llmAvailability).toBe("skipped");
    expect(generateObject).not.toHaveBeenCalled();
  });
});
