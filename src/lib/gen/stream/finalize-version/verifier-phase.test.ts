import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Focused suite for the deterministic import pre-fix in `runVerifierPhase`
 * `undefined-jsx-symbol` AND LLM `missing-imports-runtime` findings
 * for KNOWN imports (Link → next/link, toast → sonner, FormEvent → react
 * type, z → zod, Button/Badge → shadcn) must be resolved mechanically via
 * `runDeterministicImportRepair` BEFORE the LLM repair gate, so a
 * skipWarmTsc F2-init (and a slow/timed-out LLM call) can never leave
 * trivially fixable missing imports blocking the version.
 *
 * `runVerifierPass` is mocked (no LLM); the parse/scan/repair helpers are
 * the real implementations.
 */

const runVerifierPass = vi.hoisted(() => vi.fn());
const runLlmRepairGate = vi.hoisted(() => vi.fn());
const appendErrorLogEvent = vi.hoisted(() => vi.fn());
const devLogAppend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/gen/verify/verifier-pass", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/gen/verify/verifier-pass")>();
  return {
    ...actual,
    runVerifierPass,
  };
});

vi.mock("@/lib/gen/autofix/llm-repair-gate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/gen/autofix/llm-repair-gate")>();
  return {
    ...actual,
    runLlmRepairGate,
  };
});

vi.mock("@/lib/logging/error-log-rag", () => ({
  appendErrorLogEvent,
}));

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend,
}));

import { runVerifierPhase } from "./verifier-phase";
import { resolveVerifierRerunTimeoutMs } from "./types";
import { checkUndefinedJsxSymbols } from "@/lib/gen/verify/verifier-pass";
import { resolvePostGenerationVerifierConfig } from "@/lib/gen/verify/post-generation-config";
import { parseCodeProject, serializeCodeProject } from "@/lib/gen/parser";
import { applyBaselinePackageJsonMerge } from "@/lib/gen/export/project-scaffold";
import { classifyVerifierFindingSeverity } from "@/lib/gen/preview/should-start-preview";

function fencedFile(path: string, code: string): string {
  return `\`\`\`tsx file="${path}"\n${code}\n\`\`\``;
}

const PAGE_WITHOUT_IMPORTS = fencedFile(
  "app/page.tsx",
  `export default function Page() {
  return (
    <main>
      <Link href="/tjanster">Tjänster</Link>
      <Button variant="default">Boka</Button>
      <Badge variant="outline">Ny</Badge>
    </main>
  );
}`,
);

function undefinedJsxFinding(file: string, symbol: string) {
  return {
    id: "undefined-jsx-symbol",
    detail: `${file}: \`<${symbol} />\` is used but \`${symbol}\` is neither imported nor declared in this file. Either import it from the correct package or replace it with a supported element.`,
  };
}

function baseParams(contentForVersion: string) {
  return {
    enabled: true,
    reason: "test",
    chatId: "chat_test",
    model: "gpt-5.5",
    verifierTier: "max" as const,
    resolvedScaffold: null,
    repairPassIndex: 0,
    contentForVersion,
    prepareCandidate: vi.fn(async (content: string) => ({ content, preflightRegressed: false, accept: () => content })),
    runAutoFix: vi.fn(async (content: string) => ({
      fixedContent: content,
      fixes: [],
      warnings: [],
      dependencies: {},
    })),
  };
}

