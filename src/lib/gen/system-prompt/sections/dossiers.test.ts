import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  getAllDossiers,
  getDossierFileContent,
  getDossierInstructions,
  selectDossiersForRequest,
  type DossierSelectionResult,
} from "../../dossiers";
import { splitContextIntoBudgetBlocks } from "../budget";
import { renderCapabilityModifyHintBlock, renderDossierBlocks } from "./dossiers";

describe("renderDossierBlocks — configuration guidance", () => {
  function selection(withInstructions = true): DossierSelectionResult {
    const stripe = getAllDossiers().find((entry) => entry.id === "stripe-checkout")!;
    return {
      poolSize: 1,
      byCapability: { payments: [stripe.id] },
      selected: [
        {
          reason: "capability-match",
          configured: false,
          entry: {
            ...stripe,
            instructions: withInstructions
              ? getDossierInstructions(stripe.class, stripe.id)
              : undefined,
            configInputs: [
              {
                id: "price-id",
                label: "One-time price",
                target: "component-prop",
                binding: "priceId",
                purpose:
                  "Use an owner-supplied one-time Price for CheckoutButton; never invent a price id.",
              },
            ],
            providerSetup: [
              {
                id: "account",
                title: "Provider account",
                instruction: "Choose the provider sandbox account.",
                references: { envVarKeys: ["STRIPE_SECRET_KEY"] },
              },
              {
                id: "price",
                title: "Create Price",
                instruction: "Create the one-time product price.",
                references: { configInputIds: ["price-id"] },
              },
            ],
          },
        },
      ],
    };
  }

  it("surfaces code inputs separately from env keys and keeps provider steps ordered", () => {
    const text = renderDossierBlocks(selection()).join("\n");
    expect(text).toContain("Dossier Configuration Guidance");
    expect(text).toContain("binding `priceId`");
    expect(text).toContain("owner-supplied one-time Price");
    expect(text).toContain("STRIPE_SECRET_KEY");
    expect(text.indexOf("Provider account")).toBeLessThan(text.indexOf("Create Price"));
    expect(text).toContain("not readiness or live acceptance evidence");
    expect(text).toContain("UNCONFIGURED");
  });

  it("does not silently drop guidance when legacy instructions are unavailable", () => {
    expect(renderDossierBlocks(selection(false)).join("\n")).toContain("binding `priceId`");
  });

  it("keeps the legacy prompt lean when metadata is absent", () => {
    const selected = selection();
    delete selected.selected[0].entry.configInputs;
    delete selected.selected[0].entry.providerSetup;
    expect(renderDossierBlocks(selected).join("\n")).not.toContain(
      "Dossier Configuration Guidance",
    );
  });
});

// Plan 11 / open-question #12: when the follow-up was classified as
// `capability-modify`, `renderCapabilityModifyHintBlock` is the dossier
// section's substitute for the suppressed "Available Dossiers" pool. It
// must instruct the LLM to mutate the existing scene file rather than
// emit a fresh shell — without this hint the model would render an
// empty section in place of the original feature.
describe("renderCapabilityModifyHintBlock — plan 11 bug 3", () => {
  it("returns nothing when no hint is supplied", () => {
    expect(renderCapabilityModifyHintBlock(null)).toEqual([]);
    expect(renderCapabilityModifyHintBlock(undefined)).toEqual([]);
  });

  it("returns nothing when capabilityIds is empty (defensive)", () => {
    expect(renderCapabilityModifyHintBlock({ capabilityIds: [], references: ["pricken"] })).toEqual(
      [],
    );
  });

  it("emits the modify-this directive with capability ids and reference tokens", () => {
    const block = renderCapabilityModifyHintBlock({
      capabilityIds: ["visual-3d"],
      references: ["pricken", "den"],
    });
    const text = block.join("\n");
    expect(text).toContain("Modify Existing Capability");
    expect(text).toContain("Do NOT Re-Inject Dossier Shell");
    expect(text).toContain("`visual-3d`");
    expect(text).toContain("`pricken`");
    expect(text).toContain("Modify that existing file in place");
  });

  it("renders gracefully when references is empty (the user used a bare deictic)", () => {
    const block = renderCapabilityModifyHintBlock({
      capabilityIds: ["visual-3d"],
      references: [],
    });
    const text = block.join("\n");
    expect(text).toContain("`visual-3d`");
    expect(text).toContain("no explicit token captured");
  });
});