describe("runVerifierPhase deterministic import pre-fix", () => {
  beforeEach(() => {
    runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  it.each(["unavailable", "throw"] as const)("does not mark a catalog repair verified when confirmation is %s", async (failure) => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [undefinedJsxFinding("app/page.tsx", "Link")], quality: [], llmAvailability: "completed",
    });
    if (failure === "throw") runVerifierPass.mockRejectedValueOnce(new Error("offline confirmation failed"));
    else runVerifierPass.mockResolvedValueOnce({ blocking: [], quality: [], llmAvailability: "unavailable" });
    const input = baseParams(PAGE_WITHOUT_IMPORTS);
    const result = await runVerifierPhase(input);
    expect(input.prepareCandidate).toHaveBeenCalledWith(expect.stringContaining('import Link from "next/link"'), "mechanical");
    expect(runVerifierPass).toHaveBeenCalledTimes(2);
    expect(String(runVerifierPass.mock.calls[1]?.[0])).toBe(result.contentForVersion);
    expect(result.verifierBlockingFindings).toEqual([expect.objectContaining({ id: "verifier-llm-unavailable" })]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("resolves known missing imports (Link/Button/Badge) without the LLM gate", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        undefinedJsxFinding("app/page.tsx", "Link"),
        undefinedJsxFinding("app/page.tsx", "Button"),
        undefinedJsxFinding("app/page.tsx", "Badge"),
      ],
      quality: [],
    });

    const result = await runVerifierPhase(baseParams(PAGE_WITHOUT_IMPORTS));

    expect(result.contentForVersion).toContain('import Link from "next/link"');
    expect(result.contentForVersion).toContain(
      'import { Button } from "@/components/ui/button"',
    );
    expect(result.contentForVersion).toContain(
      'import { Badge } from "@/components/ui/badge"',
    );
    // All blockers resolved deterministically → nothing left for the LLM.
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
    // RAG rows record the deterministic fix as "fixed".
    expect(appendErrorLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        fixer: "deterministic-import-repair",
        result: "fixed",
        fault: "undefined-jsx-symbol",
      }),
    );
    expect(appendErrorLogEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ result: "still-failing" }),
    );
  });

  it("emits verifier done only after the confirmation pass, with that pass's blocking count", async () => {
    const confirmed = {
      id: "navigation-placeholder-actions",
      detail: "app/page.tsx: hero CTA href is empty",
    };
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [undefinedJsxFinding("app/page.tsx", "Link")],
        quality: [{ id: "duplicate_alt", detail: "repeated" }],
        llmAvailability: "completed",
      })
      .mockImplementationOnce(async () => {
        expect(progressEvents.some((event) => event.data.phase === "done")).toBe(false);
        return { blocking: [confirmed], quality: [], llmAvailability: "completed" };
      });
    const result = await runVerifierPhase({
      ...baseParams(PAGE_WITHOUT_IMPORTS),
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });
    expect(runVerifierPass).toHaveBeenCalledTimes(2);
    expect(result.verifierBlockingFindings).toEqual([confirmed]);
    expect(progressEvents.filter((event) => event.data.phase === "done")).toEqual([
      expect.objectContaining({
        step: "verifier",
        data: expect.objectContaining({ phase: "done", blockingCount: 1, qualityCount: 1 }),
      }),
    ]);
    expect(progressEvents.at(-1)?.data.phase).toBe("done");
  });

  it("routes only the residue to the LLM gate when some findings are not import-solvable", async () => {
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [
          undefinedJsxFinding("app/page.tsx", "Link"),
          {
            id: "navigation-placeholder-actions",
            detail: "app/page.tsx: hero CTA href is empty",
          },
        ],
        quality: [],
      })
      // Post-LLM confirmation rerun.
      .mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE_WITHOUT_IMPORTS,
        fixedFiles: ["app/page.tsx"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    await runVerifierPhase(baseParams(PAGE_WITHOUT_IMPORTS));

    expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
    const gateArgs = runLlmRepairGate.mock.calls[0][0];
    // The Link finding was already fixed deterministically — only the
    // placeholder finding reaches the LLM.
    expect(gateArgs.errors).toHaveLength(1);
    expect(gateArgs.errors[0]).toContain("navigation-placeholder-actions");
    // And the deterministically fixed import is present in the gate input.
    expect(gateArgs.content).toContain('import Link from "next/link"');
  });

  it("leaves ambiguous names (shadcn∩lucide) for the LLM gate", async () => {
    const page = fencedFile(
      "app/page.tsx",
      `export default function Page() {
  return <Calendar />;
}`,
    );
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [undefinedJsxFinding("app/page.tsx", "Calendar")],
        quality: [],
      })
      .mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: page,
        fixedFiles: [],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    const result = await runVerifierPhase(baseParams(page));

    // A bare `<Calendar />` cannot be disambiguated deterministically
    // (shadcn component vs lucide glyph) — it must stay a blocking finding
    // and reach the LLM gate untouched.
    expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({ id: "undefined-jsx-symbol" }),
    ]);
    expect(result.contentForVersion).toBe(page);
  });

  it("prod cc10e7de contact-form: a valid FormEvent<HTMLFormElement> type annotation never blocks (full normalize+verifier path)", async () => {
    // Failing-test for M#jsx1: this is the REAL prod file shape (minimized
    // from version 4a29c7b4's components/contact-form.tsx). There is no JSX
    // misuse — only the type-generic annotation. Before the scanner fix the
    // deterministic verifier scan flagged `<HTMLFormElement>` inside the
    // generic as `undefined-jsx-symbol`; the dom pre-fix correctly no-ops
    // (nothing to rewrite), the import pre-fix correctly refuses the
    // DOM-variant, and the finding reached the LLM gate as an unfixable
    // blocker — failing v1, v5 and v8 in prod. The mocked `runVerifierPass`
    // delegates to the REAL deterministic scan so this exercises the whole
    // dom-prefix → scan → import-prefix chain on real content.
    const prodContactForm = fencedFile(
      "components/contact-form.tsx",
      `"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function ContactForm() {
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    if (!formData.get("name")) {
      toast.error("Fyll i namn.");
      return;
    }
    setIsSubmitting(true);
  }

  return (
    <form className="grid gap-5" onSubmit={handleSubmit}>
      <Button type="submit" disabled={isSubmitting}>
        Skicka
      </Button>
    </form>
  );
}`,
    );
    runVerifierPass.mockImplementation(async (content: string) => ({
      blocking: checkUndefinedJsxSymbols(parseCodeProject(content).files),
      quality: [],
    }));

    const result = await runVerifierPhase(baseParams(prodContactForm));

    expect(result.verifierBlockingFindings).toEqual([]);
    expect(result.contentForVersion).toBe(prodContactForm);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("real DOM-interface JSX misuse is rewritten by the dom pre-fix BEFORE the verifier scan", async () => {
    const brokenForm = fencedFile(
      "components/contact-form.tsx",
      `export function ContactForm() {
  return (
    <HTMLFormElement onSubmit={() => {}}>
      <input name="email" />
    </HTMLFormElement>
  );
}`,
    );
    runVerifierPass.mockImplementation(async (content: string) => ({
      blocking: checkUndefinedJsxSymbols(parseCodeProject(content).files),
      quality: [],
    }));

    const result = await runVerifierPhase(baseParams(brokenForm));

    // The deterministic dom pre-fix rewrote the tag, so the (real) scan on the
    // fixed content finds nothing and no blocker survives to the LLM gate.
    expect(result.contentForVersion).toContain("<form onSubmit=");
    expect(result.contentForVersion).not.toContain("<HTMLFormElement");
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("ignores DOM-interface undefined-jsx details (owned by dom-builtin-jsx-fixer)", async () => {
    // The DOM-interface wording never matches the import parser — and the
    // dom pre-fix already rewrote the tag before the verifier ran. A stale
    // DOM-style finding must not trigger the import repair.
    const page = fencedFile(
      "app/kontakt/page.tsx",
      `export default function Page() {
  return <form>ok</form>;
}`,
    );
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [
          {
            id: "undefined-jsx-symbol",
            detail:
              "app/kontakt/page.tsx: `<HTMLFormElement />` is a DOM interface type, not a JSX component. Replace it with the lowercase HTML tag `<form>` and keep the same props/children. Do NOT import a library or introduce a new component to satisfy `HTMLFormElement`.",
          },
        ],
        quality: [],
      })
      .mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: page,
        fixedFiles: [],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    const result = await runVerifierPhase(baseParams(page));

    expect(result.contentForVersion).toBe(page);
    expect(devLogAppend).not.toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({ type: "verifier-pass.deterministic-import-fix" }),
    );
  });

  // Prod 2026-08-13 Offertlyftet chat 759ad7e2 init v1: F2-verifier emitted
  // `missing-imports-runtime` for toast/z/FormEvent. The known-import catalog
  // already maps those names, but the verifier-phase pre-fix only translated
  // `undefined-jsx-symbol` findings — so F2-init (skipWarmTsc) never reached
  // the catalog and the version failed.
  it("resolves missing-imports-runtime toast/z/FormEvent via the known-import catalog without the LLM gate", async () => {
    const content = [
      fencedFile(
        "app/page.tsx",
        `"use client";

export default function Page() {
  return <button onClick={() => toast.success("Saved")}>Save</button>;
}`,
      ),
      fencedFile(
        "app/dashboard/page.tsx",
        `"use client";

const schema = z.object({ email: z.string().email() });

export default function DashboardPage() {
  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
  }
  return <form onSubmit={handleSubmit}>{schema ? "ok" : null}</form>;
}`,
      ),
    ].join("\n\n");

    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "missing-imports-runtime",
          detail: "app/page.tsx: uses `toast` but does not import it.",
        },
        {
          id: "missing-imports-runtime",
          detail: "app/dashboard/page.tsx: uses `z` but does not import it.",
        },
        {
          id: "missing-imports-runtime",
          detail: "app/dashboard/page.tsx: uses `FormEvent` but does not import it.",
        },
      ],
      quality: [],
    });

    const result = await runVerifierPhase({
      ...baseParams(content),
      buildSpec: { stage: "design" } as never,
    });

    expect(result.contentForVersion).toContain('import { toast } from "sonner"');
    expect(result.contentForVersion).toContain('import type { FormEvent } from "react"');
    expect(result.contentForVersion).toContain('import { z } from "zod"');
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  // Bugbot HIGH on this diff: a compound finding that mixes a catalog name
  // (toast) with an unresolvable one (FooBarBaz) never got any finding
  // dropped, so the old `staleCheck.dropped.length > 0` gate threw away the
  // correct sonner import. Partial repair must land; the finding stays.
  // Review P1a: a stale missing-imports-runtime finding must not inject
  // sonner when `toast` is already bound from another module. The catalog's
  // already-imported guard + per-file receipt + stale-drop are the nets.
  it("does not inject sonner toast when the file already imports toast from another module", async () => {
    const page = fencedFile(
      "app/page.tsx",
      `"use client";

import { toast } from "react-hot-toast";

export default function Page() {
  return <button onClick={() => toast.success("Saved")}>Save</button>;
}`,
    );
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [
          {
            id: "missing-imports-runtime",
            detail: "app/page.tsx: uses `toast` but does not import it.",
          },
        ],
        quality: [],
      })
      .mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: page,
        fixedFiles: [],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    const result = await runVerifierPhase(baseParams(page));

    expect(result.contentForVersion).toContain('import { toast } from "react-hot-toast"');
    expect(result.contentForVersion).not.toContain("sonner");
    expect(result.contentForVersion.match(/import\s*\{[^}]*\btoast\b/g)).toHaveLength(1);
  });

  it("keeps a mixed finding as blocker but lands the partial catalog import", async () => {
    const page = fencedFile(
      "app/page.tsx",
      `"use client";

export default function Page() {
  return (
    <div>
      <button onClick={() => toast.success("Saved")}>Save</button>
      {FooBarBaz}
    </div>
  );
}`,
    );
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [
          {
            id: "missing-imports-runtime",
            detail:
              "app/page.tsx: uses `toast` but does not import it, and uses `FooBarBaz` but does not import it.",
          },
        ],
        quality: [],
      })
      .mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: page,
        fixedFiles: [],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    const result = await runVerifierPhase(baseParams(page));

    expect(result.contentForVersion).toContain('import { toast } from "sonner"');
    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({
        id: "missing-imports-runtime",
        detail: expect.stringContaining("FooBarBaz"),
      }),
    ]);
    expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
  });

  it("keeps an unknown missing-imports-runtime name as a blocker (FooBarBaz)", async () => {
    const page = fencedFile(
      "app/page.tsx",
      `export default function Page() {
  return <div>{FooBarBaz}</div>;
}`,
    );
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [
          {
            id: "missing-imports-runtime",
            detail: "app/page.tsx: uses `FooBarBaz` but does not import it.",
          },
        ],
        quality: [],
      })
      .mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: page,
        fixedFiles: [],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    const result = await runVerifierPhase(baseParams(page));

    expect(result.contentForVersion).toBe(page);
    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({
        id: "missing-imports-runtime",
        detail: expect.stringContaining("FooBarBaz"),
      }),
    ]);
    expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
  });

  it("does not reintroduce a tier-3 SDK import in F2 from missing-imports-runtime", async () => {
    const route = fencedFile(
      "app/api/contact/route.ts",
      `export async function POST() {
  const resend = new Resend(process.env.RESEND_API_KEY!);
  return Response.json({ ok: Boolean(resend) });
}`,
    );
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "missing-imports-runtime",
          detail:
            'app/api/contact/route.ts: uses `Resend` but does not import Resend from "resend".',
        },
      ],
      quality: [],
    });

    const result = await runVerifierPhase({
      ...baseParams(route),
      buildSpec: { stage: "design" } as never,
    });

    expect(result.contentForVersion).not.toContain('from "resend"');
    expect(result.contentForVersion).toBe(route);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });
});

describe("runVerifierPhase verifier-fixer RAG honesty (prod incident 2026-07-09)", () => {
  beforeEach(() => {
    runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  // Import-collision-shaped findings that DON'T match the undefined-jsx-symbol
  // parser, so the deterministic pre-fix skips them and they reach the LLM gate.
  const PAGE = fencedFile(
    "app/api/assistant/route.ts",
    `export async function POST() {
  return new Response("ok");
}`,
  );
  const collisionFinding = (n: number) => ({
    id: "import-name-collision",
    detail: `app/api/assistant/route.ts collision #${n}: Uint8Array imported from @/components/uint8-array but used as the global.`,
  });

  it("partial fix (2→1) → still-failing + honest reduced-count lesson, residual blocker kept", async () => {
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [collisionFinding(1), collisionFinding(2)],
        quality: [],
      })
      // Re-run after the fix: one blocker cleared, one remains.
      .mockResolvedValueOnce({
        blocking: [collisionFinding(1)],
        quality: [],
      });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/api/assistant/route.ts"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    const result = await runVerifierPhase({
      ...baseParams(PAGE),
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    // Residual blocker survives and feeds downstream gating.
    expect(result.verifierBlockingFindings).toHaveLength(1);
    // The verifier-fixer RAG rows are honest AND logged per RESIDUAL finding
    // (the rerun set) — the cleared finding #2 gets no still-failing row.
    const fixerRows = appendErrorLogEvent.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .filter((row) => row.subphase === "verifier-fixer");
    expect(fixerRows).toHaveLength(1);
    expect(fixerRows[0]).toMatchObject({
      result: "still-failing",
      faultText: collisionFinding(1).detail,
      fixText: "verifier-fixer reduced blocking findings from 2 to 1 but did not clear them",
    });
    // It must NOT claim a clean rewrite while a blocker remains.
    expect(appendErrorLogEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({
        subphase: "verifier-fixer",
        result: "fixed",
      }),
    );
    // SSE honesty: the progress event says fix-partial, never "fixed".
    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({
        phase: "fix-partial",
        findingsBefore: 2,
        findingsAfter: 1,
        severity: "blocking",
      }),
    });
    expect(progressEvents).not.toContainEqual({
      step: "verifier",
      data: expect.objectContaining({ phase: "fixed" }),
    });
  });

  it("C1: provider-failed confirmation rerun does not mark an LLM-only blocker as fixed", async () => {
    const llmOnlyBlocker = {
      id: "navigation-placeholder-actions",
      detail: "app/page.tsx Button label='Boka demo' has empty href",
    };
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [llmOnlyBlocker],
        quality: [],
        llmAvailability: "completed",
      })
      // Rerun: provider/timeout — only deterministic findings (none) come back.
      .mockResolvedValueOnce({
        blocking: [],
        quality: [],
        llmAvailability: "unavailable",
      });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/page.tsx"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    const result = await runVerifierPhase({
      ...baseParams(PAGE),
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({ id: "navigation-placeholder-actions" }),
    ]);
    expect(appendErrorLogEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({
        subphase: "verifier-fixer",
        result: "fixed",
      }),
    );
    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({ phase: "fix-failed", fixerImproved: false }),
    });
    expect(progressEvents).not.toContainEqual({
      step: "verifier",
      data: expect.objectContaining({ phase: "fixed" }),
    });
    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({ type: "verifier_rerun_after_fix.unavailable" }),
    );
  });

  it("rerun rejects (throws) → no verifier-fixer RAG row, original blockers kept, fix-failed SSE", async () => {
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [collisionFinding(1)],
        quality: [],
      })
      // Confirmation rerun crashes — the fix is UNVERIFIED, never "fixed".
      .mockRejectedValueOnce(new Error("rerun aborted"));
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/api/assistant/route.ts"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    const result = await runVerifierPhase({
      ...baseParams(PAGE),
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    // Original blocker kept — the version stays verifier-blocked.
    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({ id: "import-name-collision" }),
    ]);
    // No verifier-fixer RAG row at all (neither "fixed" nor "still-failing").
    expect(appendErrorLogEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ subphase: "verifier-fixer" }),
    );
    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({ phase: "fix-failed", severity: "blocking" }),
    });
  });

  it("F2 advisory finding + fix-failed → severity advisory (status, not a gate)", async () => {
    const advisoryFinding = {
      id: "navigation-placeholder-actions",
      detail: "footer links go nowhere",
    };
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [advisoryFinding],
        quality: [],
      })
      .mockResolvedValueOnce({
        blocking: [advisoryFinding],
        quality: [],
      });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/api/assistant/route.ts"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    await runVerifierPhase({
      ...baseParams(PAGE),
      buildSpec: { stage: "design" } as never,
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({ phase: "fix-failed", severity: "advisory" }),
    });
  });

  it("repair-gate rejection emits terminal fix-failed and keeps the blocking finding", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [collisionFinding(1)],
      quality: [],
    });
    runLlmRepairGate.mockRejectedValueOnce(new Error("repair gate unavailable"));
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    const result = await runVerifierPhase({
      ...baseParams(PAGE),
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    expect(result.verifierBlockingFindings).toEqual([collisionFinding(1)]);
    const verifierPhases = progressEvents
      .filter(({ step }) => step === "verifier")
      .map(({ data }) => data.phase);
    expect(verifierPhases).toContain("fixing");
    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({
        phase: "fix-failed",
        durationMs: expect.any(Number),
        findingsBefore: 1,
        findingsAfter: 1,
        fixerImproved: false,
        severity: "blocking",
      }),
    });
    expect(verifierPhases).toContain("fix-failed");
    expect(verifierPhases.at(-1)).toBe("done");
    expect(progressEvents.filter((event) => event.data.phase === "done")).toEqual([
      expect.objectContaining({ step: "verifier", data: expect.objectContaining({ phase: "done", blockingCount: 1 }) }),
    ]);
    expect(verifierPhases).not.toContain("fixed");
    expect(verifierPhases).not.toContain("fix-partial");
    expect(verifierPhases).not.toContain("error");
  });

  it("F2 auto-fix rejection emits advisory fix-failed and keeps the residual finding", async () => {
    const advisoryFinding = {
      id: "navigation-placeholder-actions",
      detail: "footer links go nowhere",
    };
    runVerifierPass.mockResolvedValueOnce({
      blocking: [advisoryFinding],
      quality: [],
    });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/api/assistant/route.ts"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    const result = await runVerifierPhase({
      ...baseParams(PAGE),
      buildSpec: { stage: "design" } as never,
      runAutoFix: vi.fn().mockRejectedValueOnce(new Error("auto-fix unavailable")),
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    expect(result.verifierBlockingFindings).toEqual([advisoryFinding]);
    const verifierPhases = progressEvents
      .filter(({ step }) => step === "verifier")
      .map(({ data }) => data.phase);
    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({
        phase: "fix-failed",
        findingsBefore: 1,
        findingsAfter: 1,
        fixerImproved: false,
        severity: "advisory",
      }),
    });
    expect(verifierPhases).toContain("fix-failed");
    expect(verifierPhases.at(-1)).toBe("done");
    expect(progressEvents.filter((event) => event.data.phase === "done")).toEqual([
      expect.objectContaining({ step: "verifier", data: expect.objectContaining({ phase: "done", blockingCount: 1 }) }),
    ]);
    expect(verifierPhases).not.toContain("fixed");
    expect(verifierPhases).not.toContain("fix-partial");
    expect(verifierPhases).not.toContain("error");
  });

  it("full clear (1→0) → fixed + the rewrite lesson", async () => {
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [collisionFinding(1)],
        quality: [],
      })
      .mockResolvedValueOnce({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/api/assistant/route.ts"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    const result = await runVerifierPhase(baseParams(PAGE));

    expect(result.verifierBlockingFindings).toEqual([]);
    expect(appendErrorLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        subphase: "verifier-fixer",
        result: "fixed",
        fixText: "verifier-fixer rewrote the offending file(s)",
      }),
    );
  });

  // Prod chat 92c84c88 (2026-11-26..30): the finding cites a second file only
  // as context. The fixer repaired the header and — as its prompt tells it —
  // returned only that file. The gate reported `partial`, the phase required
  // `success`, and the repair was dropped untested in 13 versions out of 13.
  const HEADER = fencedFile(
    "components/site-header.tsx",
    `export function SiteHeader() {
  return <header><NavigatorButton /></header>;
}`,
  );
  const HEADER_FIXED = fencedFile(
    "components/site-header.tsx",
    `export function SiteHeader() {
  return <header><NavigatorButton>Business Navigator</NavigatorButton></header>;
}`,
  );
  const missingChildrenFinding = {
    id: "missing-required-prop",
    detail:
      "components/site-header.tsx: <NavigatorButton /> omits the required `children` prop declared in components/business-navigator.tsx.",
  };

  it("uses a repair that leaves out a file the finding only cites, and lets the rerun judge it", async () => {
    runVerifierPass
      .mockResolvedValueOnce({ blocking: [missingChildrenFinding], quality: [] })
      .mockResolvedValueOnce({ blocking: [], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: HEADER_FIXED,
        fixedFiles: ["components/site-header.tsx"],
        missingFiles: ["components/business-navigator.tsx"],
        incompleteFiles: [],
        partial: true,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const input = baseParams(HEADER);
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    const result = await runVerifierPhase({
      ...input,
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    expect(runLlmRepairGate.mock.calls[0][0].requiredFiles).toEqual([
      "components/site-header.tsx",
      "components/business-navigator.tsx",
    ]);
    expect(input.prepareCandidate).toHaveBeenCalledWith(HEADER_FIXED, "llm");
    expect(runVerifierPass).toHaveBeenCalledTimes(2);
    expect(result.contentForVersion).toBe(HEADER_FIXED);
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({ phase: "fixed", findingsBefore: 1, findingsAfter: 0 }),
    });
  });

  it("does not use a repair whose returned files were truncated", async () => {
    runVerifierPass.mockResolvedValueOnce({ blocking: [missingChildrenFinding], quality: [] });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: HEADER,
        fixedFiles: [],
        missingFiles: ["components/site-header.tsx", "components/business-navigator.tsx"],
        incompleteFiles: [{ path: "components/site-header.tsx", reason: "unbalanced_delimiters" }],
        partial: true,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const input = baseParams(HEADER);

    const result = await runVerifierPhase(input);

    expect(input.prepareCandidate).not.toHaveBeenCalled();
    expect(runVerifierPass).toHaveBeenCalledTimes(1);
    expect(result.contentForVersion).toBe(HEADER);
    expect(result.verifierBlockingFindings).toEqual([missingChildrenFinding]);
  });
});