describe("renderDossierBlocks — compact dossier instructions", () => {
  const threeFiberSelection: DossierSelectionResult = {
    poolSize: 1,
    byCapability: { "visual-3d": ["three-fiber-canvas"] },
    selected: [
      {
        reason: "capability-match",
        configured: true,
        entry: {
          class: "soft",
          id: "three-fiber-canvas",
          label: "Three Fiber 3D Canvas",
          capability: "visual-3d",
          codeFidelity: "rewritable",
          complexity: "medium",
          defaultForCapability: true,
          summary: "SSR-safe React Three Fiber canvas wrapper for decorative 3D scenes.",
          envVars: [],
          dependencies: ["three", "@react-three/fiber", "@react-three/drei"],
          files: [],
          exposes: [
            {
              name: "ThreeCanvasShell",
              type: "component",
              import: "@/components/three-canvas-shell",
            },
          ],
          lastVerified: "2026-04-30",
          instructions:
            "Very long full instructions with @react-three/rapier, <Physics> and <RigidBody> examples that should not leak into decorative follow-up mode.",
        },
      },
    ],
  };

  it("uses compact instructions for decorative visual-3d follow-ups", () => {
    const text = renderDossierBlocks(threeFiberSelection, {
      generationMode: "followUp",
      requestedCapabilityTiers: { "visual-3d": "generic" },
    }).join("\n");
    expect(text).toContain("compact instructions");
    expect(text).toContain("ThreeCanvasShell");
    expect(text).not.toContain("Very long full instructions");
    expect(text).not.toContain("@react-three/rapier");
    expect(text).not.toContain("<Physics>");
    expect(text).not.toContain("<RigidBody>");
  });

  it("uses compact instructions by default for init", () => {
    const text = renderDossierBlocks(threeFiberSelection, {
      generationMode: "init",
      requestedCapabilityTiers: null,
    }).join("\n");
    expect(text).toContain("compact instructions");
    expect(text).toContain("Dependencies if used: three, @react-three/fiber, @react-three/drei.");
    expect(text).not.toContain("Very long full instructions");
  });

  it("keeps full instructions for beyond-dossier 3D follow-ups", () => {
    const text = renderDossierBlocks(threeFiberSelection, {
      generationMode: "followUp",
      requestedCapabilityTiers: { "visual-3d": "beyond-dossier" },
    }).join("\n");
    expect(text).toContain("Very long full instructions");
  });

  it("keeps full instructions when follow-up tier metadata is missing", () => {
    const text = renderDossierBlocks(threeFiberSelection, {
      generationMode: "followUp",
      requestedCapabilityTiers: null,
    }).join("\n");
    expect(text).toContain("compact instructions");
    expect(text).not.toContain("Very long full instructions");
  });

  it("emits three-fiber-canvas verbatim at components/three-canvas-shell.tsx", () => {
    // Regression guard for the 2026-05-01 rotorsaken: verbatim dossier
    // paths MUST go through `mapDossierPathToOutput`. Before the fix the
    // block stripped `components/` and produced a root-level file — the
    // `@/components/three-canvas-shell` import in app/page.tsx then
    // pointed at the scaffold baseline instead of the dossier shell, and
    // the LLM tried to bridge by emitting a second half-stub file.
    const realSelection: DossierSelectionResult = {
      poolSize: 1,
      byCapability: { "visual-3d": ["three-fiber-canvas"] },
      selected: [
        {
          reason: "capability-match",
          configured: true,
          entry: {
            class: "soft",
            id: "three-fiber-canvas",
            label: "Three Fiber 3D Canvas",
            capability: "visual-3d",
            codeFidelity: "rewritable",
            complexity: "medium",
            defaultForCapability: true,
            summary: "SSR-safe React Three Fiber canvas wrapper.",
            envVars: [],
            dependencies: ["three", "@react-three/fiber"],
            files: [
              {
                path: "components/three-canvas-shell.tsx",
                role: "client",
                injectionMode: "verbatim",
              },
            ],
            exposes: [
              {
                name: "ThreeCanvasShell",
                type: "component",
                import: "@/components/three-canvas-shell",
              },
            ],
            lastVerified: "2026-04-30",
          },
        },
      ],
    };
    const text = renderDossierBlocks(realSelection).join("\n");
    expect(text).toContain("## Dossier Files To Emit Verbatim");
    expect(text).toContain('```tsx file="components/three-canvas-shell.tsx"');
    // The emitted path must live under `components/` (so `@/components/...`
    // imports resolve). The old bug stripped the prefix and put the shell
    // at the project root, producing a duplicate and a broken import.
    expect(text).not.toContain('```tsx file="three-canvas-shell.tsx"\n');
    expect(text).toContain("→ `components/three-canvas-shell.tsx`");
  });

  it("skips verbatim blocks for files already in the previous project", () => {
    // Auto-repair / follow-up regression: the `three-canvas-shell.tsx` file
    // exists in the previous version and is listed in `## Current Project
    // Files`. Re-shipping the full CodeProject block wastes ~5k chars and
    // tempts the LLM to emit it unchanged when the real fix is elsewhere.
    // The new `previousFilePaths` signal lets us collapse it to a pointer.
    const realSelection: DossierSelectionResult = {
      poolSize: 1,
      byCapability: { "visual-3d": ["three-fiber-canvas"] },
      selected: [
        {
          reason: "capability-match",
          configured: true,
          entry: {
            class: "soft",
            id: "three-fiber-canvas",
            label: "Three Fiber 3D Canvas",
            capability: "visual-3d",
            codeFidelity: "rewritable",
            complexity: "medium",
            defaultForCapability: true,
            summary: "SSR-safe canvas wrapper.",
            envVars: [],
            dependencies: [],
            files: [
              {
                path: "components/three-canvas-shell.tsx",
                role: "client",
                injectionMode: "verbatim",
              },
            ],
            exposes: [
              {
                name: "ThreeCanvasShell",
                type: "component",
                import: "@/components/three-canvas-shell",
              },
            ],
            lastVerified: "2026-04-30",
          },
        },
      ],
    };
    const text = renderDossierBlocks(realSelection, {
      generationMode: "followUp",
      previousFilePaths: ["components/three-canvas-shell.tsx", "app/page.tsx"],
    }).join("\n");
    expect(text).toContain("## Dossier Verbatim Files Already in Project");
    expect(text).toContain("`components/three-canvas-shell.tsx`");
    // Critical: no full CodeProject block for an already-present file.
    expect(text).not.toContain('```tsx file="components/three-canvas-shell.tsx"');
    expect(text).not.toContain("## Dossier Files To Emit Verbatim");
  });

  // Incidenten (chat 747636c8, 2026-07-13): F2 byggde en egen
  // `components/chatbot-widget.tsx` + `app/api/ai-chat/route.ts`. En follow-up
  // valde openai-chat för samma `ai-chat`-capability, och inget sa åt modellen
  // att dossiern nu äger ytan — sidan fick två chattimplementationer och den
  // egna bar typfelet som fällde F3.
  describe("capability surface ownership (M#dchat1)", () => {
    const openaiChatSelection: DossierSelectionResult = {
      poolSize: 1,
      byCapability: { "ai-chat": ["openai-chat"] },
      selected: [
        {
          reason: "capability-match",
          configured: true,
          entry: {
            class: "hard",
            id: "openai-chat",
            label: "AI-chatt — OpenAI",
            capability: "ai-chat",
            codeFidelity: "rewritable",
            complexity: "medium",
            defaultForCapability: true,
            summary: "Streaming chat assistant powered by OpenAI.",
            envVars: [],
            dependencies: [],
            files: [
              { path: "components/chat-panel.tsx", role: "client", injectionMode: "rewritable" },
              {
                path: "components/api/chat/route.ts",
                role: "server",
                injectionMode: "verbatim",
              },
            ],
            exposes: [{ name: "ChatPanel", type: "component", import: "@/components/chat-panel" }],
            lastVerified: "2026-04-20",
          },
        },
      ],
    };

    it("claims the surface when the dossier UI is new to an existing project", () => {
      const text = renderDossierBlocks(openaiChatSelection, {
        generationMode: "followUp",
        previousFilePaths: [
          "app/page.tsx",
          "components/chatbot-widget.tsx",
          "app/api/ai-chat/route.ts",
        ],
      }).join("\n");

      expect(text).toContain("## Capability Surface Ownership — one owner per capability");
      expect(text).toContain("`openai-chat`");
      expect(text).toContain("capability: ai-chat");
      expect(text).toContain("`ChatPanel`");
      expect(text).toContain("`@/components/chat-panel`");
      // The dossier's server contract must be named — "adapt" means pointing
      // the existing widget at THIS route, not at its own endpoint.
      expect(text).toContain("`app/api/chat/route.ts`");
      expect(text).toContain("Never leave both live.");
      expect(text).toContain("must call a route that EXISTS in your output");
    });

    it("rewire-checks when the dossier UI already exists alongside its server route", () => {
      // F2 may have written a local-demo chat-panel at the dossier path while
      // verbatim kept app/api/chat/route.ts — ownership must still force Adapt.
      const text = renderDossierBlocks(openaiChatSelection, {
        generationMode: "followUp",
        previousFilePaths: ["app/page.tsx", "components/chat-panel.tsx", "app/api/chat/route.ts"],
      }).join("\n");

      expect(text).toContain("## Capability Surface Ownership — one owner per capability");
      expect(text).toContain("`openai-chat`");
      expect(text).toContain("`app/api/chat/route.ts`");
      expect(text).toContain("MUST call the dossier's server contract");
      expect(text).toContain("local useState/toast mock");
    });

    it("stays silent on init — there is no earlier surface to own", () => {
      const text = renderDossierBlocks(openaiChatSelection, {
        generationMode: "init",
        previousFilePaths: ["app/page.tsx"],
      }).join("\n");

      expect(text).not.toContain("## Capability Surface Ownership");
    });

    it("stays silent for a follow-up with no previous files threaded", () => {
      const text = renderDossierBlocks(openaiChatSelection, {
        generationMode: "followUp",
        previousFilePaths: null,
      }).join("\n");

      expect(text).not.toContain("## Capability Surface Ownership");
    });

    it("ignores dossiers that expose no UI component", () => {
      const serverOnly: DossierSelectionResult = {
        poolSize: 1,
        byCapability: { analytics: ["plausible-analytics"] },
        selected: [
          {
            reason: "capability-match",
            configured: true,
            entry: {
              class: "hard",
              id: "plausible-analytics",
              label: "Plausible Analytics",
              capability: "analytics",
              codeFidelity: "verbatim",
              complexity: "simple",
              defaultForCapability: true,
              summary: "Privacy-friendly analytics script.",
              envVars: [],
              dependencies: [],
              files: [],
              exposes: [{ name: "trackEvent", type: "function", import: "@/lib/analytics" }],
              lastVerified: "2026-04-30",
            },
          },
        ],
      };

      const text = renderDossierBlocks(serverOnly, {
        generationMode: "followUp",
        previousFilePaths: ["app/page.tsx"],
      }).join("\n");

      expect(text).not.toContain("## Capability Surface Ownership");
    });
  });

  it("still emits full verbatim blocks on init even with previousFilePaths set", () => {
    const realSelection: DossierSelectionResult = {
      poolSize: 1,
      byCapability: { "visual-3d": ["three-fiber-canvas"] },
      selected: [
        {
          reason: "capability-match",
          configured: true,
          entry: {
            class: "soft",
            id: "three-fiber-canvas",
            label: "Three Fiber 3D Canvas",
            capability: "visual-3d",
            codeFidelity: "rewritable",
            complexity: "medium",
            defaultForCapability: true,
            summary: "SSR-safe canvas wrapper.",
            envVars: [],
            dependencies: [],
            files: [
              {
                path: "components/three-canvas-shell.tsx",
                role: "client",
                injectionMode: "verbatim",
              },
            ],
            exposes: [],
            lastVerified: "2026-04-30",
          },
        },
      ],
    };
    const text = renderDossierBlocks(realSelection, {
      generationMode: "init",
      previousFilePaths: ["components/three-canvas-shell.tsx"],
    }).join("\n");
    expect(text).toContain("## Dossier Files To Emit Verbatim");
    expect(text).toContain('```tsx file="components/three-canvas-shell.tsx"');
    expect(text).not.toContain("## Dossier Verbatim Files Already in Project");
  });

  // promptInstructionMode: "selected-sections" — surface the do/don't rules
  // from instructions.md (When to use / How to integrate / Avoid) without the
  // whole file or the manifest-only compact fallback.
  function selectedSectionsSelection(instructions: string | undefined): DossierSelectionResult {
    return {
      poolSize: 1,
      byCapability: { "logo-cloud": ["logo-cloud"] },
      selected: [
        {
          reason: "capability-match",
          configured: true,
          entry: {
            class: "soft",
            id: "logo-cloud",
            label: "Logo Cloud",
            capability: "logo-cloud",
            codeFidelity: "rewritable",
            complexity: "simple",
            defaultForCapability: true,
            summary: "Trusted-by logo strip of customer/partner logos.",
            envVars: [],
            dependencies: [],
            files: [],
            exposes: [],
            lastVerified: "2026-06-25",
            promptInstructionMode: "selected-sections",
            instructions,
          },
        },
      ],
    };
  }

  const FULL_LOGO_INSTRUCTIONS = [
    "# When to use",
    "",
    "Use for a trusted-by logo strip.",
    "",
    "# How to integrate",
    "",
    "Import LogoCloud and pass an items array.",
    "",
    "# UX rules",
    "",
    "Aim for 4-8 logos at a uniform height.",
    "",
    "# Avoid",
    "",
    "Do not fabricate brand logos you have no rights to use.",
    "",
    "# Verification",
    "",
    "Render with 6 items and tab to a logo.",
    "",
  ].join("\n");

  it("renders the key instruction sections for selected-sections mode", () => {
    const text = renderDossierBlocks(selectedSectionsSelection(FULL_LOGO_INSTRUCTIONS), {
      generationMode: "init",
    }).join("\n");
    expect(text).toContain("Logo Cloud (`logo-cloud`) — key instructions");
    expect(text).toContain("When to use");
    expect(text).toContain("How to integrate");
    expect(text).toContain("Avoid");
    expect(text).toContain("Do not fabricate brand logos you have no rights to use.");
    // Only the three selected headings render — UX rules / Verification bodies do not.
    expect(text).not.toContain("compact instructions");
    expect(text).not.toContain("Aim for 4-8 logos at a uniform height.");
    expect(text).not.toContain("Render with 6 items and tab to a logo.");
  });

  it("falls back to compact when selected-sections has no extractable headings", () => {
    const text = renderDossierBlocks(
      selectedSectionsSelection("Just a paragraph with no markdown headings."),
      { generationMode: "init" },
    ).join("\n");
    expect(text).toContain("compact instructions");
    expect(text).not.toContain("key instructions");
  });

  it("uses compact instructions when promptInstructionMode is unset (default)", () => {
    const text = renderDossierBlocks(threeFiberSelection, { generationMode: "init" }).join("\n");
    expect(text).toContain("compact instructions");
    expect(text).not.toContain("key instructions");
  });

  const HARD_SELECTED_SECTION_MARKERS: Record<string, [string, string, string]> = {
    "calcom-booking": ["appointment", "`<BookingCalendar />`", "full URLs"],
    "clerk-auth": ["real accounts", "`protectedRoutes`", "`auth.protect()`"],
    "mailchimp-newsletter": ["email capture", "MD5", "server route"],
    "postgres-drizzle": ["relational data", "`getDb()`", "Prisma"],
    "resend-contact-form": ["contact form", "`name`, `email`, and `message`", "server payload"],
    "stripe-checkout": ["one-time payment", "`<CheckoutButton />`", "subscription"],
    "supabase-auth": ["Supabase Auth", "`getUser()`", "`getSession()`"],
    "vercel-analytics": ["Vercel dashboard", "`<AnalyticsProviders />`", "multiple"],
    "vercel-blob-media": ["owner media", "`<MediaGallery />`", "unauthenticated upload"],
    "visitor-counter": ["owner-visible", "`<VisitBeacon />`", "personal data"],
  };

  it.each(Object.entries(HARD_SELECTED_SECTION_MARKERS))(
    "renders all three concise instruction sections for %s",
    (id, markers) => {
      const entry = getAllDossiers().find((candidate) => candidate.id === id)!;
      expect(entry.promptInstructionMode).toBe("selected-sections");
      const selection: DossierSelectionResult = {
        poolSize: 1,
        byCapability: { [entry.capability]: [entry.id] },
        selected: [
          {
            reason: "capability-match",
            configured: false,
            entry: {
              ...entry,
              instructions: getDossierInstructions(entry.class, entry.id),
            },
          },
        ],
      };
      const text = renderDossierBlocks(selection, { generationMode: "init" }).join("\n");
      const start = text.indexOf(`### ${entry.label} (\`${entry.id}\`) — key instructions`);
      expect(start).toBeGreaterThanOrEqual(0);
      const tail = text.slice(start);
      const nextH2 = tail.indexOf("\n## ");
      const instructionBlock = nextH2 >= 0 ? tail.slice(0, nextH2) : tail;

      expect(instructionBlock).toContain("#### When to use");
      expect(instructionBlock).toContain("#### How to integrate");
      expect(instructionBlock).toContain("#### Avoid");
      for (const marker of markers) expect(instructionBlock).toContain(marker);
      expect(instructionBlock.length).toBeLessThan(480);
    },
  );

  it("keeps OpenAI on its existing compact instruction mode", () => {
    const entry = getAllDossiers().find((candidate) => candidate.id === "openai-chat")!;
    expect(entry.promptInstructionMode).toBeUndefined();
    const selection: DossierSelectionResult = {
      poolSize: 1,
      byCapability: { [entry.capability]: [entry.id] },
      selected: [
        {
          reason: "capability-match",
          configured: false,
          entry: {
            ...entry,
            instructions: getDossierInstructions(entry.class, entry.id),
          },
        },
      ],
    };
    const text = renderDossierBlocks(selection, { generationMode: "init" }).join("\n");
    expect(text).toContain("AI-chatt — OpenAI (`openai-chat`) — compact instructions");
    expect(text).not.toContain("AI-chatt — OpenAI (`openai-chat`) — key instructions");
  });

  it("emits Clerk security core verbatim but not its rewritable route policy", () => {
    const entry = getAllDossiers().find((candidate) => candidate.id === "clerk-auth")!;
    const selection: DossierSelectionResult = {
      poolSize: 1,
      byCapability: { [entry.capability]: [entry.id] },
      selected: [{ reason: "capability-match", configured: false, entry }],
    };
    const text = renderDossierBlocks(selection, { generationMode: "init" }).join("\n");
    expect(text).toContain('file="middleware.ts"');
    expect(text).not.toContain('file="lib/clerk/protected-routes.ts"');
  });

  it("never truncates inside a code fence and still reaches Avoid (Codex #254 P2)", () => {
    const fenceHeavy = [
      "# When to use",
      "",
      // Long enough that, under a shared running budget, it would have starved
      // the later sections and forced a mid-fence truncation of How to integrate.
      "X".repeat(700),
      "",
      "# How to integrate",
      "",
      "Import the component:",
      "",
      "```tsx",
      'import { LogoCloud } from "@/components/logo-cloud";',
      "export default function S() {",
      '  return <LogoCloud items={[{ name: "Acme" }]} />;',
      "}",
      "```",
      "",
      "# Avoid",
      "",
      "Do not fabricate brand logos you have no rights to use.",
      "",
    ].join("\n");
    const text = renderDossierBlocks(selectedSectionsSelection(fenceHeavy), {
      generationMode: "init",
    }).join("\n");
    // 1. Balanced fences — the code fence is stripped, so none can be left open.
    expect((text.match(/```/g) ?? []).length % 2).toBe(0);
    expect(text).not.toContain("import { LogoCloud }");
    expect(text).toContain("code example omitted");
    // 2. The Avoid rules survive (not starved by the long earlier sections).
    expect(text).toContain("Do not fabricate brand logos you have no rights to use.");
    // 3. The per-section cap still applies to the long When-to-use body.
    expect(text).toContain("…");
  });

  // The manifest's Swedish `demoDescription` is threaded into the compact
  // dossier instructions as a one-line key-less hint (hard dossiers only).
  function hardMockSelection(demoDescription: string | undefined): DossierSelectionResult {
    return {
      poolSize: 1,
      byCapability: { "ai-chat": ["openai-chat"] },
      selected: [
        {
          reason: "capability-match",
          configured: false,
          entry: {
            class: "hard",
            id: "openai-chat",
            label: "OpenAI Chat",
            capability: "ai-chat",
            codeFidelity: "rewritable",
            complexity: "medium",
            defaultForCapability: true,
            summary: "Streaming chat assistant powered by OpenAI via the Vercel AI SDK.",
            envVars: [
              {
                key: "OPENAI_API_KEY",
                required: true,
                enforcement: "feature-runtime",
                purpose: "Server-side OpenAI API authentication.",
              },
            ],
            dependencies: ["ai", "@ai-sdk/openai"],
            files: [],
            exposes: [],
            lastVerified: "2026-04-20",
            ...(demoDescription ? { demoDescription } : {}),
            // Presence of instructions triggers the compact-instructions block
            // where the key-less hint line is rendered.
            instructions: "When to use: a chat assistant. How to integrate: mount <ChatPanel/>.",
          },
        },
      ],
    };
  }

  const CANNED = "Chatten strömmar ett förberett demosvar tills OpenAI-nyckeln är sparad.";

  it("emits the key-less hint line with the manifest demoDescription for a hard dossier", () => {
    const text = renderDossierBlocks(hardMockSelection(CANNED), { generationMode: "init" }).join(
      "\n",
    );
    expect(text).toContain("Without keys the dossier's own code already does this");
    expect(text).toContain(CANNED);
  });

  it("emits no key-less line when the manifest has no demoDescription", () => {
    const text = renderDossierBlocks(hardMockSelection(undefined), { generationMode: "init" }).join(
      "\n",
    );
    expect(text).not.toContain("Without keys");
  });

  it("does NOT emit a key-less line for soft dossiers", () => {
    const text = renderDossierBlocks(threeFiberSelection, { generationMode: "init" }).join("\n");
    expect(text).not.toContain("Without keys");
  });

  // Task 5(a): the AI-SDK v4-drift guardrail is scoped to rounds that select an
  // AI dossier (`ai-chat` / openai-chat), so freeform codegen
  // stops emitting stale v4 APIs — without bloating non-AI prompts.
  it("emits the AI SDK 6 guardrail when an AI dossier is selected", () => {
    const text = renderDossierBlocks(hardMockSelection(CANNED), {
      generationMode: "init",
    }).join("\n");
    expect(text).toContain("AI SDK version contract");
    expect(text).toContain("ai@^6");
    expect(text).not.toContain("ai@^7 / v5+");
    expect(text).toContain("CoreMessage");
    expect(text).toContain("await convertToModelMessages(messages)");
    expect(text).toContain("stopWhen: stepCountIs");
    expect(text).toContain("text-delta");
  });

  it("does NOT emit the AI-SDK guardrail for a non-AI dossier", () => {
    const text = renderDossierBlocks(threeFiberSelection, {
      generationMode: "init",
    }).join("\n");
    expect(text).not.toContain("AI SDK version contract");
  });

  it("fails fast when a selected verbatim dossier file is missing on disk", () => {
    const selection: DossierSelectionResult = {
      poolSize: 1,
      byCapability: { payments: ["missing-hard-dossier"] },
      selected: [
        {
          reason: "capability-match",
          configured: true,
          entry: {
            class: "hard",
            id: "missing-hard-dossier",
            label: "Missing hard dossier",
            capability: "payments",
            codeFidelity: "verbatim",
            complexity: "medium",
            defaultForCapability: true,
            summary: "Test dossier with a missing verbatim file.",
            envVars: [],
            dependencies: [],
            files: [
              {
                path: "components/api/missing/route.ts",
                role: "server",
                injectionMode: "verbatim",
              },
            ],
            exposes: [],
            lastVerified: "2026-04-30",
            instructions: "Emit missing file.",
          },
        },
      ],
    };

    expect(() => renderDossierBlocks(selection)).toThrow("verbatim-missing missing-hard-dossier");
  });

  it("fails before prompt construction for divergent selected output aliases", () => {
    const authEntries = getAllDossiers()
      .filter((entry) => ["clerk-auth", "supabase-auth"].includes(entry.id))
      .map((entry) => ({
        reason: "capability-match" as const,
        configured: false,
        entry: {
          ...entry,
          instructions: getDossierInstructions(entry.class, entry.id),
        },
      }));
    expect(authEntries).toHaveLength(2);
    expect(() =>
      renderDossierBlocks({
        poolSize: 2,
        byCapability: { auth: authEntries.map((selection) => selection.entry.id) },
        selected: authEntries,
      }),
    ).toThrow(/selected-output-conflict.*middleware\.ts/);
  });
});

// H13 (helhetsgranskningen 2026-12-06): a follow-up save installs server and
// shared verbatim files before its import check, so the prompt carries one
// contract line per file instead of the body. Client verbatim files, shared
// files without a contract line and every first build keep their bodies.
describe("renderDossierBlocks — H13 installed server/shared files", () => {
  const INSTALLED_PATHS = [
    "app/api/contact/route.ts",
    "app/api/visits/route.ts",
    "lib/visits/server.ts",
    "lib/visits/config.ts",
  ];
  const followUp = {
    generationMode: "followUp" as const,
    previousFilePaths: ["app/page.tsx", "app/layout.tsx"],
  };

  function contactBookingStats(): DossierSelectionResult {
    const selection = selectDossiersForRequest({
      requestedCapabilities: ["contact-form", "booking", "analytics"],
    });
    expect(selection.selected.map((selected) => selected.entry.id).sort()).toEqual([
      "calcom-booking",
      "resend-contact-form",
      "visitor-counter",
    ]);
    return selection;
  }

  it("H13: a follow-up lists a contract line per server/shared file and drops its body", () => {
    const text = renderDossierBlocks(contactBookingStats(), followUp).join("\n");

    expect(text).toContain("## Dossier Files Installed Automatically");
    for (const path of INSTALLED_PATHS) {
      expect(text).toContain(`- \`${path}\` from \``);
      expect(text).not.toContain(`file="${path}"`);
    }
    expect(text).toContain(
      "POST `/api/contact` with JSON `{ name, email, message, subject?, _gotcha, elapsedMs }`",
    );
    expect(text).toContain('`503 { ok: false, error: "email-not-configured" }`');
    expect(text).toContain("POST `/api/visits` with JSON `{ newVisitor }`");
    // The route and store bodies themselves no longer reach the prompt.
    expect(text).not.toContain("function isLikelyValidResendApiKey");
    expect(text).not.toContain("async function redisPipeline");
  });

  it("H13: client verbatim files and a shared file without a contract line keep their exact body", () => {
    const selection = contactBookingStats();
    const text = renderDossierBlocks(selection, followUp).join("\n");

    for (const [dossierId, path] of [
      ["calcom-booking", "components/booking-calendar.tsx"],
      ["visitor-counter", "components/visit-beacon.tsx"],
      ["visitor-counter", "components/visitor-stats.tsx"],
      ["resend-contact-form", "components/integration-config-notice.tsx"],
    ] as const) {
      const entry = selection.selected.find((selected) => selected.entry.id === dossierId)!.entry;
      const content = getDossierFileContent(entry.class, dossierId, path)!.trimEnd();
      expect(text).toContain(`\`\`\`tsx file="${path}"\n${content}\n\`\`\``);
    }
  });

  it("H13: a first build still carries every server/shared body", () => {
    const text = renderDossierBlocks(contactBookingStats(), { generationMode: "init" }).join("\n");

    expect(text).not.toContain("## Dossier Files Installed Automatically");
    for (const path of INSTALLED_PATHS) {
      expect(text).toContain(`file="${path}"`);
    }
  });

  it("H13: the contract block is a required budget block at the verbatim tier", () => {
    const text = renderDossierBlocks(contactBookingStats(), followUp).join("\n");
    const block = splitContextIntoBudgetBlocks(text).find(
      (candidate) => candidate.title === "Dossier Files Installed Automatically",
    );

    expect(block).toMatchObject({ required: true, priority: 92 });
  });
});

/**
 * Leverans 4: a function the customer chose is delivered only when a page
 * renders it. Only the customer's own choices get the mount line.
 */
describe("renderDossierBlocks — confirmed functions to mount", () => {
  const entry = (id: string) => getAllDossiers().find((candidate) => candidate.id === id)!;
  const selection = (...ids: string[]): DossierSelectionResult => ({
    poolSize: ids.length,
    byCapability: {},
    selected: ids.map((id) => ({ entry: entry(id), reason: "capability-match", configured: false })),
  });
  const HEADING = "## Confirmed Functions To Mount";
  // With the instructions file read, as the runtime selection carries it.
  const withText = (...ids: string[]): DossierSelectionResult => {
    const base = selection(...ids);
    return { ...base, selected: base.selected.map((sel) => ({ ...sel, entry: { ...sel.entry, instructions: getDossierInstructions(sel.entry.class, sel.entry.id) } })) };
  };

  it("tells the model to render a clicked function's own component, on the start page when the order names no place", () => {
    const text = renderDossierBlocks(selection("gallery-lightbox"), {
      generationMode: "init", confirmedDossierIds: ["gallery-lightbox"],
    }).join("\n");
    expect(text).toContain(HEADING);
    expect(text).toContain("- **Bildgalleri med lightbox** (`gallery-lightbox`): import and render `GalleryLightbox` from `@/components/gallery-lightbox`.");
    expect(text).toContain("When the order names no place for it, render it on the start page (`app/page.tsx`)");
    expect(text).toContain("Render it once, where the build order places it.");
    expect(text).toContain("Use the dossier's own component file as shipped: do not rewrite it, add props or variants to it, or write your own version of the function");
  });

  // Pilot 2 (2026-12-14): no customer images and «hitta inte på» gave `const studioWorks = []` and a rewritten component.
  it("forbids an empty chosen function and gives the gallery example images from the site's own image route", () => {
    const text = renderDossierBlocks(selection("gallery-lightbox", "motion-reveal"), {
      generationMode: "init", confirmedDossierIds: ["gallery-lightbox", "motion-reveal"],
    }).join("\n");
    const gallery = text.split("\n").find((line) => line.includes("(`gallery-lightbox`): import and render"))!;
    expect(gallery).toContain("An empty list, or a «no images yet» state in its place, is not delivered: pass at least 6 items.");
    expect(gallery).toContain("Invent no client names, prices, dates or claims in alt texts or captions.");
    expect(gallery).toContain("`items: GalleryImage[]` (`{ src, alt, caption? }`");
    expect(gallery).toContain("`src: \"/placeholder.svg?width=1200&height=900&text=<specific English subject>\"`");
    expect(gallery).toContain("«Exempelbilder – byt till era egna»");
    // The props named in the line are the shipped file's own.
    const shipped = readFileSync(join(process.cwd(), "data/dossiers/soft/gallery-lightbox/components/gallery-lightbox.tsx"), "utf8");
    expect(shipped).toContain("export interface GalleryImage {\n  src: string;\n  alt: string;\n  caption?: string;\n}");
    expect(shipped).toMatch(/interface GalleryLightboxProps \{\n {2}items: GalleryImage\[\];\n {2}title\?: string;\n {2}className\?: string;\n\}/);
    // A function without a content rule keeps its plain line.
    expect(text).toContain("from `@/components/motion-primitives`.\n");
  });

  // R6 on #2289: example content only where it is spelled out; a map, table or QR keeps «no invented facts».
  it("gives example content to no function without its own content rule", () => {
    const text = renderDossierBlocks(selection("maplibre-map", "data-table", "qr-code"), {
      generationMode: "init", confirmedDossierIds: ["maplibre-map", "data-table", "qr-code"],
    }).join("\n");
    expect(text).toContain(HEADING);
    expect(text).not.toMatch(/example content|Exempel/i);
  });

  // R5 on #2289: the rewritable permission must not contradict «as shipped» for a mounted function.
  it("excepts the mounted functions' files from the rewritable permission, and only when there are any", () => {
    const mounted = renderDossierBlocks(withText("gallery-lightbox"), {
      generationMode: "init", confirmedDossierIds: ["gallery-lightbox"],
    }).join("\n");
    expect(mounted).toContain("**rewritable** (except the functions under Confirmed Functions To Mount, whose files stay as shipped): you MAY adapt these files");
    const plain = renderDossierBlocks(withText("gallery-lightbox"), { generationMode: "init" }).join("\n");
    expect(plain).toContain("**rewritable**: you MAY adapt these files");
  });

  // R7 on #2289: the gallery's selected sections fit the 480-character cap, so no rule is cut.
  it("keeps the gallery's selected instruction sections whole", () => {
    const text = renderDossierBlocks(withText("gallery-lightbox"), { generationMode: "init" }).join("\n");
    const own = text.slice(text.indexOf("— key instructions"));
    expect(own).not.toContain(" …");
    expect(own).toContain("Keep Escape-to-close and the visible close button.");
    expect(own).toContain("their own URLs replace these.");
    expect(own).toContain("No empty `items` or «no images yet» state, and no second mount.");
  });

  it("gives a brief or model pick no line, only the customer's own choice", () => {
    const text = renderDossierBlocks(selection("gallery-lightbox", "motion-reveal"), {
      generationMode: "init", confirmedDossierIds: ["gallery-lightbox"],
    }).join("\n");
    expect(text).toContain("(`gallery-lightbox`): import and render");
    expect(text).not.toContain("(`motion-reveal`): import and render");
    // Without confirmed choices (a follow-up, an import, a brief-only build) there is no block at all.
    for (const confirmedDossierIds of [undefined, null, []]) {
      expect(renderDossierBlocks(selection("gallery-lightbox"), { confirmedDossierIds }).join("\n")).not.toContain(HEADING);
    }
  });

  it("leaves a hard function and one without a component to their own rules", () => {
    const text = renderDossierBlocks(selection("calcom-booking", "native-video-embed"), {
      generationMode: "init", confirmedDossierIds: ["calcom-booking", "native-video-embed"],
    }).join("\n");
    expect(text).not.toContain(HEADING);
  });

  it("names every component of a function with several, and keeps the block through a tight budget", () => {
    const text = renderDossierBlocks(selection("motion-reveal"), {
      generationMode: "init", confirmedDossierIds: ["motion-reveal"],
    }).join("\n");
    expect(text).toContain("import and render at least one of `Reveal`, `Stagger`, `StaggerItem`, `HoverLift` from `@/components/motion-primitives`.");
    const block = splitContextIntoBudgetBlocks(text).find((candidate) => candidate.title === "Confirmed Functions To Mount");
    expect(block).toMatchObject({ required: true, priority: 88 });
  });
});