describe("runVerifierPhase confirmation-rerun budget (prod AbortError on premium)", () => {
  const PAGE = fencedFile(
    "app/api/assistant/route.ts",
    `export async function POST() {
  return new Response("ok");
}`,
  );
  const preFixFinding = {
    id: "import-name-collision",
    detail:
      "app/api/assistant/route.ts: Uint8Array imported from @/components/uint8-array but used as the global.",
  };
  /** Longer than the hardcoded 30 s outer abort, shorter than the verifier pass budget (120 s default / 240 s premium). */
  const RERUN_DELAY_MS = 45_000;

  beforeEach(() => {
    runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("adopts confirmation-rerun findings when the rerun finishes after 30s but within the verifier budget", async () => {
    vi.useFakeTimers();

    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [preFixFinding],
        quality: [],
      })
      .mockImplementationOnce((_content: string, opts?: { abortSignal?: AbortSignal }) => {
        return new Promise<{
          blocking: Array<{ id: string; detail: string }>;
          quality: Array<{ id: string; detail: string }>;
        }>((resolve, reject) => {
          const abortError = () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          };
          const timer = setTimeout(() => {
            resolve({ blocking: [], quality: [] });
          }, RERUN_DELAY_MS);
          const signal = opts?.abortSignal;
          if (!signal) return;
          if (signal.aborted) {
            clearTimeout(timer);
            abortError();
            return;
          }
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              abortError();
            },
            { once: true },
          );
        });
      });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/api/assistant/route.ts"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.6-sol",
      deduped: false,
    });

    const resultPromise = runVerifierPhase({
      ...baseParams(PAGE),
      verifierTier: "premium",
    });
    await vi.advanceTimersByTimeAsync(RERUN_DELAY_MS);
    const result = await resultPromise;

    // Rerun completed clean → adopt its empty set, not the pre-fix blockers
    // left by the AbortError catch path.
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(appendErrorLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        subphase: "verifier-fixer",
        result: "fixed",
      }),
    );
  });

  it("keeps pre-fix findings when the confirmation rerun is genuinely aborted", async () => {
    runVerifierPass
      .mockResolvedValueOnce({
        blocking: [preFixFinding],
        quality: [],
      })
      .mockRejectedValueOnce(
        Object.assign(new Error("Aborted"), { name: "AbortError" }),
      );
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: PAGE,
        fixedFiles: ["app/api/assistant/route.ts"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.6-sol",
      deduped: false,
    });

    const result = await runVerifierPhase({
      ...baseParams(PAGE),
      verifierTier: "premium",
    });

    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({ id: "import-name-collision" }),
    ]);
    expect(appendErrorLogEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ subphase: "verifier-fixer" }),
    );
  });

  // The trade-off this fix accepts: the confirmation rerun may now cost the
  // full verifier budget instead of 30 s. That is deliberate, and this is what
  // stops the deadline from being tightened below the pass it confirms again.
  it("never gives the confirmation rerun a tighter budget than the pass it confirms", () => {
    expect(resolveVerifierRerunTimeoutMs()).toBeGreaterThanOrEqual(
      resolvePostGenerationVerifierConfig().timeoutMs,
    );
  });
});

describe("runVerifierPhase merged package.json", () => {
  const THIN_PKG = `\`\`\`json file="package.json"\n${JSON.stringify({ name: "model-draft", version: "0.0.1" })}\n\`\`\``;
  const PAGE = fencedFile(
    "app/page.tsx",
    "export default function Page() { return <main>Hi</main>; }",
  );
  const LAYOUT = fencedFile(
    "app/layout.tsx",
    'export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }',
  );
  const GLOBALS = "```css file=\"app/globals.css\"\n@import \"tailwindcss\";\n```";
  const THIN_PROJECT = `${THIN_PKG}\n\n${LAYOUT}\n\n${PAGE}\n\n${GLOBALS}`;
  const ASSEMBLED_PROJECT = serializeCodeProject(applyBaselinePackageJsonMerge(parseCodeProject(THIN_PROJECT).files));

  const PROD_MISSING_DEPS = {
    id: "missing-project-dependencies",
    detail:
      "package.json lacks next, react, react-dom, and tailwindcss\nrequired by app/layout.tsx, app/page.tsx, and app/globals.css",
  };

  beforeEach(() => {
    runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  it("hands the verifier the baseline-merged package.json, not the thin draft", async () => {
    runVerifierPass.mockResolvedValueOnce({ blocking: [], quality: [] });
    await runVerifierPhase(baseParams(ASSEMBLED_PROJECT));
    const verifierContent = String(runVerifierPass.mock.calls[0]?.[0] ?? "");
    expect(verifierContent).toContain('"next"');
    expect(verifierContent).toContain("tailwindcss");
    expect(THIN_PKG).not.toContain('"next"');
  });

  it("does not add a display-only baseline to a thin imported manifest", async () => {
    runVerifierPass.mockResolvedValueOnce({ blocking: [], quality: [], llmAvailability: "completed" });
    await runVerifierPhase(baseParams(THIN_PROJECT));
    expect(String(runVerifierPass.mock.calls[0]?.[0])).toBe(THIN_PROJECT);
    expect(String(runVerifierPass.mock.calls[0]?.[0])).not.toContain('"next"');
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("does not send a thin-draft missing-dep finding to the LLM fixer after merge", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [PROD_MISSING_DEPS],
      quality: [],
    });
    const result = await runVerifierPhase(baseParams(ASSEMBLED_PROJECT));
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
    expect(appendErrorLogEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({
        result: "still-failing",
        fault: "missing-project-dependencies",
      }),
    );
  });

  it("prod 777848b18c3b: a declared next/react finding does not remain blocking after merge", async () => {
    // Server-verify was green on this chat; the stale while-import-them
    // claim must not reach verifierBlockingFindings (and therefore cannot
    // flip the lane to diagnosticOnly / suppress promotion).
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "missing-framework-dependencies",
          detail:
            "package.json dependencies: `next`, `react`, and `react-dom` are absent while app/layout.tsx and components/newsletter-form.tsx import them.",
        },
      ],
      quality: [],
    });
    const result = await runVerifierPhase(baseParams(ASSEMBLED_PROJECT));
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("still blocks a dependency missing from both dependencies and devDependencies", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "missing-project-dependencies",
          detail: "package.json lacks `left-pad`.",
        },
      ],
      quality: [],
    });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: THIN_PROJECT,
        fixedFiles: [],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: false,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });
    const result = await runVerifierPhase(baseParams(ASSEMBLED_PROJECT));
    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({
        id: "missing-project-dependencies",
        detail: "package.json lacks `left-pad`.",
      }),
    ]);
    expect(runLlmRepairGate).toHaveBeenCalled();
  });

  it("treats tailwindcss in devDependencies as present", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [
        {
          id: "missing-project-dependencies",
          detail: "package.json lacks `tailwindcss` required by app/globals.css",
        },
      ],
      quality: [],
    });
    const result = await runVerifierPhase(baseParams(ASSEMBLED_PROJECT));
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });
});

describe("runVerifierPhase first-pass LLM availability (C1 residual)", () => {
  beforeEach(() => {
    runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  const CLEAN_PAGE = fencedFile(
    "app/page.tsx",
    `export default function Page() {
  return <main><h1>Hej</h1></main>;
}`,
  );

  it("does not treat first-pass provider failure + empty scanners as a clean LLM review", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [],
      quality: [],
      llmAvailability: "unavailable",
    });
    const progressEvents: Array<{ step: string; data: Record<string, unknown> }> = [];

    const result = await runVerifierPhase({
      ...baseParams(CLEAN_PAGE),
      buildSpec: { stage: "design" } as never,
      onProgress: (step, data) => progressEvents.push({ step, data }),
    });

    expect(result.verifierBlockingFindings).toEqual([
      expect.objectContaining({ id: "verifier-llm-unavailable" }),
    ]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({ type: "verifier-pass.unavailable" }),
    );
    expect(appendErrorLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        subphase: "verifier-pass",
        fault: "verifier-llm-unavailable",
        result: "still-failing",
      }),
    );
    expect(progressEvents).toContainEqual({
      step: "verifier",
      data: expect.objectContaining({ phase: "done", blockingCount: 1 }),
    });
    // F2: receipt is advisory (preview may start). F3: any finding gates.
    expect(
      classifyVerifierFindingSeverity(result.verifierBlockingFindings, "design"),
    ).toBe("advisory");
    expect(
      classifyVerifierFindingSeverity(result.verifierBlockingFindings, "integrations"),
    ).toBe("blocking");
  });

  it("keeps first-pass kill-switch skipped + empty scanners as clean", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [],
      quality: [],
      llmAvailability: "skipped",
    });

    const result = await runVerifierPhase(baseParams(CLEAN_PAGE));

    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
    expect(devLogAppend).not.toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({ type: "verifier-pass.unavailable" }),
    );
  });

  it("does not invent a receipt when the first-pass LLM completed with zero blockers", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [],
      quality: [],
      llmAvailability: "completed",
    });

    const result = await runVerifierPhase(baseParams(CLEAN_PAGE));

    expect(result.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });
});

describe("runVerifierPhase keeps the full blocker list for gating (C2)", () => {
  beforeEach(() => {
    runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  it("does not false-green when finding 6 is the only remaining build-breaker", async () => {
    const advisory = (n: number) => ({
      id: "navigation-placeholder-actions",
      detail: `app/page.tsx advisory CTA #${n}`,
    });
    const residualBuildBreaker = {
      id: "import-name-collision",
      detail:
        "app/page.tsx: import of Uint8Array conflicts with the global typed array",
    };
    const sixFindings = [
      advisory(1),
      advisory(2),
      advisory(3),
      advisory(4),
      advisory(5),
      residualBuildBreaker,
    ];
    runVerifierPass.mockResolvedValueOnce({
      blocking: sixFindings,
      quality: [],
      llmAvailability: "completed",
    });
    runLlmRepairGate.mockRejectedValueOnce(new Error("C2 fixture: skip fixer"));

    const result = await runVerifierPhase({
      ...baseParams(fencedFile("app/page.tsx", "export default function Page(){return <main />}")),
      buildSpec: { stage: "design" } as never,
    });

    expect(result.verifierBlockingFindings).toHaveLength(6);
    expect(result.verifierBlockingFindings[5]).toEqual(residualBuildBreaker);
    expect(
      classifyVerifierFindingSeverity(result.verifierBlockingFindings, "design"),
    ).toBe("blocking");
    expect(
      classifyVerifierFindingSeverity(result.verifierBlockingFindings.slice(0, 5), "design"),
    ).toBe("advisory");
  });
});

describe("runVerifierPhase keeps built integrations in a Design follow-up", () => {
  beforeEach(() => {
    runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [] });
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  // The phase has no autofix of its own: the post-repair pass is the closure
  // finalize hands in (`fast-path.ts`), which carries the stage and the base
  // version's built SDK modules. This runs the real autofix through that
  // closure shape, so a module-level `runAutoFix(content)` without the
  // exemption inside the phase would strip the imports and fail here.
  it("runs the LLM repair through the caller's autofix, so Stripe and Clerk survive", async () => {
    const { runAutoFix } = await import("@/lib/gen/autofix/pipeline-steps/run-auto-fix");
    const { collectBuiltTier3SdkModules } = await import("@/lib/integrations/tier3-sdk-deny");
    const baseVersion = [
      fencedFile(
        "app/api/checkout/route.ts",
        `import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");

export async function POST() {
  const session = await stripe.checkout.sessions.create({ mode: "payment" });
  return Response.json({ url: session.url });
}`,
      ),
      fencedFile(
        "app/konto/page.tsx",
        `import { auth } from "@clerk/nextjs/server";

export default async function Konto() {
  const { userId } = await auth();
  return <main>{userId ? "Inloggad" : "Utloggad"}</main>;
}`,
      ),
    ].join("\n\n");
    const builtSdkModules = collectBuiltTier3SdkModules(parseCodeProject(baseVersion).files);
    expect(builtSdkModules).toEqual(["@clerk/nextjs", "stripe"]);

    const blocker = {
      id: "navigation-placeholder-actions",
      detail: "app/konto/page.tsx: rubriken saknas",
    };
    runVerifierPass
      .mockResolvedValueOnce({ blocking: [blocker], quality: [], llmAvailability: "completed" })
      .mockResolvedValueOnce({ blocking: [], quality: [], llmAvailability: "completed" });
    // The fixer keeps the built wiring and adds an SDK the project never built.
    const repaired = [
      fencedFile(
        "app/api/checkout/route.ts",
        `import Stripe from "stripe";
import { Resend } from "resend";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");

export async function POST() {
  const session = await stripe.checkout.sessions.create({ mode: "payment" });
  return Response.json({ url: session.url });
}`,
      ),
      fencedFile(
        "app/konto/page.tsx",
        `import { auth } from "@clerk/nextjs/server";

export default async function Konto() {
  const { userId } = await auth();
  return <main><h1>Konto</h1>{userId ? "Inloggad" : "Utloggad"}</main>;
}`,
      ),
    ].join("\n\n");
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        fixedContent: repaired,
        fixedFiles: ["app/api/checkout/route.ts", "app/konto/page.tsx"],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: true,
        aborted: false,
        durationMs: 5,
      },
      fixerModel: "gpt-5.5",
      deduped: false,
    });

    const prepared: string[] = [];
    await runVerifierPhase({
      ...baseParams(baseVersion),
      buildSpec: { stage: "design" } as never,
      runAutoFix: (content) => runAutoFix(content, { stage: "design", builtSdkModules }),
      prepareCandidate: async (content) => {
        prepared.push(content);
        return { content, preflightRegressed: false, accept: () => content };
      },
    });

    const candidate = prepared.at(-1) ?? "";
    expect(candidate).toContain('import Stripe from "stripe"');
    expect(candidate).toContain('from "@clerk/nextjs/server"');
    expect(candidate).toContain("<h1>Konto</h1>");
    expect(candidate).not.toContain('from "resend"');
  });
});

describe("runVerifierPhase advisory contact scan (H09)", () => {
  beforeEach(() => {
    runVerifierPass.mockReset();
    runLlmRepairGate.mockReset();
    appendErrorLogEvent.mockReset();
    devLogAppend.mockReset();
  });

  const FOOTER = fencedFile(
    "components/site-footer.tsx",
    'export function SiteFooter() { return <footer><a href="mailto:info@eriksbygg.se">info@eriksbygg.se</a></footer>; }',
  );
  const contactFinding = {
    id: "unconfirmed-contact-fact",
    detail: 'components/site-footer.tsx: contact detail "info@eriksbygg.se" is not in the customer\'s order or the confirmed business facts.',
  };
  const llmQuality = { id: "duplicate_alt", detail: "components/site-footer.tsx repeats alt text" };

  it("keeps the flagged id and value in the persisted step receipt, not only in the local devLog", async () => {
    runVerifierPass.mockResolvedValueOnce({ blocking: [], quality: [contactFinding, llmQuality], llmAvailability: "completed" });

    const result = await runVerifierPhase({ ...baseParams(FOOTER), confirmedContactSources: ["Eriks Bygg i Uppsala"] });

    expect(runVerifierPass.mock.calls[0]?.[1]).toMatchObject({ confirmedContactSources: ["Eriks Bygg i Uppsala"] });
    expect(result.verifierBlockingFindings).toEqual([]);
    expect(result.stepTelemetry).toMatchObject({ status: "done", qualityCount: 2, contactFactFindings: [contactFinding] });
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("keeps the receipt when a blocking finding sends the version through the fixer", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [{ id: "navigation-placeholder-actions", detail: "components/site-footer.tsx: link href is empty" }],
      quality: [contactFinding],
      llmAvailability: "completed",
    });
    runLlmRepairGate.mockRejectedValueOnce(new Error("repair gate unavailable"));

    const result = await runVerifierPhase({ ...baseParams(FOOTER), confirmedContactSources: [""] });

    expect(result.stepTelemetry).toMatchObject({ fixerUsed: true, contactFactFindings: [contactFinding] });
  });

  it("adds no receipt field when the scan found nothing", async () => {
    runVerifierPass.mockResolvedValueOnce({ blocking: [], quality: [llmQuality], llmAvailability: "completed" });

    const result = await runVerifierPhase(baseParams(FOOTER));

    expect(result.stepTelemetry).not.toHaveProperty("contactFactFindings");
  });
});
